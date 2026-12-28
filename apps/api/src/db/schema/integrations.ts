import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, pgTable, smallint, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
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

/**
 * AP-MEET-03: the live-class platform new teaching sessions use (an administrator's setting). A single row (id 1); no
 * row means Google Meet, today's behaviour (a Meet is offered when Google is connected; otherwise a pasted link).
 * AP-MEET-06: and who skips the lobby and who can present in new Teams meetings (kept when the account is disconnected).
 */
export const liveClassSettings = pgTable(
  'live_class_settings',
  {
    id: smallint('id').primaryKey().default(1),
    platform: text('platform').notNull().default('google_meet'),
    teamsLobbyBypass: text('teams_lobby_bypass').notNull().default('everyone'),
    teamsPresenters: text('teams_presenters').notNull().default('organizer'),
    /** AP-REBUILD-01: whether new meetings record by themselves, per platform (on unless an administrator turns it off). */
    teamsRecordAutomatically: boolean('teams_record_automatically').notNull().default(true),
    googleRecordAutomatically: boolean('google_record_automatically').notNull().default(true),
    /** AP-REBUILD-01: imported recordings reach students by themselves (`automatic`) or once staff publish them. */
    recordingsVisibility: text('recordings_visibility').notNull().default('automatic'),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('live_class_settings_singleton_check', sql`${t.id} = 1`),
    check('live_class_settings_platform_check', sql`${t.platform} IN ('google_meet', 'microsoft_teams', 'zoom', 'other')`),
    check('live_class_settings_teams_lobby_bypass_check', sql`${t.teamsLobbyBypass} IN ('everyone', 'organization', 'organizer')`),
    check('live_class_settings_teams_presenters_check', sql`${t.teamsPresenters} IN ('organizer', 'everyone')`),
    check('live_class_settings_recordings_visibility_check', sql`${t.recordingsVisibility} IN ('automatic', 'after_publish')`),
  ],
);

/**
 * AP-MEET-03: the one Microsoft 365 account AcademiaPath creates Teams meetings with, connected by an administrator
 * through the OAuth 2.0 authorization-code flow with PKCE on the Microsoft identity platform (the tenant from the
 * configuration). A single row (id 1). Tokens are sealed like Google's (token-box.ts, key from MEET_TOKEN_KEY) and are
 * never returned, logged or audited. `reconnect_needed`: Microsoft refused the refresh token.
 */
export const microsoftTeamsConnection = pgTable(
  'microsoft_teams_connection',
  {
    id: smallint('id').primaryKey().default(1),
    accountEmail: text('account_email').notNull(),
    /** The account's object id (`oid`) and its tenant (`tid`). */
    accountObjectId: text('account_object_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    /** The delegated permissions granted (short names, e.g. OnlineMeetings.ReadWrite). */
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
    check('microsoft_teams_connection_singleton_check', sql`${t.id} = 1`),
    check('microsoft_teams_connection_status_check', sql`${t.status} IN ('connected', 'reconnect_needed')`),
  ],
);

/** AP-MEET-03: pending Microsoft authorization requests (as google_oauth_states: hashed state, sealed PKCE verifier). */
export const microsoftOauthStates = pgTable(
  'microsoft_oauth_states',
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
  (t) => [index('microsoft_oauth_states_expires_idx').on(t.expiresAt)],
);

/**
 * AP-MEET-03: the Teams online meeting created for a live online teaching session (one per session, removed with it).
 * Its join link is the session's classroom link; its subject and times follow the session; it is deleted at Microsoft
 * when the session is cancelled. `recordingsCheckedAt` throttles the recording import like Meet's.
 */
export const calendarEventTeamsMeetings = pgTable(
  'calendar_event_teams_meetings',
  {
    eventId: uuid('event_id').primaryKey(),
    courseId: uuid('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    /** Graph's onlineMeeting id (opaque). */
    meetingId: text('meeting_id').notNull(),
    joinUrl: text('join_url').notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** Set when Microsoft deleted the meeting (the session was cancelled). */
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    recordingsCheckedAt: timestamp('recordings_checked_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: 'calendar_event_teams_meetings_event_fk', columns: [t.eventId, t.courseId], foreignColumns: [calendarEvents.id, calendarEvents.courseId] }).onDelete('cascade'),
    index('calendar_event_teams_meetings_course_idx').on(t.courseId),
    check('calendar_event_teams_meetings_id_check', sql`${t.meetingId} ~ '^[!-~]+$' AND char_length(${t.meetingId}) <= 1024`),
    check('calendar_event_teams_meetings_url_check', sql`${t.joinUrl} LIKE 'https://%' AND char_length(${t.joinUrl}) <= 2000`),
  ],
);

/**
 * AP-MEET-03: the live-class platform a teaching session was created with (kept when an administrator switches
 * platforms, so the class keeps working with it). No row: an older session, which follows the current setting.
 */
export const calendarEventPlatforms = pgTable(
  'calendar_event_platforms',
  {
    eventId: uuid('event_id').primaryKey(),
    courseId: uuid('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: 'calendar_event_platforms_event_fk', columns: [t.eventId, t.courseId], foreignColumns: [calendarEvents.id, calendarEvents.courseId] }).onDelete('cascade'),
    index('calendar_event_platforms_course_idx').on(t.courseId),
    check('calendar_event_platforms_platform_check', sql`${t.platform} IN ('google_meet', 'microsoft_teams', 'zoom', 'other')`),
  ],
);

/**
 * AP-MEET-04: a person's own Google or Microsoft account for live classes (at most one per platform), connected by that
 * person with the meeting permissions only (never email). Tokens are sealed like the institution account's (token-box.ts,
 * key from MEET_TOKEN_KEY) and are never returned, logged or audited. `accountSubject` is the provider's stable account
 * id (Google `sub`, Microsoft `oid`); `tenantId` is set for Microsoft only.
 */
export const personalMeetingAccounts = pgTable(
  'personal_meeting_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    accountEmail: text('account_email').notNull(),
    accountSubject: text('account_subject').notNull(),
    tenantId: text('tenant_id'),
    scopes: text('scopes').array().notNull(),
    refreshTokenEnc: text('refresh_token_enc').notNull(),
    accessTokenEnc: text('access_token_enc'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    status: text('status').notNull(),
    connectedAt: timestamp('connected_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('personal_meeting_accounts_user_platform_unique').on(t.userId, t.platform),
    index('personal_meeting_accounts_subject_idx').on(t.platform, t.accountSubject),
    check('personal_meeting_accounts_platform_check', sql`${t.platform} IN ('google_meet', 'microsoft_teams')`),
    check('personal_meeting_accounts_status_check', sql`${t.status} IN ('connected', 'reconnect_needed')`),
    check('personal_meeting_accounts_tenant_check', sql`(${t.platform} = 'microsoft_teams') = (${t.tenantId} IS NOT NULL)`),
  ],
);

/**
 * AP-MEET-04: the account that hosts a class's meeting. `shared`: the institution account; `personal`: the account of the
 * person who created the meeting. A `personal` row without an account means it was disconnected or revoked: the class
 * keeps its join link and becomes link-only. No row: a meeting created before this feature, on the institution account.
 * `accountSubject` stays, so classes of the same account at the same time can be warned about.
 */
export const calendarEventMeetingHosts = pgTable(
  'calendar_event_meeting_hosts',
  {
    eventId: uuid('event_id').primaryKey(),
    courseId: uuid('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    host: text('host').notNull(),
    personalAccountId: uuid('personal_account_id'),
    accountSubject: text('account_subject').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: 'calendar_event_meeting_hosts_event_fk', columns: [t.eventId, t.courseId], foreignColumns: [calendarEvents.id, calendarEvents.courseId] }).onDelete('cascade'),
    foreignKey({ name: 'calendar_event_meeting_hosts_account_fk', columns: [t.personalAccountId], foreignColumns: [personalMeetingAccounts.id] }).onDelete('set null'),
    index('calendar_event_meeting_hosts_course_idx').on(t.courseId),
    index('calendar_event_meeting_hosts_account_idx').on(t.personalAccountId),
    index('calendar_event_meeting_hosts_subject_idx').on(t.platform, t.accountSubject),
    check('calendar_event_meeting_hosts_platform_check', sql`${t.platform} IN ('google_meet', 'microsoft_teams')`),
    check('calendar_event_meeting_hosts_host_check', sql`${t.host} IN ('shared', 'personal') AND (${t.host} = 'personal' OR ${t.personalAccountId} IS NULL)`),
  ],
);
