import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, pgTable, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { sessions } from './auth.js';
import { calendarEvents } from './communications.js';
import { courses } from './courses.js';
import { users } from './users.js';

/**
 * AP-MEET-02: the one Google account AcademiaPath creates meetings with (the IT training account), connected by an
 * administrator. A single row (id 1). The refresh token and the cached access token are sealed with AES-256-GCM under a
 * key derived from MEET_TOKEN_KEY (integrations/google-meet/token-box.ts) and are never returned, logged or audited.
 * `reconnect_needed`: Google refused the refresh token (revoked, expired or invalid grant) until an administrator
 * connects again.
 */
export const googleMeetConnection = pgTable(
  'google_meet_connection',
  {
    id: smallint('id').primaryKey().default(1),
    accountEmail: text('account_email').notNull(),
    /** Google's stable account id (`sub`). */
    accountSubject: text('account_subject').notNull(),
    /** The scopes Google granted (short names for openid and email). */
    scopes: text('scopes').array().notNull(),
    refreshTokenEnc: text('refresh_token_enc').notNull(),
    accessTokenEnc: text('access_token_enc'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    status: text('status').notNull(),
    connectedByUserId: uuid('connected_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    connectedAt: timestamp('connected_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('google_meet_connection_singleton_check', sql`${t.id} = 1`),
    check('google_meet_connection_status_check', sql`${t.status} IN ('connected', 'reconnect_needed')`),
  ],
);

/**
 * AP-MEET-02: pending authorization requests (OAuth `state`), bound to the administrator's sign-in session, single
 * use and valid for 10 minutes. Only a SHA-256 hash of the state is stored; the PKCE verifier is sealed.
 */
export const googleOauthStates = pgTable(
  'google_oauth_states',
  {
    stateHash: text('state_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    codeVerifierEnc: text('code_verifier_enc').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('google_oauth_states_expires_idx').on(t.expiresAt)],
);

/**
 * AP-MEET-02: the Meet space created for a live online teaching session (one per session, removed with it). Its meeting
 * URI was set as the session's classroom link; `recordingsCheckedAt` throttles the recording import (at most once
 * every 10 minutes per session).
 */
export const calendarEventMeetSpaces = pgTable(
  'calendar_event_meet_spaces',
  {
    eventId: uuid('event_id').primaryKey(),
    courseId: uuid('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    /** Google's resource name, `spaces/…`. */
    spaceName: text('space_name').notNull(),
    meetingUri: text('meeting_uri').notNull(),
    accessType: text('access_type').notNull(),
    autoRecording: boolean('auto_recording').notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    recordingsCheckedAt: timestamp('recordings_checked_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: 'calendar_event_meet_spaces_event_fk', columns: [t.eventId, t.courseId], foreignColumns: [calendarEvents.id, calendarEvents.courseId] }).onDelete('cascade'),
    index('calendar_event_meet_spaces_course_idx').on(t.courseId),
    check('calendar_event_meet_spaces_name_check', sql`${t.spaceName} ~ '^spaces/[A-Za-z0-9_-]{1,128}$'`),
    check('calendar_event_meet_spaces_uri_check', sql`${t.meetingUri} LIKE 'https://meet.google.com/%' AND char_length(${t.meetingUri}) <= 2000`),
    check('calendar_event_meet_spaces_access_check', sql`${t.accessType} IN ('OPEN', 'TRUSTED', 'RESTRICTED')`),
  ],
);
