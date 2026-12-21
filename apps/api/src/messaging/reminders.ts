/**
 * AP-NOTIF-01 deadline reminders, computed on read. There is no scheduler: when a student loads their notifications
 * (the list or the unread count), this creates an in-app reminder for each assignment that
 *   - belongs to a published course where the student holds an active student enrollment,
 *   - is approved, visible, in a visible section that no prerequisite still locks for them,
 *   - is due (approved due date) within the next 24 hours and has no submission from them,
 * unless they turned deadline reminders off. One reminder per student and assignment (dedupe key
 * `deadline:<activity id>`, inserted with ON CONFLICT DO NOTHING): repeated or concurrent reads never duplicate it
 * and never mark a read one unread again. The title is the approved title, never the working copy.
 *
 * Limits: a reminder appears only when the student opens the app (nothing is sent to them otherwise), so a student who
 * does not open it during the last 24 hours gets none. Reminders stay in-app only, even with AP-MAIL-01 email on: they
 * are created by the student's own visit, not at a set time, and there is no scheduler to email them before the
 * deadline (messaging/email/outbox.ts never queues them).
 */
import { sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { notifications } from '../db/schema/index.js';
import { lockedSectionIds } from '../progress/model.js';
import { mutedUserIds } from './notify.js';

export const DEADLINE_REMINDER_WINDOW_MS = 24 * 3_600_000;
export const deadlineReminderKey = (activityId: string) => `deadline:${activityId}`;

type Candidate = { activity_id: string; section_id: string; approved_title: string; course_id: string; course_code: string; due_at: string };

/** Creates the caller's missing deadline reminders; returns how many were created. */
export async function ensureDeadlineReminders(db: Database, userId: string, now: Date): Promise<number> {
  if ((await mutedUserIds(db, [userId], 'deadline_reminder')).size) return 0;
  const from = now.toISOString();
  const until = new Date(now.getTime() + DEADLINE_REMINDER_WINDOW_MS).toISOString();
  // The approved due date; a value that is not an ISO date (never written by the API) is simply not due.
  const due = sql`CASE WHEN a.approved_config ->> 'dueAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' THEN (a.approved_config ->> 'dueAt')::timestamptz END`;
  const result = await db.execute(sql`
    SELECT a.id AS activity_id, a.section_id, a.approved_title, c.id AS course_id, c.code AS course_code, a.approved_config ->> 'dueAt' AS due_at
    FROM enrollments e
    JOIN courses c ON c.id = e.course_id AND c.status = 'published'
    JOIN sections s ON s.course_id = c.id AND s.is_visible
    JOIN activities a ON a.section_id = s.id
    WHERE e.user_id = ${userId} AND e.status = 'active' AND e.role = 'student'
      AND a.type = 'assignment' AND a.is_visible AND a.approved_at IS NOT NULL AND a.approved_title IS NOT NULL
      AND ${due} > ${from}::timestamptz AND ${due} <= ${until}::timestamptz
      AND NOT EXISTS (SELECT 1 FROM assignment_submissions sub WHERE sub.activity_id = a.id AND sub.user_id = ${userId})
      AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = ${userId} AND n.dedupe_key = 'deadline:' || a.id::text)
  `);
  const candidates = result.rows as Candidate[];
  if (!candidates.length) return 0;
  const locked = new Map<string, Set<string>>();
  for (const courseId of new Set(candidates.map((c) => c.course_id))) locked.set(courseId, await lockedSectionIds(db, courseId, userId));
  const values = candidates
    .filter((c) => !locked.get(c.course_id)?.has(c.section_id))
    .map((c) => ({
      userId,
      type: 'deadline_reminder' as const,
      courseId: c.course_id,
      entityId: c.activity_id,
      dedupeKey: deadlineReminderKey(c.activity_id),
      data: { activityTitle: c.approved_title, courseCode: c.course_code, dueAt: new Date(c.due_at).toISOString() },
      eventAt: now,
      availableAt: now,
    }));
  if (!values.length) return 0;
  const inserted = await db
    .insert(notifications)
    .values(values)
    .onConflictDoNothing({ target: [notifications.userId, notifications.dedupeKey] })
    .returning({ id: notifications.id });
  return inserted.length;
}
