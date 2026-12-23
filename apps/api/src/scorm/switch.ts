/**
 * AP-SCORM-02 the institution's SCORM switch (Administration › Integrations, administrators only, off by default).
 * While it is off, SCORM activities are left out of every list, count, grade calculation and export, and their
 * addresses answer "not found"; packages, attempts and grades stay stored and come back when it is turned on again.
 */
import { eq, sql, type SQL } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { scormSettings } from '../db/schema/index.js';

export async function scormEnabled(executor: Pick<Database, 'select'>): Promise<boolean> {
  const [row] = await executor.select({ enabled: scormSettings.enabled }).from(scormSettings).where(eq(scormSettings.id, 1));
  return row?.enabled ?? false;
}

/** Condition for queries on activities: SCORM activities only while SCORM is on. `type` names the column (default: the "activities" table). */
export const offeredActivity = (type: SQL = sql`"activities"."type"`): SQL =>
  sql`(${type} <> 'scorm' OR EXISTS (SELECT 1 FROM "scorm_settings" ss WHERE ss."id" = 1 AND ss."enabled"))`;
