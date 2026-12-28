/**
 * AP-REBUILD-01: content review is off by default. Suites that test the second-person flow (submit, approve, return) turn
 * it on as an administrator would; test/content/ covers what happens while it is off.
 */
import type { Database } from '../../src/db/client.js';
import { contentReviewSettings } from '../../src/db/schema/index.js';

export async function setContentReview(db: Database, required: boolean): Promise<void> {
  await db.insert(contentReviewSettings).values({ id: 1, required }).onConflictDoUpdate({ target: contentReviewSettings.id, set: { required } });
}
