/**
 * AP-MAIL-01: course members hear about a live class (a teaching session of a course) when it is scheduled (created
 * published, or published after being hidden), changed (its title, time or delivery mode changed while published) or
 * cancelled (while published). Sessions nobody could see (hidden) and institution-wide events notify nobody; the person
 * who made the change is not notified. One in-app notification per session, refreshed by each change; each change
 * emails again.
 */
import type { Database } from '../db/client.js';
import type { calendarEvents } from '../db/schema/index.js';
import { courseMemberIds, notifyUsers } from '../messaging/notify.js';

type Executor = Pick<Database, 'insert' | 'update' | 'select'>;
type EventRecord = typeof calendarEvents.$inferSelect;
export type LiveClassChange = 'scheduled' | 'changed' | 'cancelled';

/** What a change means for the session's members, if anything. `previous` is null for a new session. */
export function liveClassChange(previous: EventRecord | null, row: EventRecord): LiveClassChange | null {
  if (row.scope !== 'course' || !row.courseId || !(row.sessionMode ?? previous?.sessionMode)) return null;
  if (!previous) return row.status === 'published' ? 'scheduled' : null;
  if (previous.status !== 'published') return row.status === 'published' ? 'scheduled' : null;
  if (row.status === 'cancelled') return 'cancelled';
  if (row.status !== 'published') return null;
  const moved =
    previous.startsAt.getTime() !== row.startsAt.getTime() ||
    previous.endsAt.getTime() !== row.endsAt.getTime() ||
    previous.allDay !== row.allDay ||
    previous.title !== row.title ||
    previous.sessionMode !== row.sessionMode;
  return moved ? 'changed' : null;
}

export async function notifyLiveClass(tx: Executor, course: { id: string; code: string }, previous: EventRecord | null, row: EventRecord, actorId: string, at: Date): Promise<void> {
  const change = liveClassChange(previous, row);
  if (!change) return;
  await notifyUsers(tx, await courseMemberIds(tx, course.id, { except: actorId }), {
    type: 'live_class',
    courseId: course.id,
    entityId: row.id,
    dedupeKey: `live_class:${row.id}`,
    emailKey: `live_class:${row.id}:${change}:${at.getTime()}`,
    data: { courseCode: course.code, title: row.title, change, startsAt: row.startsAt.toISOString() },
    at,
  });
}
