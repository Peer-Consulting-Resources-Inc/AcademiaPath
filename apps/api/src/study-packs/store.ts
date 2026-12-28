/**
 * AP-STUDY-01 study pack revisions. One activity has at most one working revision (draft, submitted or failed) and at
 * most one approved revision (the live pack students see); older ones are superseded and kept.
 */
import { and, desc, eq, inArray, isNotNull, max } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { studyPacks } from '../db/schema/index.js';
import type { BuildOutcome } from './build.js';
import { FAILURE_MESSAGES } from './generator.js';
import { carryOverTeamItems } from './team.js';
import { PACK_LIMITS } from './types.js';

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

/**
 * Stores a build outcome as the next revision of the activity: a draft with its pack, or a failed revision. AP-STUDY-07B:
 * a successful build keeps the items the course team added to the latest revision that has a pack (see
 * study-packs/team.ts); a pack that the carried items would take over the size cap is stored as failed (`too_large`).
 */
export async function insertRevision(
  tx: Executor,
  values: { activityId: string; documentId: string; outcome: BuildOutcome; restoredPages: number[]; userId: string },
): Promise<StudyPackRow> {
  const [{ last } = { last: null }] = await tx.select({ last: max(studyPacks.revision) }).from(studyPacks).where(eq(studyPacks.activityId, values.activityId));
  let outcome = values.outcome;
  if (outcome.ok) {
    const [previous] = await tx
      .select({ pack: studyPacks.pack })
      .from(studyPacks)
      .where(and(eq(studyPacks.activityId, values.activityId), isNotNull(studyPacks.pack)))
      .orderBy(desc(studyPacks.revision))
      .limit(1);
    const pack = carryOverTeamItems(previous?.pack ?? null, outcome.pack);
    if (pack !== outcome.pack) {
      const bytes = Buffer.byteLength(JSON.stringify(pack));
      outcome =
        bytes > PACK_LIMITS.maxBytes
          ? { ok: false, code: 'too_large', message: FAILURE_MESSAGES.too_large, buildMs: outcome.buildMs, generator: outcome.generator, generatorVersion: outcome.generatorVersion }
          : { ...outcome, pack, bytes };
    }
  }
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

/**
 * AP-REBUILD-01: a draft copy of a published revision, so staff can change it while students keep the published one.
 * The caller holds the activity's lock and has superseded any working revision.
 */
export async function draftFromLive(tx: Executor, live: StudyPackRow, userId: string): Promise<StudyPackRow> {
  const [{ last } = { last: null }] = await tx.select({ last: max(studyPacks.revision) }).from(studyPacks).where(eq(studyPacks.activityId, live.activityId));
  const [row] = await tx
    .insert(studyPacks)
    .values({
      activityId: live.activityId,
      documentId: live.documentId,
      revision: (last ?? 0) + 1,
      status: 'draft',
      generator: live.generator,
      generatorVersion: live.generatorVersion,
      pack: live.pack,
      restoredPages: live.restoredPages,
      buildMs: live.buildMs,
      packBytes: live.packBytes,
      createdByUserId: userId,
    })
    .returning();
  if (!row) throw new Error('Study pack draft was not stored');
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
