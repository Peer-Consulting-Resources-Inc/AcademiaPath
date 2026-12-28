/**
 * AP-REBUILD-01 the institution's "Content review before students see it" setting (administrators only, off by default).
 *
 * Off: staff who may edit a course's content publish it themselves (content/publish.ts), and nothing waits for a second
 * person. On: content is submitted and approved by another person before students see it. Changing the setting changes
 * no content: what students see stays, and items still "in review" when it is turned off can be published or edited.
 */
import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { activities, contentReviewSettings } from '../db/schema/index.js';
import { ApiProblem } from '../http/errors.js';

type Reader = Pick<Database, 'select'>;

export async function contentReviewRequired(reader: Reader): Promise<boolean> {
  const [row] = await reader.select({ required: contentReviewSettings.required }).from(contentReviewSettings).where(eq(contentReviewSettings.id, 1));
  return row?.required ?? false;
}

export const reviewRequired = () =>
  new ApiProblem(409, 'CONTENT_REVIEW_REQUIRED', 'Content review is on: submit the content for review, and another person approves it.');

/** Content waiting for a reviewer cannot change (while review is off nobody is reviewing it, so it can). */
export async function assertNotUnderReview(reader: Reader, activity: Pick<typeof activities.$inferSelect, 'reviewStatus'>, detail = 'Content that is waiting for review cannot be edited.'): Promise<void> {
  if (activity.reviewStatus === 'submitted' && (await contentReviewRequired(reader))) throw new ApiProblem(409, 'ACTIVITY_UNDER_REVIEW', detail);
}
