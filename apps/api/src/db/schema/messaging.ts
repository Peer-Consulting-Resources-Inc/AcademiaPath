import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, jsonb, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { primaryId, timestamps } from './columns.js';
import { courses } from './courses.js';
import { conversationKindEnum, notificationChannelEnum, notificationTypeEnum } from './enums.js';
import { users } from './users.js';

/**
 * Messaging (AP-026). Every conversation belongs to one course.
 * - A direct conversation joins one student and one teaching-staff member (instructor or non-editing
 *   instructor) of that course. `participant_low_id`/`participant_high_id` are the two user ids in order, so
 *   each pair has at most one conversation per course.
 * - The course conversation (at most one per course) is open to the course's current students and teaching
 *   staff.
 * Who may read and write is derived from current active enrollments on every request; no participant list is
 * stored or accepted from clients. Messages are plain text and never deleted (instructors can hide one).
 */
export const conversations = pgTable(
  'conversations',
  {
    id: primaryId(),
    kind: conversationKindEnum('kind').notNull(),
    courseId: uuid('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'restrict' }),
    participantLowId: uuid('participant_low_id').references(() => users.id, { onDelete: 'restrict' }),
    participantHighId: uuid('participant_high_id').references(() => users.id, { onDelete: 'restrict' }),
    /** Course conversations only: while locked, nobody can post (instructors and administrators lock). */
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedByUserId: uuid('locked_by_user_id').references(() => users.id, { onDelete: 'restrict' }),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('conversations_course_unique').on(t.courseId).where(sql`${t.kind} = 'course'`),
    uniqueIndex('conversations_direct_pair_unique').on(t.courseId, t.participantLowId, t.participantHighId).where(sql`${t.kind} = 'direct'`),
    index('conversations_participant_low_idx').on(t.participantLowId),
    index('conversations_participant_high_idx').on(t.participantHighId),
    check('conversations_kind_check', sql`(${t.kind} = 'direct') = (${t.participantLowId} IS NOT NULL AND ${t.participantHighId} IS NOT NULL)`),
    check('conversations_pair_order_check', sql`${t.participantLowId} IS NULL OR ${t.participantLowId} < ${t.participantHighId}`),
    check('conversations_lock_check', sql`(${t.kind} = 'course' OR ${t.lockedAt} IS NULL) AND (${t.lockedAt} IS NULL) = (${t.lockedByUserId} IS NULL)`),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: primaryId(),
    /** Strictly increasing insertion order: stable ordering, pagination cursors and read positions. */
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity().notNull(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'restrict' }),
    senderUserId: uuid('sender_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    body: text('body').notNull(),
    /** Chosen by the client per message: a retried send returns the first message instead of a duplicate. */
    clientMessageId: uuid('client_message_id'),
    /** Hidden by an instructor (course conversations): kept, but its text is no longer returned. */
    hiddenAt: timestamp('hidden_at', { withTimezone: true }),
    hiddenByUserId: uuid('hidden_by_user_id').references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('messages_seq_unique').on(t.seq),
    index('messages_conversation_seq_idx').on(t.conversationId, t.seq),
    index('messages_sender_created_idx').on(t.senderUserId, t.createdAt),
    uniqueIndex('messages_client_message_unique').on(t.conversationId, t.senderUserId, t.clientMessageId),
    check('messages_body_check', sql`char_length(${t.body}) BETWEEN 1 AND 4000 AND ${t.body} ~ '\\S'`),
    check('messages_hidden_check', sql`(${t.hiddenAt} IS NULL) = (${t.hiddenByUserId} IS NULL)`),
  ],
);

/** How far each person has read a conversation (the highest message seq seen). Only ever moves forward. */
export const conversationReads = pgTable(
  'conversation_reads',
  {
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    lastReadSeq: bigint('last_read_seq', { mode: 'number' }).notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: 'conversation_reads_pkey', columns: [t.conversationId, t.userId] }), index('conversation_reads_user_idx').on(t.userId)],
);

/**
 * In-app notifications (AP-026), one per recipient and event key (`dedupe_key`): a repeated event refreshes
 * the notification (unread again, new time) instead of adding another. `data` holds only what the recipient
 * may see (a title, a course code, a sender's name), never a message body, grade value or answer. Access is
 * re-checked when notifications are read: course notifications are shown only while the recipient still has
 * access to the course.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: notificationTypeEnum('type').notNull(),
    courseId: uuid('course_id').references(() => courses.id, { onDelete: 'restrict' }),
    /** The conversation, announcement, activity or certificate the notification is about. */
    entityId: uuid('entity_id').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    data: jsonb('data')
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** When the event last happened (ordering). */
    eventAt: timestamp('event_at', { withTimezone: true }).notNull().defaultNow(),
    /** Not shown before this instant (a scheduled announcement). */
    availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp('read_at', { withTimezone: true }),
    /** The event no longer applies (an archived or unscheduled announcement): hidden, but kept. */
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('notifications_user_dedupe_unique').on(t.userId, t.dedupeKey),
    index('notifications_user_event_idx').on(t.userId, t.eventAt),
    index('notifications_dedupe_idx').on(t.dedupeKey),
    // AP-P1-CLOSE: a course's notifications (and the course foreign key) without scanning everyone's notifications.
    index('notifications_course_id_idx').on(t.courseId),
    check('notifications_dedupe_check', sql`char_length(${t.dedupeKey}) BETWEEN 1 AND 200`),
  ],
);

/**
 * AP-NOTIF-01: a person's choice for one notification type on one channel. Sparse: no row means the default, on, so
 * new people and new types need no rows. One row per person, type and channel; a future channel is a new enum value,
 * not a new table. Removed with the person.
 */
export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: notificationTypeEnum('type').notNull(),
    channel: notificationChannelEnum('channel').notNull(),
    enabled: boolean('enabled').notNull(),
    ...timestamps(),
  },
  (t) => [uniqueIndex('notification_preferences_user_type_channel_unique').on(t.userId, t.type, t.channel)],
);

/**
 * AP-MAIL-01: whether notification emails are sent (an administrator's switch, off by default). A single row (id 1);
 * no row means off. Email also needs the Google connection with the gmail.send permission.
 */
export const emailSettings = pgTable(
  'email_settings',
  {
    id: smallint('id').primaryKey().default(1),
    enabled: boolean('enabled').notNull().default(false),
    /**
     * AP-MAIL-02: the account email is sent from, `google` or `microsoft` (chosen by an administrator, or kept when email
     * is turned on). Null: whichever account can send (Google first).
     */
    sender: text('sender'),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('email_settings_singleton_check', sql`${t.id} = 1`), check('email_settings_sender_check', sql`${t.sender} IS NULL OR ${t.sender} IN ('google', 'microsoft')`)],
);

/**
 * AP-MAIL-01: notification emails waiting to be sent, one row per recipient and email key, written in the same
 * transaction as the in-app notification. Only display values every recipient may see are kept (never a body, grade or
 * feedback). `queued` rows are sent after the request commits (or by an administrator's "Send waiting emails"); a row
 * that fails three times is `failed`. `last_error` holds only a sanitized kind, HTTP status and Google error code.
 * `locked_until` is the lease of the request sending it, so two requests never send the same row.
 */
export const emailOutbox = pgTable(
  'email_outbox',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    dedupeKey: text('dedupe_key').notNull(),
    type: notificationTypeEnum('type').notNull(),
    courseId: uuid('course_id').references(() => courses.id, { onDelete: 'cascade' }),
    entityId: uuid('entity_id').notNull(),
    data: jsonb('data')
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Application path the email links to (the in-app notification's destination). */
    link: text('link').notNull(),
    status: text('status').notNull().default('queued'),
    attempts: smallint('attempts').notNull().default(0),
    lastError: text('last_error'),
    /** Not sent before this instant (a scheduled announcement). */
    notBefore: timestamp('not_before', { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('email_outbox_user_dedupe_unique').on(t.userId, t.dedupeKey),
    index('email_outbox_dedupe_idx').on(t.dedupeKey),
    index('email_outbox_queued_idx').on(t.notBefore).where(sql`${t.status} = 'queued'`),
    index('email_outbox_course_id_idx').on(t.courseId),
    check('email_outbox_status_check', sql`${t.status} IN ('queued', 'sent', 'failed')`),
    check('email_outbox_attempts_check', sql`${t.attempts} BETWEEN 0 AND 3`),
    check('email_outbox_dedupe_check', sql`char_length(${t.dedupeKey}) BETWEEN 1 AND 200`),
  ],
);
