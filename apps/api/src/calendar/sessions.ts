/**
 * Hybrid teaching sessions (AP-045): optional details on course calendar events. A session has a number and a
 * delivery mode; it may link an external HTTPS virtual classroom (live or presentation sessions; AcademiaPath does
 * not host meetings), one course activity, and any number of the course's units (sections). Units and sessions
 * are independent. What a viewer sees follows the existing course rules: hidden units and activities students
 * cannot open are left out, and students only get the classroom link of a published session.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import { canInCourse, type CourseAccess } from '../auth/authorization.js';
import type { Database } from '../db/client.js';
import { activities, calendarEventMeetSpaces, calendarEventPlatforms, calendarEvents, calendarEventTeamsMeetings, calendarEventUnits, sections, teachingSessionModeEnum } from '../db/schema/index.js';
import { ApiProblem } from '../http/errors.js';
import { hostsOf, teamsHostEmails } from '../integrations/live-class/accounts.js';
import { lockedSectionIds } from '../progress/model.js';
import { offeredActivity } from '../scorm/switch.js';
import { recordingsOf, recordingsVisible, type RecordingView } from './recordings.js';

export type SessionMode = (typeof teachingSessionModeEnum.enumValues)[number];
export type SessionInput = { number: number; deliveryMode: SessionMode; joinUrl?: string | null; unitIds?: string[]; activityId?: string | null };
export type SessionView = {
  number: number;
  deliveryMode: SessionMode;
  joinUrl: string | null;
  units: Array<{ id: string; title: string }>;
  activity: { id: string; title: string; type: string } | null;
  /** AP-MEET-01: the session's recordings this viewer may see (none while it is hidden or cancelled, for students). */
  recordings: RecordingView[];
  /** AP-MEET-02: AcademiaPath created a Google Meet for this session. */
  googleMeet: boolean;
  /** AP-MEET-03: AcademiaPath created a Microsoft Teams meeting for this session. */
  teamsMeeting: boolean;
  /** AP-MEET-03: the live-class platform the session was created with (null for older sessions). */
  platform: 'google_meet' | 'microsoft_teams' | 'zoom' | 'other' | null;
  /** AP-MEET-04: the account that hosted its meeting was disconnected: nothing is updated or imported (staff only). */
  linkOnly: boolean;
  /** AP-REBUILD-01: the Teams account that organizes the meeting, who has to sign in to start it as host (staff only). */
  hostEmail: string | null;
};
/** What one viewer may see in one course (derived from their course permissions). */
export type SessionViewer = { hiddenUnits: boolean; unapprovedActivities: boolean; lockedSections: Set<string>; anyJoinUrl: boolean; anyRecordings: boolean };
/** Course staff and administrators who manage the calendar see everything. */
export const FULL_VIEWER: SessionViewer = { hiddenUnits: true, unapprovedActivities: true, lockedSections: new Set(), anyJoinUrl: true, anyRecordings: true };

/** What the caller may see of sessions in this course (prerequisite locks are only read when an activity is linked). */
export async function sessionViewerOf(reader: Reader, access: CourseAccess, needLocks: boolean): Promise<SessionViewer> {
  const unapprovedActivities = canInCourse(access, 'content.viewUnapproved');
  const seesAllEvents = canInCourse(access, 'calendar.viewAll');
  return {
    hiddenUnits: canInCourse(access, 'sections.viewHidden'),
    unapprovedActivities,
    lockedSections: unapprovedActivities || !needLocks ? new Set() : await lockedSectionIds(reader, access.course.id, access.userId),
    anyJoinUrl: seesAllEvents,
    anyRecordings: seesAllEvents,
  };
}

type EventRecord = typeof calendarEvents.$inferSelect;
type Reader = Pick<Database, 'select'>;
type Writer = Pick<Database, 'select' | 'insert' | 'delete'>;
export type SessionColumns = Pick<EventRecord, 'sessionNumber' | 'sessionMode' | 'joinUrl' | 'sessionActivityId'>;
export const NO_SESSION: SessionColumns = { sessionNumber: null, sessionMode: null, joinUrl: null, sessionActivityId: null };

const LIVE_MODES: readonly SessionMode[] = ['live_online', 'presentation'];
const joinUrlInvalid = (detail: string) => new ApiProblem(422, 'SESSION_JOIN_URL_INVALID', detail);

/**
 * An external link (`noun`, e.g. "classroom link"): an absolute https:// URL with a host name, without embedded
 * credentials or spaces, at most 2,000 characters. Returned normalized (lower-case scheme and host). Empty: null.
 */
export function checkHttpsLink(value: string, noun: string, invalid: (detail: string) => ApiProblem): string | null {
  const text = value.trim();
  if (!text) return null;
  if (text.length > 2000 || /\s/.test(text)) throw invalid(`The ${noun} must be a single https:// address of at most 2,000 characters.`);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw invalid(`The ${noun} must be a full https:// address.`);
  }
  if (url.protocol !== 'https:' || !url.hostname) throw invalid(`The ${noun} must use https://.`);
  if (url.username || url.password) throw invalid(`The ${noun} must not contain a user name or password.`);
  if (url.href.length > 2000) throw invalid(`The ${noun} must be at most 2,000 characters.`);
  return url.href;
}

/** An external classroom link (see checkHttpsLink). Empty means no link. */
export function checkJoinUrl(value: string): string | null {
  return checkHttpsLink(value, 'classroom link', joinUrlInvalid);
}

/**
 * Validates session details for an event of `courseId`: the link fits the delivery mode, every unit is a section of
 * this course and the activity belongs to it. Unknown and foreign ids get the same answer (nothing about other
 * courses is revealed). Units may be hidden and activities unapproved: staff plan ahead, students see them later.
 */
export async function resolveSession(reader: Reader, courseId: string, input: SessionInput): Promise<{ columns: SessionColumns; unitIds: string[] }> {
  const joinUrl = input.joinUrl ? checkJoinUrl(input.joinUrl) : null;
  if (joinUrl && !LIVE_MODES.includes(input.deliveryMode)) throw joinUrlInvalid('Asynchronous sessions have no live classroom link; link a course activity instead.');
  const unitIds = [...new Set(input.unitIds ?? [])];
  if (unitIds.length) {
    const found = await reader.select({ id: sections.id }).from(sections).where(and(eq(sections.courseId, courseId), inArray(sections.id, unitIds)));
    if (found.length !== unitIds.length) throw new ApiProblem(422, 'SESSION_UNIT_INVALID', 'Every unit must be a unit of this course.');
  }
  const activityId = input.activityId ?? null;
  if (activityId) {
    const [found] = await reader
      .select({ id: activities.id })
      .from(activities)
      .innerJoin(sections, eq(sections.id, activities.sectionId))
      .where(and(eq(activities.id, activityId), eq(sections.courseId, courseId), offeredActivity()));
    if (!found) throw new ApiProblem(422, 'SESSION_ACTIVITY_INVALID', 'The activity must belong to this course.');
  }
  return { columns: { sessionNumber: input.number, sessionMode: input.deliveryMode, joinUrl, sessionActivityId: activityId }, unitIds };
}

/** Replaces the units of one course event. */
export async function saveUnits(writer: Writer, eventId: string, courseId: string, unitIds: string[]) {
  await writer.delete(calendarEventUnits).where(eq(calendarEventUnits.eventId, eventId));
  if (unitIds.length) await writer.insert(calendarEventUnits).values(unitIds.map((sectionId) => ({ eventId, courseId, sectionId })));
}

/** The unit ids linked to one event (for audit records). */
export async function unitIdsOf(reader: Reader, eventId: string): Promise<string[]> {
  const rows = await reader.select({ id: calendarEventUnits.sectionId }).from(calendarEventUnits).where(eq(calendarEventUnits.eventId, eventId));
  return rows.map((row) => row.id).sort();
}

/** Session details of the given events as `viewerFor(courseId)` may see them; events without a session map to null. */
export async function sessionViews(reader: Reader, rows: readonly EventRecord[], viewerFor: (courseId: string) => SessionViewer): Promise<Map<string, SessionView | null>> {
  const result = new Map<string, SessionView | null>(rows.map((row) => [row.id, null]));
  const sessions = rows.filter((row) => row.sessionMode && row.sessionNumber && row.courseId);
  if (!sessions.length) return result;
  const units = await reader
    .select({ eventId: calendarEventUnits.eventId, id: sections.id, title: sections.title, visible: sections.isVisible })
    .from(calendarEventUnits)
    .innerJoin(sections, eq(sections.id, calendarEventUnits.sectionId))
    .where(inArray(calendarEventUnits.eventId, sessions.map((row) => row.id)))
    .orderBy(asc(sections.position), asc(sections.id));
  const activityIds = [...new Set(sessions.map((row) => row.sessionActivityId).filter((id): id is string => Boolean(id)))];
  const linked = activityIds.length
    ? await reader
        .select({
          id: activities.id,
          title: activities.title,
          approvedTitle: activities.approvedTitle,
          type: activities.type,
          visible: activities.isVisible,
          sectionId: sections.id,
          sectionVisible: sections.isVisible,
          courseId: sections.courseId,
        })
        .from(activities)
        .innerJoin(sections, eq(sections.id, activities.sectionId))
        .where(and(inArray(activities.id, activityIds), offeredActivity()))
    : [];
  const activityById = new Map(linked.map((row) => [row.id, row]));
  const recordings = await recordingsOf(reader, sessions.map((row) => row.id));
  const meetSpaces = new Set(
    (await reader.select({ eventId: calendarEventMeetSpaces.eventId }).from(calendarEventMeetSpaces).where(inArray(calendarEventMeetSpaces.eventId, sessions.map((row) => row.id)))).map((row) => row.eventId),
  );
  const teamsMeetings = new Set(
    (await reader.select({ eventId: calendarEventTeamsMeetings.eventId }).from(calendarEventTeamsMeetings).where(inArray(calendarEventTeamsMeetings.eventId, sessions.map((row) => row.id)))).map(
      (row) => row.eventId,
    ),
  );
  const platforms = new Map(
    (await reader.select({ eventId: calendarEventPlatforms.eventId, platform: calendarEventPlatforms.platform }).from(calendarEventPlatforms).where(inArray(calendarEventPlatforms.eventId, sessions.map((row) => row.id)))).map(
      (row) => [row.eventId, row.platform as NonNullable<SessionView['platform']>],
    ),
  );
  const hosts = await hostsOf(reader, sessions.map((row) => row.id));
  const staffView = sessions.filter((row) => teamsMeetings.has(row.id) && viewerFor(row.courseId!).anyJoinUrl);
  const hostEmails = await teamsHostEmails(reader, staffView.map((row) => row.id));
  for (const row of sessions) {
    const viewer = viewerFor(row.courseId!);
    const activity = row.sessionActivityId ? activityById.get(row.sessionActivityId) : undefined;
    // An activity moved to another course is never shown; students see only approved, visible, unlocked ones.
    const shownActivity =
      activity && activity.courseId === row.courseId
        ? viewer.unapprovedActivities
          ? { id: activity.id, title: activity.approvedTitle ?? activity.title, type: activity.type }
          : activity.approvedTitle && activity.visible && activity.sectionVisible && !viewer.lockedSections.has(activity.sectionId)
            ? { id: activity.id, title: activity.approvedTitle, type: activity.type }
            : null
        : null;
    result.set(row.id, {
      number: row.sessionNumber!,
      deliveryMode: row.sessionMode!,
      joinUrl: viewer.anyJoinUrl || row.status === 'published' ? row.joinUrl : null,
      units: units.filter((unit) => unit.eventId === row.id && (viewer.hiddenUnits || unit.visible)).map((unit) => ({ id: unit.id, title: unit.title })),
      activity: shownActivity,
      recordings: recordingsVisible(viewer.anyRecordings, row.status) ? (recordings.get(row.id) ?? []).filter((recording) => viewer.anyRecordings || recording.visibleToStudents) : [],
      googleMeet: meetSpaces.has(row.id),
      teamsMeeting: teamsMeetings.has(row.id),
      platform: platforms.get(row.id) ?? null,
      linkOnly: viewer.anyJoinUrl && hosts.get(row.id)?.kind === 'link_only',
      hostEmail: viewer.anyJoinUrl ? (hostEmails.get(row.id) ?? null) : null,
    });
  }
  return result;
}
