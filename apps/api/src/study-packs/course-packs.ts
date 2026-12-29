/**
 * The approved study packs of one course that a reader may open, and the reader's own summary of each: shared by the
 * course summary (AP-STUDY-04) and the course home (AP-PROG-02), so both follow the same rule.
 */
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { CourseAccess } from '../auth/authorization.js';
import type { Database } from '../db/client.js';
import { activities, sections, studyPackAttempts, studyPackCardStates, studyPackProgress, studyPacks } from '../db/schema/index.js';
import { readDocumentConfig } from '../documents/model.js';
import { readerSummary } from './insights.js';
import type { StudyPack } from './types.js';
import { practiceIndex, withDocumentTitle } from './views.js';

type Reader = Pick<Database, 'select' | 'selectDistinct'>;
/** Packs summarized per course (one per section at most). */
const COURSE_SUMMARY_LIMIT = 20;

export type CoursePack = { activityId: string; sectionId: string; title: string; revision: number; pack: StudyPack };

/**
 * In course order: the approved pack of each section's main study document (AP-STUDY-07A), while it belongs to the
 * document's current file. `studentView` keeps the approved, visible documents of visible sections (what students read,
 * whoever asks); staff otherwise also see those of hidden or not yet approved documents. `locked` sections are left out.
 */
export async function readableCoursePacks(
  reader: Reader,
  access: CourseAccess,
  options: { studentView: boolean; locked: ReadonlySet<string>; activityId?: string | undefined },
): Promise<CoursePack[]> {
  const { studentView, locked, activityId } = options;
  const documents = await reader
    .select({
      id: activities.id,
      title: activities.title,
      approvedTitle: activities.approvedTitle,
      sectionId: activities.sectionId,
      isVisible: activities.isVisible,
      config: activities.config,
      approvedConfig: activities.approvedConfig,
      sectionVisible: sections.isVisible,
    })
    .from(activities)
    .innerJoin(sections, eq(sections.id, activities.sectionId))
    .where(and(eq(sections.courseId, access.course.id), eq(activities.type, 'file'), eq(activities.studyMain, true), activityId ? eq(activities.id, activityId) : undefined))
    .orderBy(asc(sections.position), asc(activities.position), asc(activities.id));
  const readable = documents.filter((document) => !locked.has(document.sectionId) && (!studentView || (document.sectionVisible && document.isVisible && document.approvedConfig !== null)));
  if (!readable.length) return [];
  const live = await reader
    .select()
    .from(studyPacks)
    .where(and(inArray(studyPacks.activityId, readable.map((document) => document.id)), eq(studyPacks.status, 'approved')));
  const byActivity = new Map(live.map((row) => [row.activityId, row]));
  return readable
    .flatMap((document) => {
      const row = byActivity.get(document.id);
      const pointer = readDocumentConfig(studentView ? document.approvedConfig : (document.approvedConfig ?? document.config));
      if (!row?.pack || !pointer || row.documentId !== pointer.documentId) return [];
      const title = studentView ? (document.approvedTitle ?? document.title) : document.title;
      return [{ activityId: document.id, sectionId: document.sectionId, title, revision: row.revision, pack: withDocumentTitle(row.pack, title) }];
    })
    .slice(0, COURSE_SUMMARY_LIMIT);
}

/**
 * One reader's own module states, sections read, cards due and where to continue, per pack. Never anyone else's.
 * `openedAt` is when the reader last opened a section of the pack (the course home continues there).
 */
export async function packSummaries(reader: Reader, userId: string, packs: readonly CoursePack[], now: Date) {
  if (!packs.length) return [];
  const ids = packs.map((entry) => entry.activityId);
  const progressRows = await reader.select().from(studyPackProgress).where(and(eq(studyPackProgress.userId, userId), inArray(studyPackProgress.activityId, ids)));
  const bestRows = await reader
    .select({ activityId: studyPackAttempts.activityId, moduleId: studyPackAttempts.moduleId, best: sql<number>`max(${studyPackAttempts.percent})::int` })
    .from(studyPackAttempts)
    .where(and(eq(studyPackAttempts.userId, userId), inArray(studyPackAttempts.activityId, ids), eq(studyPackAttempts.kind, 'practice'), isNotNull(studyPackAttempts.finishedAt)))
    .groupBy(studyPackAttempts.activityId, studyPackAttempts.moduleId);
  const cardRows = await reader
    .select({ activityId: studyPackCardStates.activityId, cardId: studyPackCardStates.cardId, dueAt: studyPackCardStates.dueAt })
    .from(studyPackCardStates)
    .where(and(eq(studyPackCardStates.userId, userId), inArray(studyPackCardStates.activityId, ids)));
  return packs.map(({ activityId, title, revision, pack }) => {
    const index = practiceIndex(pack);
    const known = new Set(index.modules.flatMap((module) => module.sections));
    const progress = progressRows.find((entry) => entry.activityId === activityId);
    const read = new Set((progress?.readSections ?? []).filter((id) => known.has(id)));
    const lastSectionId = progress?.lastSectionId && known.has(progress.lastSectionId) ? progress.lastSectionId : null;
    const best = new Map(bestRows.filter((entry) => entry.activityId === activityId).map((entry) => [entry.moduleId ?? '', entry.best]));
    const cardDue = new Map(cardRows.filter((entry) => entry.activityId === activityId).map((entry) => [entry.cardId, entry.dueAt]));
    const summary = { activityId, title, language: pack.language, revision, ...readerSummary(index, { read, lastSectionId, best, cardDue, now }) };
    return { summary, openedAt: lastSectionId ? progress!.updatedAt : null };
  });
}
