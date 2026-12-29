/**
 * AP-MEET-01 class recordings on course teaching sessions (links to videos hosted elsewhere; nothing is uploaded and
 * no external service is called). Managing them takes the permission that manages the course's sessions
 * (`calendar.manage`: instructors and administrators). Viewing follows the session: staff who see every event
 * (`calendar.viewAll`) always; students and the design team only while the session is published. Callers without
 * course access, or who cannot see the session, get 404; those who see it but cannot manage it get 403.
 *
 * Adding a recording to a published session of a published course notifies the course's students with an active
 * enrollment (`recording_available`, once per recording, respecting notification preferences), in the same
 * transaction. Removing it withdraws that notification.
 *
 * AP-MEET-08: recordings imported from a Microsoft Teams meeting play inside AcademiaPath: after the same visibility
 * check, `…/recordings/:recordingId/playback` gives the player Microsoft's short-lived pre-authenticated link (no video
 * passes through AcademiaPath) or, to staff, why there is none; staff can then paste a share link (editing its link).
 */
import { and, asc, count, eq, gt, isNotNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { recordAudit } from '../audit.js';
import { canInCourse, getCourseAccess, type CourseAccess } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { checkRecordingUrl, MAX_RECORDINGS_PER_SESSION, notifyRecordingStudents, recordingDedupeKey, recordingsOf, recordingsVisible, recordingView } from '../calendar/recordings.js';
import { sessionViewerOf, sessionViews } from '../calendar/sessions.js';
import type { Database } from '../db/client.js';
import { calendarEventMeetSpaces, calendarEvents, calendarEventTeamsMeetings, sessionRecordings } from '../db/schema/index.js';
import { ApiProblem } from '../http/errors.js';
import { requireMeetConfig } from '../integrations/google-meet/connection.js';
import { checkNow } from '../integrations/google-meet/recordings-import.js';
import { importRecordingsOnVisit } from '../integrations/live-class/registry.js';
import { microsoftTeamsProvider } from '../integrations/microsoft-teams/provider.js';
import { opensThroughTeams, resolveTeamsRecording, TEAMS_RECORDING_URL, teamsPlayerPath } from '../integrations/microsoft-teams/recordings.js';
import { withdrawNotifications } from '../messaging/notify.js';
import { courseRecordingsSchema, eventParamsSchema, recordingCheckSchema, recordingInputSchema, recordingListSchema, recordingOrderSchema, recordingParamsSchema, recordingPlaybackSchema, recordingSchema, recordingVisibilitySchema } from './communication-schemas.js';
import { courseParamsSchema } from './grading-schemas.js';

type EventRecord = typeof calendarEvents.$inferSelect;
type RecordingRecord = typeof sessionRecordings.$inferSelect;
type Reader = Pick<Database, 'select'>;
type RecordingBody = { title: string; url: string };

/** AP-MEET-08: links a person may ask for; each asks Microsoft. Far above what watching needs (one now, one when it expires). */
const PLAYBACK_LIMIT = { max: 120, timeWindow: 10 * 60_000 };

const sessionNotFound = () => new ApiProblem(404, 'NOT_FOUND', 'Teaching session not found.');
const recordingNotFound = () => new ApiProblem(404, 'NOT_FOUND', 'Recording not found.');
const forbidden = () => new ApiProblem(403, 'FORBIDDEN', 'Only instructors of this course and administrators can manage its class recordings.');
/** What the audit log keeps of a recording: never the link itself (it may carry an access key), only its host. */
const auditView = (row: RecordingRecord) => ({ eventId: row.eventId, title: row.title, host: new URL(row.url).hostname, position: row.position });

export const recordingRoutes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const authenticated = { preValidation: [app.requireAuth] };
  const authenticatedWrite = { preValidation: [app.requireAuth, app.requireCsrf] };

  /**
   * The event and what the caller may do with its recordings. 404 when the caller has no access to the event's
   * course or may not see its recordings (hidden or cancelled sessions for students and the design team).
   */
  async function sessionAccess(executor: Reader, request: FastifyRequest, eventId: string, lock: boolean) {
    const query = executor.select().from(calendarEvents).where(eq(calendarEvents.id, eventId));
    const [row] = lock ? await query.for('update') : await query;
    if (!row?.courseId) throw sessionNotFound();
    const access = await getCourseAccess(db, getAuth(request).user, row.courseId);
    if (!access) throw sessionNotFound();
    const manage = canInCourse(access, 'calendar.manage');
    const staff = manage || canInCourse(access, 'calendar.viewAll');
    if (!recordingsVisible(staff, row.status)) throw sessionNotFound();
    return { row, access, manage, staff };
  }

  /** A write: the locked event, which the caller manages and which is a teaching session. */
  async function managed(executor: Reader, request: FastifyRequest, eventId: string) {
    const found = await sessionAccess(executor, request, eventId, true);
    if (!found.manage) throw forbidden();
    if (!found.row.sessionMode) throw new ApiProblem(422, 'RECORDING_SESSION_REQUIRED', 'Recordings can only be added to teaching sessions.');
    return found;
  }

  const listOf = async (executor: Reader, eventId: string) => (await recordingsOf(executor, [eventId])).get(eventId) ?? [];

  async function loadRecording(executor: Reader, eventId: string, recordingId: string) {
    const [row] = await executor
      .select()
      .from(sessionRecordings)
      .where(and(eq(sessionRecordings.id, recordingId), eq(sessionRecordings.eventId, eventId)));
    if (!row) throw recordingNotFound();
    return row;
  }

  /** Students with an active enrollment are told about a recording of a session they can see (published course). */
  const notifyStudents = (tx: Parameters<Parameters<Database['transaction']>[0]>[0], access: CourseAccess, event: EventRecord, recording: RecordingRecord, at: Date) =>
    notifyRecordingStudents(tx, access.course, event, [recording], at);

  // ---- Reading ----

  app.get<{ Params: { eventId: string } }>(
    '/calendar/events/:eventId/recordings',
    { ...authenticated, schema: { params: eventParamsSchema, response: { 200: recordingListSchema } } },
    async (request) => {
      const { row, staff } = await sessionAccess(db, request, request.params.eventId, false);
      if (!row.sessionMode) throw sessionNotFound();
      await importRecordingsOnVisit(app, [row]);
      return { items: (await listOf(db, row.id)).filter((item) => staff || item.visibleToStudents) };
    },
  );

  /** The course's Class recordings page: every session the caller may see that has recordings, in session order. */
  app.get<{ Params: { id: string } }>(
    '/courses/:id/recordings',
    { ...authenticated, schema: { params: courseParamsSchema, response: { 200: courseRecordingsSchema } } },
    async (request) => {
      const access = await getCourseAccess(db, getAuth(request).user, request.params.id);
      if (!access) throw new ApiProblem(404, 'NOT_FOUND', 'Course not found.');
      const seesAllEvents = canInCourse(access, 'calendar.viewAll');
      // AP-MEET-02/03: sessions of this course with a meeting that the caller may see are checked first (throttled).
      const meetingSessions = await db
        .select()
        .from(calendarEvents)
        .where(
          and(
            eq(calendarEvents.courseId, access.course.id),
            sql`(EXISTS (SELECT 1 FROM ${calendarEventMeetSpaces} ms WHERE ms.event_id = ${calendarEvents.id})
              OR EXISTS (SELECT 1 FROM ${calendarEventTeamsMeetings} tm WHERE tm.event_id = ${calendarEvents.id}))`,
          ),
        );
      await importRecordingsOnVisit(app, meetingSessions.filter((row) => recordingsVisible(seesAllEvents, row.status)));
      const rows = (
        await db
          .select()
          .from(calendarEvents)
          .where(
            and(
              eq(calendarEvents.courseId, access.course.id),
              isNotNull(calendarEvents.sessionMode),
              sql`EXISTS (SELECT 1 FROM ${sessionRecordings} sr WHERE sr.event_id = ${calendarEvents.id})`,
            ),
          )
          .orderBy(asc(calendarEvents.sessionNumber), asc(calendarEvents.startsAt), asc(calendarEvents.id))
      ).filter((row) => recordingsVisible(seesAllEvents, row.status));
      const viewer = await sessionViewerOf(db, access, false);
      const sessions = await sessionViews(db, rows, () => viewer);
      return {
        items: rows.flatMap((row) => {
          const session = sessions.get(row.id);
          if (!session?.recordings.length) return [];
          return [
            {
              eventId: row.id,
              number: session.number,
              deliveryMode: session.deliveryMode,
              title: row.title,
              status: row.status,
              allDay: row.allDay,
              startsAt: row.startsAt,
              endsAt: row.endsAt,
              startDate: row.startDate,
              endDate: row.endDate,
              timeZone: row.timeZone,
              units: session.units,
              recordings: session.recordings,
            },
          ];
        }),
      };
    },
  );

  // ---- Writes (instructors of the course, administrators) ----

  app.post<{ Params: { eventId: string }; Body: RecordingBody }>(
    '/calendar/events/:eventId/recordings',
    { ...authenticatedWrite, schema: { params: eventParamsSchema, body: recordingInputSchema, response: { 201: recordingSchema } } },
    async (request, reply) => {
      const created = await db.transaction(async (tx) => {
        const { row: event, access } = await managed(tx, request, request.params.eventId);
        const url = checkRecordingUrl(request.body.url);
        if (event.status === 'cancelled') throw new ApiProblem(409, 'EVENT_CANCELLED', 'This session is cancelled; no recording can be added.');
        const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(sessionRecordings).where(eq(sessionRecordings.eventId, event.id));
        if (n >= MAX_RECORDINGS_PER_SESSION) throw new ApiProblem(409, 'RECORDING_LIMIT', `A session can have at most ${MAX_RECORDINGS_PER_SESSION} recordings.`);
        const at = app.now();
        const [row] = await tx
          .insert(sessionRecordings)
          .values({ eventId: event.id, courseId: event.courseId!, title: request.body.title.trim(), url, position: n, createdByUserId: getAuth(request).user.id, createdAt: at, updatedAt: at })
          .returning();
        if (!row) throw new Error('Recording was not recorded');
        await recordAudit(tx, request, { action: 'recording.added', entityType: 'session_recording', entityId: row.id, before: null, after: auditView(row) });
        await notifyStudents(tx, access, event, row, at);
        return row;
      });
      return reply.code(201).send(recordingView(created));
    },
  );

  app.put<{ Params: { eventId: string; recordingId: string }; Body: RecordingBody }>(
    '/calendar/events/:eventId/recordings/:recordingId',
    { ...authenticatedWrite, schema: { params: recordingParamsSchema, body: recordingInputSchema, response: { 200: recordingSchema } } },
    async (request) => {
      const updated = await db.transaction(async (tx) => {
        const { row: event } = await managed(tx, request, request.params.eventId);
        const current = await loadRecording(tx, event.id, request.params.recordingId);
        // AP-MEET-03: a Teams recording keeps playing inside AcademiaPath while its link is left as shown.
        const url = opensThroughTeams(current) && request.body.url === teamsPlayerPath(current) ? TEAMS_RECORDING_URL : checkRecordingUrl(request.body.url);
        const [row] = await tx
          .update(sessionRecordings)
          .set({ title: request.body.title.trim(), url, updatedAt: app.now() })
          .where(eq(sessionRecordings.id, current.id))
          .returning();
        if (!row) throw recordingNotFound();
        await recordAudit(tx, request, { action: 'recording.updated', entityType: 'session_recording', entityId: row.id, before: auditView(current), after: auditView(row) });
        return row;
      });
      return recordingView(updated);
    },
  );

  /**
   * AP-REBUILD-01: shows a recording to the class's students (an imported one that waited for it; they are told once) or
   * hides it from them again (its notification is withdrawn). Staff always see it.
   */
  app.put<{ Params: { eventId: string; recordingId: string }; Body: { visibleToStudents: boolean } }>(
    '/calendar/events/:eventId/recordings/:recordingId/visibility',
    { ...authenticatedWrite, schema: { params: recordingParamsSchema, body: recordingVisibilitySchema, response: { 200: recordingSchema } } },
    async (request) => {
      const { visibleToStudents } = request.body;
      const updated = await db.transaction(async (tx) => {
        const { row: event, access } = await managed(tx, request, request.params.eventId);
        const current = await loadRecording(tx, event.id, request.params.recordingId);
        if (current.visibleToStudents === visibleToStudents) return current;
        const at = app.now();
        const [row] = await tx.update(sessionRecordings).set({ visibleToStudents, updatedAt: at }).where(eq(sessionRecordings.id, current.id)).returning();
        if (!row) throw recordingNotFound();
        await recordAudit(tx, request, {
          action: visibleToStudents ? 'recording.published' : 'recording.hidden',
          entityType: 'session_recording',
          entityId: row.id,
          before: { visibleToStudents: current.visibleToStudents },
          after: { ...auditView(row), visibleToStudents },
        });
        if (visibleToStudents) await notifyStudents(tx, access, event, row, at);
        else await withdrawNotifications(tx, recordingDedupeKey(row.id), at);
        return row;
      });
      return recordingView(updated);
    },
  );

  app.delete<{ Params: { eventId: string; recordingId: string } }>(
    '/calendar/events/:eventId/recordings/:recordingId',
    { ...authenticatedWrite, schema: { params: recordingParamsSchema } },
    async (request, reply) => {
      await db.transaction(async (tx) => {
        const { row: event } = await managed(tx, request, request.params.eventId);
        const current = await loadRecording(tx, event.id, request.params.recordingId);
        await tx.delete(sessionRecordings).where(eq(sessionRecordings.id, current.id));
        // Close the gap so positions stay 0..n-1.
        await tx
          .update(sessionRecordings)
          .set({ position: sql`${sessionRecordings.position} - 1` })
          .where(and(eq(sessionRecordings.eventId, event.id), gt(sessionRecordings.position, current.position)));
        await withdrawNotifications(tx, recordingDedupeKey(current.id), app.now());
        await recordAudit(tx, request, { action: 'recording.removed', entityType: 'session_recording', entityId: current.id, before: auditView(current), after: null });
      });
      return reply.code(204).send();
    },
  );

  /**
   * AP-MEET-02 "Check for recordings now": staff who manage the course calendar check a session's Google Meet at once
   * (no 10-minute wait; the same 14-day window). Google errors are reported here (502), unlike on page loads.
   */
  app.post<{ Params: { eventId: string } }>(
    '/calendar/events/:eventId/recordings/check',
    { ...authenticatedWrite, schema: { params: eventParamsSchema, response: { 200: recordingCheckSchema } } },
    async (request) => {
      const { row, manage } = await sessionAccess(db, request, request.params.eventId, false);
      if (!manage) throw forbidden();
      // AP-MEET-03: a class with a Teams meeting is checked through Microsoft Graph; every other one as before (Meet).
      if (row.sessionMode && (await microsoftTeamsProvider.meetingsOf(db, [row.id])).has(row.id)) return microsoftTeamsProvider.checkRecordingsNow(app, row);
      requireMeetConfig(app);
      if (!row.sessionMode) throw new ApiProblem(409, 'MEET_NO_SPACE', 'This session has no Google Meet created by AcademiaPath.');
      return checkNow(app, row);
    },
  );

  /** A recording the caller may play or open: hidden ones exist only for staff. */
  async function visibleRecording(request: FastifyRequest<{ Params: { eventId: string; recordingId: string } }>) {
    const { row: event, staff } = await sessionAccess(db, request, request.params.eventId, false);
    const recording = await loadRecording(db, event.id, request.params.recordingId);
    if (!staff && !recording.visibleToStudents) throw recordingNotFound();
    return { event, recording, staff };
  }

  /**
   * AP-MEET-08: what the player page plays: Microsoft's short-lived pre-authenticated link for a Teams recording, asked
   * for again when it expires. `url` is null when it cannot be played; only staff are told why (`failure`). The link is
   * not cached, logged or stored. No video passes through AcademiaPath.
   */
  app.get<{ Params: { eventId: string; recordingId: string } }>(
    '/calendar/events/:eventId/recordings/:recordingId/playback',
    {
      ...authenticated,
      schema: { params: recordingParamsSchema, response: { 200: recordingPlaybackSchema } },
      config: { rateLimit: { ...PLAYBACK_LIMIT, hook: 'preHandler', keyGenerator: (request: FastifyRequest) => `recording-playback:${getAuth(request).user.id}` } },
    },
    async (request, reply) => {
      const { event, recording, staff } = await visibleRecording(request);
      if (!opensThroughTeams(recording)) throw new ApiProblem(409, 'RECORDING_NOT_PLAYABLE', 'This recording opens where it is hosted.');
      reply.header('cache-control', 'no-store');
      const playback = await resolveTeamsRecording(app, event, recording);
      return { url: playback.url, failure: staff ? playback.failure : null };
    },
  );

  /** AP-MEET-03: opens a recording (a browser navigation): a Teams recording in its player page, any other at its own link. */
  app.get<{ Params: { eventId: string; recordingId: string } }>(
    '/calendar/events/:eventId/recordings/:recordingId/open',
    { ...authenticated, schema: { params: recordingParamsSchema } },
    async (request, reply) => {
      const { recording } = await visibleRecording(request);
      reply.header('cache-control', 'no-store');
      reply.header('referrer-policy', 'no-referrer');
      return reply.redirect(opensThroughTeams(recording) ? teamsPlayerPath(recording) : recording.url, 302);
    },
  );

  /** Puts every recording of the session in the given order (each one exactly once). */
  app.put<{ Params: { eventId: string }; Body: { recordingIds: string[] } }>(
    '/calendar/events/:eventId/recordings/order',
    { ...authenticatedWrite, schema: { params: eventParamsSchema, body: recordingOrderSchema, response: { 200: recordingListSchema } } },
    async (request) =>
      db.transaction(async (tx) => {
        const { row: event } = await managed(tx, request, request.params.eventId);
        const current = await tx.select().from(sessionRecordings).where(eq(sessionRecordings.eventId, event.id));
        const wanted = request.body.recordingIds;
        const byId = new Map(current.map((row) => [row.id, row]));
        if (wanted.length !== current.length || !wanted.every((id) => byId.has(id))) {
          throw new ApiProblem(422, 'RECORDING_ORDER_INVALID', 'List every recording of this session exactly once.');
        }
        const at = app.now();
        for (const [position, id] of wanted.entries()) {
          const before = byId.get(id)!;
          if (before.position === position) continue;
          const [row] = await tx.update(sessionRecordings).set({ position, updatedAt: at }).where(eq(sessionRecordings.id, id)).returning();
          await recordAudit(tx, request, { action: 'recording.updated', entityType: 'session_recording', entityId: id, before: auditView(before), after: auditView(row!) });
        }
        return { items: await listOf(tx, event.id) };
      }),
  );
};
