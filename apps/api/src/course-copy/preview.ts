/**
 * AP-TERM-01 what copying one course's content into another would create: the counts per type, the documents, and every
 * date with its new value. Read-only. The same reading of the source fixes a copy's plan when it starts.
 */
import { and, asc, count, eq, inArray, ne } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import {
  activities,
  announcements,
  calendarEvents,
  courseCertificatePolicies,
  courseDocuments,
  courseExamFacts,
  courses,
  quizQuestions,
  resourceFolders,
  rubricTemplates,
  sectionPrerequisites,
  sections,
  studyPacks,
  terms,
  type ActivityConfig,
  type CourseCopyCounts,
  type CourseCopyStep,
  type CourseStatus,
} from '../db/schema/index.js';
import { courseProgramType, issuesCertificates } from '../academics/program-type.js';
import { readDocumentConfig } from '../documents/model.js';
import { offeredActivity } from '../scorm/switch.js';
import { shiftAssignmentDates, shiftEvent, shiftInstant } from './dates.js';

export const EMPTY_COUNTS: Required<CourseCopyCounts> = {
  sections: 0,
  sectionsReused: 0,
  prerequisites: 0,
  folders: 0,
  lessons: 0,
  links: 0,
  documents: 0,
  quizzes: 0,
  questions: 0,
  assignments: 0,
  rubricTemplates: 0,
  studyPacks: 0,
  certificatePolicy: 0,
  examFacts: 0,
  scormPackages: 0,
  announcements: 0,
  calendarEvents: 0,
};

export type CopyTerm = { id: string; code: string; name: string; startsOn: string };
export type CopyCourse = { id: string; code: string; title: string; status: CourseStatus; templateId: string | null; term: CopyTerm };

/** A course with its term, or null. */
export async function loadCopyCourse(db: Pick<Database, 'select'>, courseId: string): Promise<CopyCourse | null> {
  const [row] = await db
    .select({
      id: courses.id,
      code: courses.code,
      title: courses.title,
      status: courses.status,
      templateId: courses.templateId,
      term: { id: terms.id, code: terms.code, name: terms.name, startsOn: terms.startsOn },
    })
    .from(courses)
    .innerJoin(terms, eq(terms.id, courses.termId))
    .where(eq(courses.id, courseId));
  return row ?? null;
}

/** Whole days from one YYYY-MM-DD date to another (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Titles compared without case or spacing differences ("Unit  1 " = "unit 1"). */
export const sameTitle = (a: string, b: string) => normalizeTitle(a) === normalizeTitle(b);
const normalizeTitle = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('und');

/**
 * Pairs source sections with the target's EMPTY sections of the same title (a new offering created from the subject has
 * the subject's sections, still empty), in order, each target section used once. Unpaired source sections are added.
 */
export function matchSections(source: ReadonlyArray<{ id: string; title: string }>, target: ReadonlyArray<{ id: string; title: string; empty: boolean }>): Map<string, string> {
  const free = target.filter((section) => section.empty);
  const used = new Set<string>();
  const matches = new Map<string, string>();
  for (const section of source) {
    const match = free.find((candidate) => !used.has(candidate.id) && sameTitle(candidate.title, section.title));
    if (!match) continue;
    used.add(match.id);
    matches.set(section.id, match.id);
  }
  return matches;
}

/** The target course's sections, each with whether it is still empty (no activity, no folder). */
export async function targetSections(db: Pick<Database, 'select' | 'selectDistinct'>, courseId: string) {
  const rows = await db.select({ id: sections.id, title: sections.title, summary: sections.summary, position: sections.position }).from(sections).where(eq(sections.courseId, courseId)).orderBy(asc(sections.position), asc(sections.id));
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const used = new Set<string>([
    ...(await db.selectDistinct({ id: activities.sectionId }).from(activities).where(inArray(activities.sectionId, ids))).map((row) => row.id),
    ...(await db.selectDistinct({ id: resourceFolders.sectionId }).from(resourceFolders).where(inArray(resourceFolders.sectionId, ids))).map((row) => row.id),
  ]);
  return rows.map((row) => ({ ...row, empty: !used.has(row.id) }));
}

export async function activityCount(db: Pick<Database, 'select'>, courseId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(activities).innerJoin(sections, eq(sections.id, activities.sectionId)).where(and(eq(sections.courseId, courseId), offeredActivity()));
  return row?.n ?? 0;
}

/** The source's activities in course order (sections, then activities, by position). */
export async function sourceActivities(db: Pick<Database, 'select'>, courseId: string) {
  return db
    .select({
      id: activities.id,
      type: activities.type,
      title: activities.title,
      config: activities.config,
      approvedTitle: activities.approvedTitle,
      approvedConfig: activities.approvedConfig,
      studyMain: activities.studyMain,
      sectionTitle: sections.title,
    })
    .from(activities)
    .innerJoin(sections, eq(sections.id, activities.sectionId))
    .where(and(eq(sections.courseId, courseId), offeredActivity()))
    .orderBy(asc(sections.position), asc(sections.id), asc(activities.position), asc(activities.id));
}

export type CopyOptions = { announcements: boolean; calendarEvents: boolean };

/** The plan of a copy: the structure, every source activity in course order, then the optional communications. */
export function planSteps(activityRows: ReadonlyArray<{ id: string; title: string }>, options: CopyOptions): CourseCopyStep[] {
  return [
    { kind: 'structure' },
    ...activityRows.map((row) => ({ kind: 'activity' as const, id: row.id, title: row.title })),
    ...(options.announcements ? [{ kind: 'announcements' as const }] : []),
    ...(options.calendarEvents ? [{ kind: 'calendar_events' as const }] : []),
    { kind: 'finish' },
  ];
}

type DateEntry = { kind: 'assignment_due' | 'assignment_late_until' | 'announcement_publish' | 'event_start' | 'event_end'; title: string; approvedVersion?: boolean; from: string; to: string };

/** Announcements (not archived) and calendar events (not cancelled) of a course: what a copy takes when asked to. */
export const copiedAnnouncements = (db: Pick<Database, 'select'>, courseId: string) =>
  db
    .select()
    .from(announcements)
    .where(and(eq(announcements.courseId, courseId), ne(announcements.status, 'archived')))
    .orderBy(asc(announcements.createdAt), asc(announcements.id));
export const copiedEvents = (db: Pick<Database, 'select'>, courseId: string) =>
  db
    .select()
    .from(calendarEvents)
    .where(and(eq(calendarEvents.courseId, courseId), ne(calendarEvents.status, 'cancelled')))
    .orderBy(asc(calendarEvents.startsAt), asc(calendarEvents.id));

export async function previewCopy(db: Pick<Database, 'select' | 'selectDistinct'>, source: CopyCourse, target: CopyCourse, options: CopyOptions, timeZone: string) {
  const shiftDays = daysBetween(source.term.startsOn, target.term.startsOn);
  const counts = { ...EMPTY_COUNTS };

  const sourceSectionRows = await db.select({ id: sections.id, title: sections.title }).from(sections).where(eq(sections.courseId, source.id)).orderBy(asc(sections.position), asc(sections.id));
  const reused = matchSections(sourceSectionRows, await targetSections(db, target.id));
  counts.sections = sourceSectionRows.length;
  counts.sectionsReused = reused.size;
  counts.prerequisites = (await db.select({ n: count() }).from(sectionPrerequisites).where(eq(sectionPrerequisites.courseId, source.id)))[0]?.n ?? 0;
  counts.folders = (await db.select({ n: count() }).from(resourceFolders).where(eq(resourceFolders.courseId, source.id)))[0]?.n ?? 0;
  counts.rubricTemplates = (await db.select({ n: count() }).from(rubricTemplates).where(and(eq(rubricTemplates.scope, 'course'), eq(rubricTemplates.courseId, source.id))))[0]?.n ?? 0;
  const [sourcePolicy] = await db.select({ courseId: courseCertificatePolicies.courseId }).from(courseCertificatePolicies).where(eq(courseCertificatePolicies.courseId, source.id));
  const [targetPolicy] = await db.select({ courseId: courseCertificatePolicies.courseId }).from(courseCertificatePolicies).where(eq(courseCertificatePolicies.courseId, target.id));
  // AP-PROG-01: a policy is only copied into a certification course.
  const certification = issuesCertificates(await courseProgramType(db, target.id));
  counts.certificatePolicy = sourcePolicy && !targetPolicy && certification ? 1 : 0;
  const factsOf = await db.select({ courseId: courseExamFacts.courseId }).from(courseExamFacts).where(inArray(courseExamFacts.courseId, [source.id, target.id]));
  counts.examFacts = certification && factsOf.length === 1 && factsOf[0]!.courseId === source.id ? 1 : 0;

  const rows = await sourceActivities(db, source.id);
  const quizIds = rows.filter((row) => row.type === 'quiz').map((row) => row.id);
  const questionCounts = quizIds.length
    ? new Map((await db.select({ id: quizQuestions.activityId, n: count() }).from(quizQuestions).where(inArray(quizQuestions.activityId, quizIds)).groupBy(quizQuestions.activityId)).map((row) => [row.id, row.n]))
    : new Map<string, number>();
  const fileIds = rows.filter((row) => row.type === 'file').map((row) => row.id);
  const documentRows = fileIds.length
    ? await db.select({ id: courseDocuments.id, activityId: courseDocuments.activityId, byteSize: courseDocuments.byteSize }).from(courseDocuments).where(inArray(courseDocuments.activityId, fileIds))
    : [];
  const packRows = fileIds.length
    ? await db
        .select({ activityId: studyPacks.activityId, documentId: studyPacks.documentId, status: studyPacks.status })
        .from(studyPacks)
        .where(and(inArray(studyPacks.activityId, fileIds), inArray(studyPacks.status, ['approved', 'draft', 'submitted'])))
    : [];

  const documents: Array<{ activityId: string; sectionTitle: string; title: string; fileName: string; format: 'pdf' | 'docx' | 'pptx'; byteSize: number; mainStudyDocument: boolean; approved: boolean; studyPack: 'approved' | 'draft' | 'none' }> = [];
  const dates: DateEntry[] = [];
  for (const row of rows) {
    if (row.type === 'page') counts.lessons += 1;
    else if (row.type === 'link') counts.links += 1;
    else if (row.type === 'scorm') counts.scormPackages += 1;
    else if (row.type === 'quiz') {
      counts.quizzes += 1;
      counts.questions += questionCounts.get(row.id) ?? 0;
    } else if (row.type === 'assignment') {
      counts.assignments += 1;
      dates.push(...assignmentDates(row.title, row.config, row.approvedConfig, shiftDays, timeZone));
    } else if (row.type === 'file') {
      counts.documents += 1;
      const working = readDocumentConfig(row.config);
      const approved = readDocumentConfig(row.approvedConfig);
      const ids = new Set([working?.documentId, approved?.documentId].filter((id): id is string => Boolean(id)));
      const shown = working ?? approved;
      const packs = packRows.filter((pack) => pack.activityId === row.id && ids.has(pack.documentId));
      const studyPack = packs.some((pack) => pack.status === 'approved') ? 'approved' : packs.length ? 'draft' : 'none';
      if (studyPack !== 'none') counts.studyPacks += 1;
      documents.push({
        activityId: row.id,
        sectionTitle: row.sectionTitle,
        title: row.title,
        fileName: shown?.fileName ?? '',
        format: shown?.format ?? 'pdf',
        byteSize: documentRows.filter((document) => document.activityId === row.id && ids.has(document.id)).reduce((sum, document) => sum + document.byteSize, 0),
        mainStudyDocument: row.studyMain,
        approved: row.approvedConfig !== null,
        studyPack,
      });
    }
  }

  const sourceAnnouncements = await copiedAnnouncements(db, source.id);
  const sourceEvents = await copiedEvents(db, source.id);
  if (options.announcements) {
    counts.announcements = sourceAnnouncements.length;
    for (const announcement of sourceAnnouncements) {
      if (announcement.publishAt) dates.push({ kind: 'announcement_publish', title: announcement.title, from: announcement.publishAt.toISOString(), to: shiftInstant(announcement.publishAt, shiftDays, timeZone).toISOString() });
    }
  }
  if (options.calendarEvents) {
    counts.calendarEvents = sourceEvents.length;
    for (const event of sourceEvents) {
      const moved = shiftEvent(event, shiftDays);
      if (event.allDay) {
        dates.push({ kind: 'event_start', title: event.title, from: event.startDate!, to: moved.startDate! });
        dates.push({ kind: 'event_end', title: event.title, from: event.endDate!, to: moved.endDate! });
      } else {
        dates.push({ kind: 'event_start', title: event.title, from: event.startsAt.toISOString(), to: moved.startsAt.toISOString() });
        dates.push({ kind: 'event_end', title: event.title, from: event.endsAt.toISOString(), to: moved.endsAt.toISOString() });
      }
    }
  }

  const targetActivityCount = await activityCount(db, target.id);
  return {
    source: { id: source.id, code: source.code, title: source.title, term: source.term },
    target: { id: target.id, code: target.code, title: target.title, status: target.status, term: target.term },
    shiftDays,
    targetActivityCount,
    appendRequired: targetActivityCount > 0,
    counts,
    available: { announcements: sourceAnnouncements.length, calendarEvents: sourceEvents.length },
    documents,
    dates,
  };
}

/** The due and late-until dates of an assignment (the approved version's only when they differ), with their new values. */
function assignmentDates(title: string, working: ActivityConfig, approved: ActivityConfig | null, shiftDays: number, timeZone: string): DateEntry[] {
  const entries = (config: ActivityConfig, approvedVersion: boolean): DateEntry[] => {
    const moved = shiftAssignmentDates(config, shiftDays, timeZone);
    const out: DateEntry[] = [];
    const extra = approvedVersion ? { approvedVersion: true } : {};
    if (typeof config.dueAt === 'string' && typeof moved.dueAt === 'string') out.push({ kind: 'assignment_due', title, ...extra, from: config.dueAt, to: moved.dueAt });
    if (typeof config.lateUntil === 'string' && typeof moved.lateUntil === 'string') out.push({ kind: 'assignment_late_until', title, ...extra, from: config.lateUntil, to: moved.lateUntil });
    return out;
  };
  const list = entries(working, false);
  if (approved && (approved.dueAt !== working.dueAt || approved.lateUntil !== working.lateUntil)) list.push(...entries(approved, true));
  return list;
}
