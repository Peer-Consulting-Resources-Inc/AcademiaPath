import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { primaryId, timestamps } from './columns.js';
import { users } from './users.js';

/**
 * Password credential, kept out of `users` so user queries can never return a hash.
 * Only Argon2id PHC strings are accepted, so plaintext can never be stored.
 */
export const userCredentials = pgTable(
  'user_credentials',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    passwordHash: text('password_hash').notNull(),
    ...timestamps(),
  },
  (t) => [check('user_credentials_password_hash_argon2id_check', sql`${t.passwordHash} LIKE '$argon2id$%'`)],
);

/**
 * Server-side session. Only the SHA-256 hex digest of the session token is stored;
 * the token itself exists only in the client's HttpOnly cookie.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** Set on logout or replacement; revoked sessions are never valid again. */
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('sessions_token_hash_unique').on(t.tokenHash),
    index('sessions_user_id_idx').on(t.userId),
    index('sessions_expires_at_idx').on(t.expiresAt),
    check('sessions_token_hash_format_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check('sessions_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

/**
 * Single-use account activation link ("invitation"): lets a new user set their first password.
 * Only the SHA-256 hex digest of the random token is stored; the token itself is shown once to the
 * issuing administrator (local synthetic-only delivery) and never logged or audited. A link is valid
 * while unused, unrevoked and unexpired; claiming it sets `used_at` atomically, so it cannot be reused.
 * At most one open (unused and unrevoked) link exists per user.
 */
export const accountInvitations = pgTable(
  'account_invitations',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    /** The administrator who issued the link (accounts with audit history cannot be deleted anyway). */
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'restrict' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('account_invitations_token_hash_unique').on(t.tokenHash),
    index('account_invitations_user_id_idx').on(t.userId),
    uniqueIndex('account_invitations_one_open_per_user')
      .on(t.userId)
      .where(sql`${t.usedAt} IS NULL AND ${t.revokedAt} IS NULL`),
    check('account_invitations_token_hash_format_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check('account_invitations_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
    check('account_invitations_used_or_revoked_check', sql`${t.usedAt} IS NULL OR ${t.revokedAt} IS NULL`),
  ],
);

/**
 * AP-P1-CLOSE: attempt counters of the sign-in and account-activation rate limits, shared by every API instance (each
 * instance used to count in its own memory). One row per limited route and client key, in fixed windows: `hits`
 * attempts since the window opened, which ends at `expires_at`. `key` is the SHA-256 hex digest of the route and the
 * client key, so no email address or IP address is stored. Expired rows are reset in place by the next attempt, or
 * deleted by later attempts on other keys (no scheduled job).
 */
export const authRateLimits = pgTable(
  'auth_rate_limits',
  {
    key: text('key').primaryKey(),
    hits: integer('hits').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('auth_rate_limits_expires_at_idx').on(t.expiresAt),
    check('auth_rate_limits_key_format_check', sql`${t.key} ~ '^[0-9a-f]{64}$'`),
    check('auth_rate_limits_hits_check', sql`${t.hits} >= 1`),
  ],
);
