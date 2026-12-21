/**
 * The notification center (AP-026): each person reads and marks only their own notifications, and only those
 * the shared visibility rule allows now (not withdrawn, available, course access still current).
 *
 * AP-NOTIF-01: each person's notification preferences (`/me/notification-preferences`, their own only), and deadline
 * reminders created when a student loads the list (see messaging/reminders.ts).
 */
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyPluginAsync } from 'fastify';
import { getAuth } from '../auth/hooks.js';
import type { Database } from '../db/client.js';
import { courses, notificationPreferences, notifications, type NotificationChannel } from '../db/schema/index.js';
import { ApiProblem } from '../http/errors.js';
import { decodeCursor, encodeCursor } from '../http/pagination.js';
import { emailDefault, emailStatus, NEVER_EMAILED, type SendersConfigured, sendersConfigured } from '../messaging/email/outbox.js';
import { notificationLink, visibleTo, type NotificationType } from '../messaging/notify.js';
import { ensureDeadlineReminders } from '../messaging/reminders.js';
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  noQuerySchema,
  notificationListQuerySchema,
  notificationPageSchema,
  notificationParamsSchema,
  notificationPreferencesSchema,
  notificationPreferencesUpdateSchema,
  readAllResultSchema,
} from './messaging-schemas.js';

type Preference = { type: NotificationType; channel: NotificationChannel; enabled: boolean };

/** AP-MAIL-01: the types that can be emailed (deadline reminders are in-app only). */
const offersChannel = (type: NotificationType, channel: NotificationChannel) => channel === 'in_app' || !NEVER_EMAILED.has(type);
/** A type without a stored choice: on in the app; by email, on for the types emailed by default. */
const defaultFor = (type: NotificationType, channel: NotificationChannel) => channel === 'in_app' || emailDefault(type);

/**
 * Every type on every channel for one person (email: every type but deadline reminders), and whether email is on
 * platform-wide (AP-MAIL-01; the email choices are kept either way and apply once it is).
 */
async function preferencesOf(db: Database, userId: string, configured: SendersConfigured) {
  const rows = await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId));
  const stored = new Map(rows.map((row) => [`${row.type}/${row.channel}`, row.enabled]));
  return {
    channels: [...NOTIFICATION_CHANNELS],
    emailAvailable: (await emailStatus(db, configured)) === 'on',
    preferences: NOTIFICATION_CHANNELS.flatMap((channel) =>
      NOTIFICATION_TYPES.filter((type) => offersChannel(type, channel)).map((type) => ({ type, channel, enabled: stored.get(`${type}/${channel}`) ?? defaultFor(type, channel) })),
    ),
  };
}

/**
 * AP-NOTIF-01: the student's due-soon reminders, before their notifications are read. A failure here is logged and
 * never keeps anyone from reading their notifications.
 */
export async function prepareDeadlineReminders(db: Database, userId: string, now: Date, log: FastifyBaseLogger): Promise<void> {
  try {
    await ensureDeadlineReminders(db, userId, now);
  } catch (error) {
    log.error({ err: error }, 'Deadline reminders could not be prepared');
  }
}

export const notificationRoutes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const authenticated = { preValidation: [app.requireAuth] };
  const authenticatedWrite = { preValidation: [app.requireAuth, app.requireCsrf] };

  app.get<{ Querystring: { limit: number; cursor?: string; unread: boolean } }>(
    '/me/notifications',
    { ...authenticated, schema: { querystring: notificationListQuerySchema, response: { 200: notificationPageSchema } } },
    async (request) => {
      const { user } = getAuth(request);
      const { limit, unread } = request.query;
      const cursor = decodeCursor(request.query.cursor, 'string');
      await prepareDeadlineReminders(db, user.id, app.now(), request.log);
      const rows = await db
        .select({ notification: notifications, eventKey: sql<string>`${notifications.eventAt}::text`, course: { id: courses.id, title: courses.title, code: courses.code } })
        .from(notifications)
        .leftJoin(courses, eq(courses.id, notifications.courseId))
        .where(
          and(
            visibleTo(user.id, app.now()),
            unread ? isNull(notifications.readAt) : undefined,
            cursor ? sql`(${notifications.eventAt}, ${notifications.id}) < (${cursor.key}::timestamptz, ${cursor.id}::uuid)` : undefined,
          ),
        )
        .orderBy(desc(notifications.eventAt), desc(notifications.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map(({ notification: n, course }) => ({
          id: n.id,
          type: n.type,
          course: course?.id ? course : null,
          data: n.data,
          link: notificationLink(n),
          eventAt: n.eventAt,
          read: n.readAt !== null,
        })),
        nextCursor: rows.length > limit && last ? encodeCursor(last.eventKey, last.notification.id) : null,
      };
    },
  );

  app.put<{ Params: { notificationId: string } }>(
    '/me/notifications/:notificationId/read',
    { ...authenticatedWrite, schema: { params: notificationParamsSchema } },
    async (request, reply) => {
      const { user } = getAuth(request);
      const updated = await db
        .update(notifications)
        .set({ readAt: sql`coalesce(${notifications.readAt}, ${app.now().toISOString()}::timestamptz)` })
        .where(and(eq(notifications.id, request.params.notificationId), visibleTo(user.id, app.now())))
        .returning({ id: notifications.id });
      // Someone else's notification, or one no longer visible, is simply "not found".
      if (!updated.length) throw new ApiProblem(404, 'NOT_FOUND', 'Notification not found.');
      return reply.code(204).send();
    },
  );

  app.post('/me/notifications/read-all', { ...authenticatedWrite, schema: { response: { 200: readAllResultSchema } } }, async (request) => {
    const { user } = getAuth(request);
    const updated = await db
      .update(notifications)
      .set({ readAt: app.now() })
      .where(and(visibleTo(user.id, app.now()), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    return { updated: updated.length };
  });

  // ---- Preferences (AP-NOTIF-01): the caller's own, only; there is no route to anyone else's ----

  app.get(
    '/me/notification-preferences',
    { ...authenticated, schema: { querystring: noQuerySchema, response: { 200: notificationPreferencesSchema } } },
    async (request) => preferencesOf(db, getAuth(request).user.id, sendersConfigured(app.config)),
  );

  app.put<{ Body: { preferences: Preference[] } }>(
    '/me/notification-preferences',
    { ...authenticatedWrite, schema: { body: notificationPreferencesUpdateSchema, response: { 200: notificationPreferencesSchema } } },
    async (request) => {
      const { user } = getAuth(request);
      const { preferences } = request.body;
      if (new Set(preferences.map((p) => `${p.type}/${p.channel}`)).size !== preferences.length) {
        throw new ApiProblem(400, 'VALIDATION_ERROR', 'Each notification type and channel can appear only once.');
      }
      if (preferences.some((p) => !offersChannel(p.type, p.channel))) {
        throw new ApiProblem(400, 'VALIDATION_ERROR', 'Deadline reminders are only shown in the app; they are never emailed.');
      }
      await db
        .insert(notificationPreferences)
        .values(preferences.map((p) => ({ userId: user.id, type: p.type, channel: p.channel, enabled: p.enabled })))
        .onConflictDoUpdate({
          target: [notificationPreferences.userId, notificationPreferences.type, notificationPreferences.channel],
          set: { enabled: sql`excluded.enabled`, updatedAt: sql`now()` },
        });
      return preferencesOf(db, user.id, sendersConfigured(app.config));
    },
  );
};
