/**
 * AP-TERM-01 running a content copy, one step at a time (see course_copies in db/schema/course-copies.ts).
 *
 * A step is written in ONE transaction that first locks the copy row and checks that the step is still the next one, and
 * then advances `next_step` in the same commit. So a step is never done twice: two overlapping requests serialize on the
 * lock and the second sees the step done; an error or a lost request rolls the step back entirely, and calling again
 * redoes it from the start. Document files are the only thing outside the database: they are written (each key journaled
 * first, AP-040R) before the step's transaction, which takes the journal entries back in its commit; when the step does
 * not commit, the files are removed again (and anything left over is removed later by storage recovery).
 *
 * What a step copies keeps its review state: an approved activity keeps its approved version (and stays approved),
 * anything else becomes a draft; an approved study pack revision stays approved, a working one becomes a draft. Every
 * copied row is recorded in course_copy_items with the row it came from.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, max, ne, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import {
  activities,
  announcements,
  calendarEventMeetSpaces,
  calendarEventUnits,
  calendarEvents,
  courseCertificatePolicies,
  courseCopies,
  courseCopyItems,
  courseDocuments,
  documentExtractions,
  courseExamFacts,
  courses,
  documentSummaries,
  quizQuestions,
  resourceFolders,
  rubricTemplates,
  scormPackageFiles,
  scormPackages,
  sectionPrerequisites,
  sections,
  studyPacks,
  type ActivityConfig,
  type CourseCopyCounts,
  type CourseCopyItemKind,
  type CourseCopySkip,
  type CourseCopyStep,
} from '../db/schema/index.js';
import { readDocumentConfig } from '../documents/model.js';
import type { DocumentStorage } from '../documents/storage.js';
import { openStorageJournal, StorageJournalError, type StorageJournal } from '../documents/storage-journal.js';
import { courseProgramType, issuesCertificates } from '../academics/program-type.js';
import { hasCycle } from '../progress/model.js';
import { readScormConfig } from '../scorm/activity.js';
import { shiftAssignmentDates, shiftEvent, shiftInstant } from './dates.js';
import { copiedAnnouncements, copiedEvents, matchSections, targetSections } from './preview.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type CopyRecord = typeof courseCopies.$inferSelect;

export type CopyRunDeps = {
  db: Database;
  storage: Pick<DocumentStorage, 'read' | 'put' | 'remove' | 'exists'>;
  /** The institution's time zone (assignment and announcement dates). */
  timeZone: string;
  actorUserId: string;
  /** Writes the copy's one audit record, in the transaction of its last step. */
  audit: (tx: Tx, copy: CopyRecord, counts: CourseCopyCounts, skipped: CourseCopySkip[]) => Promise<void>;
  onCleanupFailure?: (count: number) => void;
};

/** Document storage could not be read or written (the step was not done; calling again retries it). */
export class CopyStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CopyStorageError';
  }
}

/** Another request did this step meanwhile. */
class StepTaken extends Error {}

type Outcome = { counts?: Partial<CourseCopyCounts>; skipped?: CourseCopySkip[] };

/**
 * Runs the copy's next steps until it is completed, `maxSteps` steps were done, or (after at least one step) the deadline
 * passed. Returns the copy as it is afterwards.
 */
export async function runCopyBatch(deps: CopyRunDeps, copyId: string, limits: { deadline: number; maxSteps: number }): Promise<CopyRecord> {
  let done = 0;
  for (;;) {
    const [copy] = await deps.db.select().from(courseCopies).where(eq(courseCopies.id, copyId));
    if (!copy) throw new Error('Content copy not found');
    if (copy.status !== 'running' || done >= limits.maxSteps || (done > 0 && Date.now() >= limits.deadline)) return copy;
    await runStep(deps, copy);
    done += 1;
  }
}

async function runStep(deps: CopyRunDeps, copy: CopyRecord): Promise<void> {
  const index = copy.nextStep;
  const step = copy.plan[index];
  if (!step) throw new Error('Content copy plan has no such step');
  const journal = step.kind === 'activity' ? openStorageJournal(deps.db, 'course_copy', deps.actorUserId) : null;
  const written: string[] = [];
  try {
    const prepared = step.kind === 'activity' ? await prepareActivity(deps, copy, step, journal!, written) : null;
    await deps.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(courseCopies).where(eq(courseCopies.id, copy.id)).for('update');
      if (!locked || locked.status !== 'running' || locked.nextStep !== index) throw new StepTaken();
      if (written.length) await journal!.settle(tx, written);
      const outcome = await applyStep(tx, deps, locked, step, prepared);
      const counts = addCounts(locked.counts, outcome.counts);
      const skipped = [...locked.skipped, ...(outcome.skipped ?? [])];
      const finished = step.kind === 'finish';
      if (finished) await deps.audit(tx, locked, counts, skipped);
      await tx
        .update(courseCopies)
        .set({ nextStep: index + 1, counts, skipped, updatedAt: new Date(), ...(finished ? { status: 'completed', completedAt: new Date() } : {}) })
        .where(eq(courseCopies.id, copy.id));
    });
  } catch (error) {
    if (written.length) await discard(deps, journal!, written);
    if (error instanceof StepTaken) return;
    if (error instanceof StorageJournalError) throw new CopyStorageError('Storage recovery reclaimed copied files before the step committed');
    throw error;
  }
}

/** Removes written files (a missing one is fine) and forgets their journal entries; entries of files that stay remain. */
async function discard(deps: CopyRunDeps, journal: StorageJournal, keys: string[]) {
  const removed: string[] = [];
  for (const key of keys) {
    try {
      await deps.storage.remove(key);
      removed.push(key);
    } catch {
      // Left journaled: storage recovery removes it once the lease has run out.
    }
  }
  if (removed.length < keys.length) deps.onCleanupFailure?.(keys.length - removed.length);
  await journal.release(removed).catch(() => undefined);
}

function addCounts(base: CourseCopyCounts, delta: Partial<CourseCopyCounts> = {}): CourseCopyCounts {
  const next = { ...base };
  for (const [key, value] of Object.entries(delta) as Array<[keyof CourseCopyCounts, number]>) next[key] = (next[key] ?? 0) + value;
  return next;
}

async function record(tx: Tx, copyId: string, kind: CourseCopyItemKind, pairs: Array<[string, string]>) {
  if (pairs.length) await tx.insert(courseCopyItems).values(pairs.map(([sourceId, targetId]) => ({ copyId, kind, sourceId, targetId })));
}

async function mapped(tx: Tx, copyId: string, kind: CourseCopyItemKind, sourceIds: string[]): Promise<Map<string, string>> {
  if (!sourceIds.length) return new Map();
  const rows = await tx
    .select({ sourceId: courseCopyItems.sourceId, targetId: courseCopyItems.targetId })
    .from(courseCopyItems)
    .where(and(eq(courseCopyItems.copyId, copyId), eq(courseCopyItems.kind, kind), inArray(courseCopyItems.sourceId, sourceIds)));
  return new Map(rows.map((row) => [row.sourceId, row.targetId]));
}

type SourceActivity = typeof activities.$inferSelect;
type PreparedFile = { source: typeof courseDocuments.$inferSelect; newId: string; storageKey: string };
type PreparedPackage = { source: typeof scormPackages.$inferSelect; newId: string; storageKey: string };
type PreparedActivity = { activity: SourceActivity | null; files: PreparedFile[]; packages: PreparedPackage[]; missingFile: boolean };

/** Reads the source activity and, for a document or SCORM package, writes new copies of its files (journaled) before the transaction. */
async function prepareActivity(deps: CopyRunDeps, copy: CopyRecord, step: Extract<CourseCopyStep, { kind: 'activity' }>, journal: StorageJournal, written: string[]): Promise<PreparedActivity> {
  const [row] = await deps.db.select({ activity: activities, courseId: sections.courseId }).from(activities).innerJoin(sections, eq(sections.id, activities.sectionId)).where(eq(activities.id, step.id));
  if (!row || row.courseId !== copy.sourceCourseId) return { activity: null, files: [], packages: [], missingFile: false };
  const activity = row.activity;
  const missing: PreparedActivity = { activity, files: [], packages: [], missingFile: true };
  /** A stored file under a new key, or null when the source file is gone. */
  const copyFile = async (sourceKey: string): Promise<string | null> => {
    let bytes: Buffer;
    try {
      if (!(await deps.storage.exists(sourceKey))) return null;
      bytes = await deps.storage.read(sourceKey);
    } catch {
      throw new CopyStorageError('A document file could not be read');
    }
    const key = await journal.reserve();
    // Recorded before writing, so that a failed or partial write is removed too.
    written.push(key);
    try {
      if ((await deps.storage.put(bytes, key)) !== key) throw new Error('The file was not stored under its journaled key');
    } catch {
      throw new CopyStorageError('A document file could not be stored');
    }
    return key;
  };
  if (activity.type === 'scorm') {
    const ids = [...new Set([readScormConfig(activity.config)?.packageId, readScormConfig(activity.approvedConfig)?.packageId].filter((id): id is string => Boolean(id)))];
    const rows = ids.length ? await deps.db.select().from(scormPackages).where(and(inArray(scormPackages.id, ids), eq(scormPackages.activityId, activity.id))) : [];
    if (rows.length !== ids.length) return missing;
    const packages: PreparedPackage[] = [];
    for (const source of rows) {
      const storageKey = await copyFile(source.storageKey);
      if (!storageKey) return missing;
      packages.push({ source, newId: randomUUID(), storageKey });
    }
    return { activity, files: [], packages, missingFile: false };
  }
  if (activity.type !== 'file') return { activity, files: [], packages: [], missingFile: false };
  const wanted = [...new Set([readDocumentConfig(activity.config)?.documentId, readDocumentConfig(activity.approvedConfig)?.documentId].filter((id): id is string => Boolean(id)))];
  const documents = wanted.length ? await deps.db.select().from(courseDocuments).where(and(inArray(courseDocuments.id, wanted), eq(courseDocuments.activityId, activity.id))) : [];
  if (documents.length !== wanted.length) return missing;
  const files: PreparedFile[] = [];
  for (const document of documents) {
    const storageKey = await copyFile(document.storageKey);
    if (!storageKey) return missing;
    files.push({ source: document, newId: randomUUID(), storageKey });
  }
  return { activity, files, packages: [], missingFile: false };
}

async function applyStep(tx: Tx, deps: CopyRunDeps, copy: CopyRecord, step: CourseCopyStep, prepared: PreparedActivity | null): Promise<Outcome> {
  switch (step.kind) {
    case 'structure':
      return applyStructure(tx, deps, copy);
    case 'activity':
      return applyActivity(tx, deps, copy, step, prepared!);
    case 'announcements':
      return applyAnnouncements(tx, deps, copy);
    case 'calendar_events':
      return applyEvents(tx, deps, copy);
    case 'finish':
      return {};
  }
}

/** Sections (with summaries), prerequisites, resource folders, the course's rubric templates, certificate policy and exam facts. */
async function applyStructure(tx: Tx, deps: CopyRunDeps, copy: CopyRecord): Promise<Outcome> {
  const target = copy.targetCourseId;
  // Serialized with every other change to the target's sections (the same row lock as the section routes).
  await tx.select({ id: courses.id }).from(courses).where(eq(courses.id, target)).for('update');
  const sourceSections = await tx.select().from(sections).where(eq(sections.courseId, copy.sourceCourseId)).orderBy(asc(sections.position), asc(sections.id));
  const existing = await targetSections(tx, target);
  const reuse = matchSections(sourceSections, existing);
  let position = existing.reduce((next, section) => Math.max(next, section.position + 1), 0);
  const sectionPairs: Array<[string, string]> = [];
  for (const section of sourceSections) {
    const reused = reuse.get(section.id);
    if (reused) {
      if (existing.find((row) => row.id === reused)?.summary == null && section.summary !== null) await tx.update(sections).set({ summary: section.summary }).where(eq(sections.id, reused));
      sectionPairs.push([section.id, reused]);
      continue;
    }
    const [row] = await tx.insert(sections).values({ courseId: target, title: section.title, summary: section.summary, position: position++, isVisible: section.isVisible }).returning({ id: sections.id });
    sectionPairs.push([section.id, row!.id]);
  }
  await record(tx, copy.id, 'section', sectionPairs);
  const sectionIds = new Map(sectionPairs);

  // Prerequisites between copied sections; one that already exists, or that would close a cycle, is left out.
  const edges = await tx.select({ sectionId: sectionPrerequisites.sectionId, requiredSectionId: sectionPrerequisites.requiredSectionId }).from(sectionPrerequisites).where(eq(sectionPrerequisites.courseId, target));
  const prerequisitePairs: Array<[string, string]> = [];
  const sourcePrerequisites = await tx.select().from(sectionPrerequisites).where(eq(sectionPrerequisites.courseId, copy.sourceCourseId)).orderBy(asc(sectionPrerequisites.createdAt), asc(sectionPrerequisites.id));
  for (const prerequisite of sourcePrerequisites) {
    const sectionId = sectionIds.get(prerequisite.sectionId);
    const requiredSectionId = sectionIds.get(prerequisite.requiredSectionId);
    if (!sectionId || !requiredSectionId) continue;
    if (edges.some((edge) => edge.sectionId === sectionId && edge.requiredSectionId === requiredSectionId)) continue;
    if (hasCycle([...edges, { sectionId, requiredSectionId }])) continue;
    const [row] = await tx.insert(sectionPrerequisites).values({ courseId: target, sectionId, requiredSectionId, createdByUserId: deps.actorUserId }).returning({ id: sectionPrerequisites.id });
    edges.push({ sectionId, requiredSectionId });
    prerequisitePairs.push([prerequisite.id, row!.id]);
  }
  await record(tx, copy.id, 'prerequisite', prerequisitePairs);

  // Resource folders, after the folders a reused section may already have.
  const folders = await tx.select().from(resourceFolders).where(eq(resourceFolders.courseId, copy.sourceCourseId)).orderBy(asc(resourceFolders.sectionId), asc(resourceFolders.position), asc(resourceFolders.id));
  const nextFolder = new Map<string, number>();
  const folderPairs: Array<[string, string]> = [];
  for (const folder of folders) {
    const sectionId = sectionIds.get(folder.sectionId);
    if (!sectionId) continue;
    if (!nextFolder.has(sectionId)) {
      const [{ last } = { last: null }] = await tx.select({ last: max(resourceFolders.position) }).from(resourceFolders).where(eq(resourceFolders.sectionId, sectionId));
      nextFolder.set(sectionId, (last ?? -1) + 1);
    }
    const folderPosition = nextFolder.get(sectionId)!;
    nextFolder.set(sectionId, folderPosition + 1);
    const [row] = await tx.insert(resourceFolders).values({ courseId: target, sectionId, title: folder.title, position: folderPosition, createdByUserId: deps.actorUserId }).returning({ id: resourceFolders.id });
    folderPairs.push([folder.id, row!.id]);
  }
  await record(tx, copy.id, 'folder', folderPairs);

  const templates = await tx.select().from(rubricTemplates).where(and(eq(rubricTemplates.scope, 'course'), eq(rubricTemplates.courseId, copy.sourceCourseId))).orderBy(asc(rubricTemplates.createdAt), asc(rubricTemplates.id));
  const templatePairs: Array<[string, string]> = [];
  for (const template of templates) {
    const [row] = await tx
      .insert(rubricTemplates)
      .values({ scope: 'course', courseId: target, title: template.title, description: template.description, criteria: template.criteria, createdByUserId: deps.actorUserId })
      .returning({ id: rubricTemplates.id });
    templatePairs.push([template.id, row!.id]);
  }
  await record(tx, copy.id, 'rubric_template', templatePairs);

  // The certificate policy, unless the course already has its own; AP-PROG-01: only into a certification course.
  let certificatePolicy = 0;
  const [policy] = await tx.select().from(courseCertificatePolicies).where(eq(courseCertificatePolicies.courseId, copy.sourceCourseId));
  const [own] = await tx.select({ courseId: courseCertificatePolicies.courseId }).from(courseCertificatePolicies).where(eq(courseCertificatePolicies.courseId, target));
  const certification = issuesCertificates(await courseProgramType(tx, target));
  if (policy && !own && certification) {
    await tx.insert(courseCertificatePolicies).values({
      courseId: target,
      enabled: policy.enabled,
      requireCompletion: policy.requireCompletion,
      requireFinalGrade: policy.requireFinalGrade,
      minimumGradePercent: policy.minimumGradePercent,
      issuerName: policy.issuerName,
      signatories: policy.signatories,
      version: 1,
      updatedByUserId: deps.actorUserId,
    });
    await record(tx, copy.id, 'certificate_policy', [[copy.sourceCourseId, target]]);
    certificatePolicy = 1;
  }

  // AP-SCORM-02: a certification course's exam facts, by the same rule.
  let examFacts = 0;
  const [facts] = await tx.select().from(courseExamFacts).where(eq(courseExamFacts.courseId, copy.sourceCourseId));
  if (facts && certification) {
    const { questionCount, timeLimitMinutes, passPercent, answersPerQuestion } = facts;
    const inserted = await tx.insert(courseExamFacts).values({ courseId: target, questionCount, timeLimitMinutes, passPercent, answersPerQuestion, updatedByUserId: deps.actorUserId }).onConflictDoNothing().returning({ courseId: courseExamFacts.courseId });
    examFacts = inserted.length;
    if (examFacts) await record(tx, copy.id, 'exam_facts', [[copy.sourceCourseId, target]]);
  }

  return {
    counts: {
      sections: sourceSections.length,
      sectionsReused: reuse.size,
      prerequisites: prerequisitePairs.length,
      folders: folderPairs.length,
      rubricTemplates: templatePairs.length,
      certificatePolicy,
      examFacts,
    },
  };
}

const TYPE_COUNT: Partial<Record<SourceActivity['type'], keyof CourseCopyCounts>> = { page: 'lessons', link: 'links', file: 'documents', quiz: 'quizzes', assignment: 'assignments', scorm: 'scormPackages' };

/** One activity: its working copy, its approved version, and its documents, questions and study pack revisions. */
async function applyActivity(tx: Tx, deps: CopyRunDeps, copy: CopyRecord, step: Extract<CourseCopyStep, { kind: 'activity' }>, prepared: PreparedActivity): Promise<Outcome> {
  const source = prepared.activity;
  if (!source) return { skipped: [{ title: step.title, reason: 'SOURCE_REMOVED' }] };
  if (prepared.missingFile) return { skipped: [{ title: source.title, reason: 'FILE_MISSING' }] };
  const sectionId = (await mapped(tx, copy.id, 'section', [source.sectionId])).get(source.sectionId);
  // A section added to the source after the copy started is not part of it.
  if (!sectionId) return { skipped: [{ title: source.title, reason: 'SOURCE_REMOVED' }] };
  const folderId = source.folderId ? ((await mapped(tx, copy.id, 'folder', [source.folderId])).get(source.folderId) ?? null) : null;

  // The section lock gives concurrent additions distinct positions (as the activity routes do).
  await tx.select({ id: sections.id }).from(sections).where(eq(sections.id, sectionId)).for('update');
  const [{ last } = { last: null }] = await tx.select({ last: max(activities.position) }).from(activities).where(eq(activities.sectionId, sectionId));
  let studyMain = source.studyMain;
  if (studyMain) {
    const [main] = await tx.select({ id: activities.id }).from(activities).where(and(eq(activities.sectionId, sectionId), eq(activities.studyMain, true))).limit(1);
    if (main) studyMain = false;
  }

  const documentIds = new Map(prepared.files.map((file) => [file.source.id, file.newId]));
  const packageIds = new Map(prepared.packages.map((pkg) => [pkg.source.id, pkg.newId]));
  const summaryIds = new Map<string, string>();
  const wantedSummaries = [...new Set([readDocumentConfig(source.config)?.summaryId, readDocumentConfig(source.approvedConfig)?.summaryId].filter((id): id is string => Boolean(id)))];
  const summaries =
    source.type === 'file' && wantedSummaries.length && documentIds.size
      ? await tx.select().from(documentSummaries).where(and(inArray(documentSummaries.id, wantedSummaries), inArray(documentSummaries.documentId, [...documentIds.keys()])))
      : [];
  for (const summary of summaries) summaryIds.set(summary.id, randomUUID());
  const questions = source.type === 'quiz' ? await tx.select().from(quizQuestions).where(eq(quizQuestions.activityId, source.id)).orderBy(asc(quizQuestions.position), asc(quizQuestions.id)) : [];
  const questionIds = new Map(questions.map((question) => [question.id, randomUUID()]));

  const remap = (config: ActivityConfig): ActivityConfig => {
    if (source.type === 'file') {
      const pointer = readDocumentConfig(config);
      if (!pointer) return { ...config };
      return { ...config, documentId: documentIds.get(pointer.documentId) ?? randomUUID(), summaryId: summaryIds.get(pointer.summaryId) ?? randomUUID() };
    }
    if (source.type === 'scorm') return { ...config, packageId: packageIds.get(String(config.packageId)) ?? randomUUID() };
    if (source.type === 'assignment') return shiftAssignmentDates(config, copy.shiftDays, deps.timeZone);
    if (source.type === 'quiz' && Array.isArray(config.questions)) {
      // The approved snapshot's questions take the new ids of the working questions they were published from.
      return { ...config, questions: (config.questions as Array<Record<string, unknown>>).map((question) => ({ ...question, id: (typeof question.id === 'string' && questionIds.get(question.id)) || randomUUID() })) };
    }
    return { ...config };
  };

  const [created] = await tx
    .insert(activities)
    .values({ sectionId, type: source.type, title: source.title, position: (last ?? -1) + 1, isVisible: source.isVisible, config: remap(source.config), reviewStatus: 'draft', folderId, studyMain })
    .returning({ id: activities.id });
  const activityId = created!.id;

  if (prepared.files.length) {
    await tx.insert(courseDocuments).values(
      prepared.files.map(({ source: document, newId, storageKey }) => ({
        id: newId,
        activityId,
        storageKey,
        fileName: document.fileName,
        format: document.format,
        byteSize: document.byteSize,
        sha256: document.sha256,
        extractionStatus: document.extractionStatus,
        extractionDetail: document.extractionDetail,
        segments: document.segments,
        characterCount: document.characterCount,
        truncated: document.truncated,
        structure: document.structure,
        malwareScanStatus: document.malwareScanStatus,
        malwareScanner: document.malwareScanner,
        uploadedByUserId: document.uploadedByUserId,
      })),
    );
    // AP-REBUILD-01B: a PDF that was read is not read again (a reading still going on is not copied: the copy starts its own).
    const newIds = new Map(prepared.files.map((file) => [file.source.id, file.newId]));
    const readings = await tx.select().from(documentExtractions).where(and(inArray(documentExtractions.documentId, [...newIds.keys()]), eq(documentExtractions.status, 'complete')));
    if (readings.length) await tx.insert(documentExtractions).values(readings.map((reading) => ({ ...reading, documentId: newIds.get(reading.documentId)! })));
  }
  if (summaries.length) {
    await tx.insert(documentSummaries).values(
      summaries.map((summary) => ({
        id: summaryIds.get(summary.id)!,
        documentId: documentIds.get(summary.documentId)!,
        revision: summary.revision,
        provider: summary.provider,
        mode: summary.mode,
        strategy: summary.strategy,
        status: summary.status,
        points: summary.points,
        sourceCharacterCount: summary.sourceCharacterCount,
        createdByUserId: summary.createdByUserId,
      })),
    );
  }
  if (questions.length) {
    await tx.insert(quizQuestions).values(
      questions.map((question) => ({
        id: questionIds.get(question.id)!,
        activityId,
        position: question.position,
        type: question.type,
        prompt: question.prompt,
        options: question.options,
        correctAnswer: question.correctAnswer,
        points: question.points,
      })),
    );
  }
  // AP-SCORM-02: the packages with the list of their files (the same bytes, so the same places in the new zip).
  for (const { source: pkg, newId, storageKey } of prepared.packages) {
    const { id: _id, createdAt: _createdAt, ...facts } = pkg;
    await tx.insert(scormPackages).values({ ...facts, id: newId, activityId, storageKey });
    await tx.insert(scormPackageFiles).select(
      tx
        .select({
          packageId: sql<string>`${newId}::uuid`.as('package_id'),
          pathKey: scormPackageFiles.pathKey,
          dataOffset: scormPackageFiles.dataOffset,
          compressedSize: scormPackageFiles.compressedSize,
          size: scormPackageFiles.size,
          method: scormPackageFiles.method,
        })
        .from(scormPackageFiles)
        .where(eq(scormPackageFiles.packageId, pkg.id)),
    );
  }
  // The approved version is set after the documents exist (the tutor's document search index is filled from it).
  if (source.approvedConfig && source.approvedTitle && source.approvedAt) {
    const approved = source.reviewStatus === 'approved';
    await tx
      .update(activities)
      .set({
        approvedTitle: source.approvedTitle,
        approvedConfig: remap(source.approvedConfig),
        approvedAt: source.approvedAt,
        approvedByUserId: source.approvedByUserId,
        ...(approved ? { reviewStatus: 'approved' as const, reviewedAt: source.reviewedAt, reviewedByUserId: source.reviewedByUserId } : {}),
      })
      .where(eq(activities.id, activityId));
  }

  // Study pack revisions of the copied documents: the approved one stays approved, a working one is copied as a draft.
  const packs = documentIds.size
    ? await tx
        .select()
        .from(studyPacks)
        .where(and(eq(studyPacks.activityId, source.id), inArray(studyPacks.status, ['approved', 'draft', 'submitted']), inArray(studyPacks.documentId, [...documentIds.keys()])))
        .orderBy(asc(studyPacks.revision))
    : [];
  const packPairs: Array<[string, string]> = [];
  for (const pack of packs) {
    const approved = pack.status === 'approved';
    const [row] = await tx
      .insert(studyPacks)
      .values({
        activityId,
        documentId: documentIds.get(pack.documentId)!,
        revision: pack.revision,
        status: approved ? 'approved' : 'draft',
        generator: pack.generator,
        generatorVersion: pack.generatorVersion,
        pack: pack.pack,
        restoredPages: pack.restoredPages,
        buildMs: pack.buildMs,
        packBytes: pack.packBytes,
        createdByUserId: pack.createdByUserId,
        ...(approved ? { submittedByUserId: pack.submittedByUserId, submittedAt: pack.submittedAt, reviewedByUserId: pack.reviewedByUserId, reviewedAt: pack.reviewedAt } : {}),
      })
      .returning({ id: studyPacks.id });
    packPairs.push([pack.id, row!.id]);
  }

  await record(tx, copy.id, 'activity', [[source.id, activityId]]);
  await record(
    tx,
    copy.id,
    'document',
    prepared.files.map((file) => [file.source.id, file.newId]),
  );
  await record(
    tx,
    copy.id,
    'summary',
    summaries.map((summary) => [summary.id, summaryIds.get(summary.id)!]),
  );
  await record(
    tx,
    copy.id,
    'question',
    questions.map((question) => [question.id, questionIds.get(question.id)!]),
  );
  await record(tx, copy.id, 'study_pack', packPairs);
  await record(
    tx,
    copy.id,
    'scorm_package',
    prepared.packages.map((pkg) => [pkg.source.id, pkg.newId]),
  );

  const counts: Partial<CourseCopyCounts> = {};
  const kind = TYPE_COUNT[source.type];
  if (kind) counts[kind] = 1;
  if (questions.length) counts.questions = questions.length;
  if (packPairs.length) counts.studyPacks = 1;
  return { counts };
}

/** Announcements that are not archived; published ones stay published, at the same point of the new term. */
async function applyAnnouncements(tx: Tx, deps: CopyRunDeps, copy: CopyRecord): Promise<Outcome> {
  const rows = await copiedAnnouncements(tx, copy.sourceCourseId);
  const pairs: Array<[string, string]> = [];
  for (const announcement of rows) {
    const [row] = await tx
      .insert(announcements)
      .values({
        scope: 'course',
        courseId: copy.targetCourseId,
        title: announcement.title,
        body: announcement.body,
        status: announcement.status,
        pinned: announcement.pinned,
        publishAt: announcement.publishAt ? shiftInstant(announcement.publishAt, copy.shiftDays, deps.timeZone) : null,
        createdByUserId: announcement.createdByUserId,
        updatedByUserId: deps.actorUserId,
      })
      .returning({ id: announcements.id });
    pairs.push([announcement.id, row!.id]);
  }
  await record(tx, copy.id, 'announcement', pairs);
  return { counts: { announcements: pairs.length } };
}

/**
 * Calendar events that are not cancelled, with their units and session details. A session number the course already
 * uses makes the copy an ordinary event (no session details); a classroom link created for one session (a Meet space)
 * is not copied, other links are.
 */
async function applyEvents(tx: Tx, deps: CopyRunDeps, copy: CopyRecord): Promise<Outcome> {
  const rows = await copiedEvents(tx, copy.sourceCourseId);
  if (!rows.length) return { counts: { calendarEvents: 0 } };
  const eventIds = rows.map((row) => row.id);
  const meetSpaces = new Set((await tx.select({ eventId: calendarEventMeetSpaces.eventId }).from(calendarEventMeetSpaces).where(inArray(calendarEventMeetSpaces.eventId, eventIds))).map((row) => row.eventId));
  const units = await tx.select().from(calendarEventUnits).where(inArray(calendarEventUnits.eventId, eventIds));
  const sectionIds = await mapped(tx, copy.id, 'section', [...new Set(units.map((unit) => unit.sectionId))]);
  const activityIds = await mapped(tx, copy.id, 'activity', [...new Set(rows.map((row) => row.sessionActivityId).filter((id): id is string => Boolean(id)))]);
  const taken = new Set(
    (
      await tx
        .select({ number: calendarEvents.sessionNumber })
        .from(calendarEvents)
        .where(and(eq(calendarEvents.courseId, copy.targetCourseId), ne(calendarEvents.status, 'cancelled')))
    )
      .map((row) => row.number)
      .filter((number): number is number => number !== null),
  );
  const pairs: Array<[string, string]> = [];
  for (const event of rows) {
    const moved = shiftEvent(event, copy.shiftDays);
    const session = event.sessionNumber !== null && event.sessionMode !== null && !taken.has(event.sessionNumber);
    if (session) taken.add(event.sessionNumber!);
    const [row] = await tx
      .insert(calendarEvents)
      .values({
        scope: 'course',
        courseId: copy.targetCourseId,
        title: event.title,
        description: event.description,
        allDay: event.allDay,
        ...moved,
        timeZone: event.timeZone,
        status: event.status,
        publishedAt: event.status === 'published' ? new Date() : null,
        sessionNumber: session ? event.sessionNumber : null,
        sessionMode: session ? event.sessionMode : null,
        joinUrl: session && !meetSpaces.has(event.id) ? event.joinUrl : null,
        sessionActivityId: session && event.sessionActivityId ? (activityIds.get(event.sessionActivityId) ?? null) : null,
        createdByUserId: event.createdByUserId,
        updatedByUserId: deps.actorUserId,
      })
      .returning({ id: calendarEvents.id });
    const eventUnits = units.filter((unit) => unit.eventId === event.id && sectionIds.has(unit.sectionId));
    if (eventUnits.length) await tx.insert(calendarEventUnits).values(eventUnits.map((unit) => ({ eventId: row!.id, courseId: copy.targetCourseId, sectionId: sectionIds.get(unit.sectionId)! })));
    pairs.push([event.id, row!.id]);
  }
  await record(tx, copy.id, 'calendar_event', pairs);
  return { counts: { calendarEvents: pairs.length } };
}
