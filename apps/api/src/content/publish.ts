/**
 * AP-REBUILD-01: publishing without a second person, while content review is off (content/review-setting.ts). Whoever may
 * edit a course's content makes the working copy what students see, with the same checks as an approval.
 *
 * A module's main study document is two things kept side by side: the document (an activity) and the study content built
 * from it (a study pack). Students see the module only when both are live and belong together, so they are always
 * published together here: publishing one never leaves the other waiting unnoticed.
 */
import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { recordAudit } from '../audit.js';
import type { CourseAccess } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { studyPacks } from '../db/schema/index.js';
import { readDocumentConfig } from '../documents/model.js';
import { approveActivity, type ActivityRecord, type ContentTransaction } from '../routes/activities.js';
import { packRevisions, type StudyPackRow } from '../study-packs/store.js';

/** Makes the working revision (locked by the caller, with a pack) the live one; the one students saw is superseded. */
export async function publishPack(tx: ContentTransaction, request: FastifyRequest, working: StudyPackRow, live: StudyPackRow | null, now: Date): Promise<StudyPackRow> {
  const userId = getAuth(request).user.id;
  if (live) await tx.update(studyPacks).set({ status: 'superseded', updatedAt: now }).where(eq(studyPacks.id, live.id));
  const [row] = await tx
    .update(studyPacks)
    .set({ status: 'approved', reviewedByUserId: userId, reviewedAt: now, reviewComment: null, updatedAt: now })
    .where(eq(studyPacks.id, working.id))
    .returning();
  if (!row) throw new Error('The study pack was not published');
  await recordAudit(tx, request, {
    action: 'study_pack.published',
    entityType: 'activity',
    entityId: working.activityId,
    before: { revision: working.revision, status: working.status, liveRevision: live?.revision ?? null },
    after: { revision: row.revision, status: row.status },
  });
  return row;
}

/** The document a student would open now, or null while nothing is published. */
const publishedDocumentId = (activity: Pick<ActivityRecord, 'approvedConfig'>) => readDocumentConfig(activity.approvedConfig)?.documentId ?? null;

/**
 * Publishes an activity (locked by the caller) and, for a module's main study document, its study content. What is
 * already published stays as it is, so asking twice changes nothing.
 */
export async function publishActivity(tx: ContentTransaction, request: FastifyRequest, access: CourseAccess, current: ActivityRecord, now: Date): Promise<ActivityRecord> {
  const published = current.reviewStatus === 'approved' ? current : await approveActivity(tx, request, access, current, { action: 'activity.published', comment: null, now });
  if (current.type === 'file' && current.studyMain) {
    const { working, live } = await packRevisions(tx, current.id, true);
    if (working?.pack) await publishPack(tx, request, working, live, now);
  }
  return published;
}

/** Publishes a main document's study content and the document itself when students cannot open that file yet. */
export async function publishStudyContent(tx: ContentTransaction, request: FastifyRequest, access: CourseAccess, current: ActivityRecord, revisions: { working: StudyPackRow; live: StudyPackRow | null }, now: Date): Promise<void> {
  await publishPack(tx, request, revisions.working, revisions.live, now);
  if (publishedDocumentId(current) !== revisions.working.documentId) await approveActivity(tx, request, access, current, { action: 'activity.published', comment: null, now });
}
