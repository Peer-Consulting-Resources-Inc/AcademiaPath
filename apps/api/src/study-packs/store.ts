/**
 * AP-STUDY-01 study pack revisions. One activity has at most one working revision (draft, submitted or failed) and at
 * most one approved revision (the live pack students see); older ones are superseded and kept.
 */
import { and, eq, inArray, max } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { studyPacks } from '../db/schema/index.js';
import type { BuildOutcome } from './build.js';

export type StudyPackRow = typeof studyPacks.$inferSelect;
type Executor = Pick<Database, 'select' | 'insert' | 'update'>;

export const WORKING_STATUSES = ['draft', 'submitted', 'failed'] as const;

/** The working and the live revision of an activity (`lock` locks the working one for update). */
export async function packRevisions(executor: Executor, activityId: string, lock = false): Promise<{ working: StudyPackRow | null; live: StudyPackRow | null }> {
  const workingQuery = executor
    .select()
    .from(studyPacks)
    .where(and(eq(studyPacks.activityId, activityId), inArray(studyPacks.status, [...WORKING_STATUSES])))
    .limit(1);
  const [working] = lock ? await workingQuery.for('update') : await workingQuery;
  const [live] = await executor
    .select()
    .from(studyPacks)
    .where(and(eq(studyPacks.activityId, activityId), eq(studyPacks.status, 'approved')))
    .limit(1);
  return { working: working ?? null, live: live ?? null };
}

/** Stores a build outcome as the next revision of the activity: a draft with its pack, or a failed revision. */
export async function insertRevision(
  tx: Executor,
  values: { activityId: string; documentId: string; outcome: BuildOutcome; restoredPages: number[]; userId: string },
): Promise<StudyPackRow> {
  const [{ last } = { last: null }] = await tx.select({ last: max(studyPacks.revision) }).from(studyPacks).where(eq(studyPacks.activityId, values.activityId));
  const { outcome } = values;
  const [row] = await tx
    .insert(studyPacks)
    .values({
      activityId: values.activityId,
      documentId: values.documentId,
      revision: (last ?? 0) + 1,
      status: outcome.ok ? 'draft' : 'failed',
      generator: outcome.generator,
      generatorVersion: outcome.generatorVersion,
      pack: outcome.ok ? outcome.pack : null,
      failureCode: outcome.ok ? null : outcome.code,
      failureMessage: outcome.ok ? null : outcome.message,
      restoredPages: values.restoredPages,
      buildMs: outcome.buildMs,
      packBytes: outcome.ok ? outcome.bytes : null,
      createdByUserId: values.userId,
    })
    .returning();
  if (!row) throw new Error('Study pack revision was not stored');
  return row;
}

/** Audit data of a build: metadata and counts only, never document text. */
export function buildAudit(row: StudyPackRow) {
  const stats = row.pack?.stats;
  return {
    activityId: row.activityId,
    documentId: row.documentId,
    revision: row.revision,
    status: row.status,
    generator: row.generator,
    generatorVersion: row.generatorVersion,
    buildMs: row.buildMs,
    packBytes: row.packBytes,
    failureCode: row.failureCode,
    restoredPages: row.restoredPages,
    counts: stats ? { modules: stats.modules, sections: stats.sections, terms: stats.terms, flashcards: stats.flashcards, questions: stats.questions } : null,
  };
}
