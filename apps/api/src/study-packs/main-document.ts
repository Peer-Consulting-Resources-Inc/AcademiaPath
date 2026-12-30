/**
 * AP-STUDY-07A the main study document of a section: the one `file` activity per section whose study pack students see
 * (activities.study_main). Other documents are plain materials. Helpers shared by the upload, the switch, the build
 * endpoints and Administration › Study packs.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { recordAudit } from '../audit.js';
import type { Database } from '../db/client.js';
import { activities, studyPacks } from '../db/schema/index.js';
import type { BuildOutcome } from './build.js';
import { rulesV1Generator } from './generator.js';
import { buildAudit, insertRevision, packRevisions, type StudyPackRow } from './store.js';

type Executor = Pick<Database, 'select' | 'insert' | 'update' | 'execute'>;

/** The current generator version: packs made by an older one are outdated. */
export const CURRENT_GENERATOR_VERSION = rulesV1Generator.version;

/** `a` is an older dotted version than `b` (1.2.0 < 1.10.0). Unparsable parts count as 0. */
export function olderVersion(a: string, b: string): boolean {
  const left = a.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}

type Revision = Pick<StudyPackRow, 'status' | 'generatorVersion'>;
export type OverviewStatus = 'none' | 'draft' | 'submitted' | 'approved' | 'failed';

/** The pack status shown for a main document: the working revision's status, else approved, else none. */
export function overviewStatus(working: Revision | null, live: Revision | null): OverviewStatus {
  if (working) return working.status as 'draft' | 'submitted' | 'failed';
  return live ? 'approved' : 'none';
}

/** The pack staff and students would use: a working draft or review, else the approved one (a failed build has none). */
function currentPack<T extends Revision>(working: T | null, live: T | null): T | null {
  return working && working.status !== 'failed' ? working : live;
}

/** The pack (working draft or review, else the approved one) was made by an older generator version. */
export function isOutdated(working: Revision | null, live: Revision | null, current = CURRENT_GENERATOR_VERSION): boolean {
  const pack = currentPack(working, live);
  return pack !== null && olderVersion(pack.generatorVersion, current);
}

export type BatchMode = 'missing' | 'outdated';

/**
 * Whether a batch builds this main document: `missing` when it has no revision at all that is working or approved;
 * `outdated` when its pack is outdated, it is not waiting for review, and no build on the current version (a draft or
 * a failure) exists yet. Failed builds are never retried by a batch (Retry does that), so a batch always ends.
 */
export function batchCandidate(mode: BatchMode, working: Revision | null, live: Revision | null, current = CURRENT_GENERATOR_VERSION): boolean {
  if (mode === 'missing') return working === null && live === null;
  if (!isOutdated(working, live, current)) return false;
  if (working?.status === 'submitted') return false;
  return !(working?.status === 'failed' && !olderVersion(working.generatorVersion, current));
}

/**
 * Gives every section of the course (or of every course) that has documents but no main document one: the document
 * with an approved study pack, else one with any pack, else the most recently uploaded document with extracted text
 * (else the most recent one). The same rule as migration 0051's backfill. Sections that have one are not touched.
 */
export async function assignMainDocuments(executor: Pick<Database, 'execute'>, courseId: string | null) {
  await executor.execute(sql`
    UPDATE ${activities} SET study_main = true
    FROM (
      SELECT DISTINCT ON (candidate.section_id) candidate.id
      FROM activities candidate
      INNER JOIN sections section ON section.id = candidate.section_id
      INNER JOIN course_documents document ON document.activity_id = candidate.id
      WHERE candidate.type = 'file'
        AND (${courseId}::uuid IS NULL OR section.course_id = ${courseId}::uuid)
        AND NOT EXISTS (SELECT 1 FROM activities main WHERE main.section_id = candidate.section_id AND main.study_main)
      ORDER BY
        candidate.section_id,
        EXISTS (SELECT 1 FROM study_packs pack WHERE pack.activity_id = candidate.id AND pack.status = 'approved') DESC,
        EXISTS (SELECT 1 FROM study_packs pack WHERE pack.activity_id = candidate.id AND pack.pack IS NOT NULL) DESC,
        (document.character_count > 0) DESC,
        document.created_at DESC,
        candidate.id
    ) chosen
    WHERE ${activities.id} = chosen.id`);
}

/**
 * Stores a build made outside the transaction as the activity's next revision, if the activity is (still) a main
 * document and `stillWanted` agrees with its current revisions (read under lock). The working draft or failure it
 * replaces is superseded; an approved revision stays live unless `publish` puts the new one in its place. Audited as
 * `study_pack.built` (first revision) or `study_pack.regenerated`. Returns null when it was not stored.
 */
export async function storeMainBuild(
  tx: Executor,
  request: FastifyRequest,
  values: {
    activityId: string;
    documentId: string;
    outcome: BuildOutcome;
    restoredPages: number[];
    userId: string;
    stillWanted: (working: StudyPackRow | null, live: StudyPackRow | null) => boolean;
    audit?: Record<string, unknown>;
    /** AP-REBUILD-01B: also replaces a revision left "in review" (while content review is off). */
    replaceSubmitted?: boolean;
    /** AP-REBUILD-01: called with a successful build while content review is off (it publishes it). */
    publish?: (row: StudyPackRow, live: StudyPackRow | null) => Promise<StudyPackRow>;
  },
): Promise<StudyPackRow | null> {
  const [activity] = await tx.select({ studyMain: activities.studyMain }).from(activities).where(eq(activities.id, values.activityId)).for('update');
  if (!activity?.studyMain) return null;
  const { working, live } = await packRevisions(tx, values.activityId, true);
  if (!values.stillWanted(working, live)) return null;
  if (working?.status === 'submitted' && !values.replaceSubmitted) return null;
  const [prior] = await tx.select({ id: studyPacks.id }).from(studyPacks).where(eq(studyPacks.activityId, values.activityId)).limit(1);
  if (working) await tx.update(studyPacks).set({ status: 'superseded', updatedAt: new Date() }).where(and(eq(studyPacks.id, working.id)));
  const row = await insertRevision(tx, { activityId: values.activityId, documentId: values.documentId, outcome: values.outcome, restoredPages: values.restoredPages, userId: values.userId });
  await recordAudit(tx, request, {
    action: prior ? 'study_pack.regenerated' : 'study_pack.built',
    entityType: 'activity',
    entityId: values.activityId,
    before: working ? { revision: working.revision, status: working.status } : null,
    after: { ...buildAudit(row), ...values.audit },
  });
  return row.status === 'draft' && values.publish ? values.publish(row, live) : row;
}
