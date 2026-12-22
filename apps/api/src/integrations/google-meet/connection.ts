/**
 * AP-MEET-02: the one Google account AcademiaPath creates meetings with, connected by an administrator through the
 * OAuth 2.0 authorization-code flow for web server applications with PKCE (S256), `access_type=offline` and
 * `prompt=consent` (so Google returns a refresh token). The `state` is random, stored only as a SHA-256 hash, bound to
 * the administrator's sign-in session, single use and valid for 10 minutes. The refresh token and the cached access
 * token are sealed (token-box.ts). An access token is refreshed shortly before it expires, and once more if Google
 * rejects it; a refresh refused with `invalid_grant` (revoked, expired, or a key that cannot read the stored token)
 * marks the connection `reconnect_needed` until an administrator connects again. Nothing here logs or returns a token.
 *
 * AP-MEET-04: a person who schedules classes can connect their own account the same way (same callback, state marked as
 * personal, meeting scopes only; live-class/accounts.ts). Calls name the account they use: the institution's by default.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { GoogleMeetConfig } from '../../config.js';
import { googleMeetConnection, googleOauthStates } from '../../db/schema/index.js';
import { ApiProblem } from '../../http/errors.js';
import { senderInUse, sendersConfigured, stopEmailIfSender } from '../../messaging/email/outbox.js';
import {
  accountReconnectNeeded,
  accountStillConnected,
  isPersonalState,
  linkOnly,
  newState,
  personalAccountById,
  savePersonalAccount,
  SHARED,
  updatePersonalAccount,
  type AccountRef,
  type PersonalAccount,
} from '../live-class/accounts.js';
import { exchangeCode, GoogleRequestError, PERSONAL_SCOPES, readIdToken, refreshAccessToken, REQUESTED_SCOPES, revokeToken, SCOPE_GMAIL_SEND, SCOPE_SPACE_CREATED, SCOPE_SPACE_SETTINGS } from './google.js';
import { openToken, sealToken } from './token-box.js';

export type MeetContext = Pick<FastifyInstance, 'config' | 'db' | 'now' | 'log'>;
export type ConnectionRow = typeof googleMeetConnection.$inferSelect;
/** What a call needs to know of the account it uses (the institution's, or a person's own). */
export type MeetAccount = Pick<ConnectionRow, 'accountEmail' | 'accountSubject' | 'scopes' | 'refreshTokenEnc' | 'accessTokenEnc' | 'accessTokenExpiresAt' | 'status'>;
export type MeetStatus = 'not_configured' | 'disconnected' | 'connected' | 'reconnect_needed';

export const CALLBACK_PATH = '/api/v1/integrations/google-meet/callback';
export const STATE_TTL_MS = 10 * 60_000;
/** Refresh this long before Google's stated expiry. */
const EXPIRY_MARGIN_MS = 60_000;

export const meetNotConfigured = () => new ApiProblem(409, 'MEET_NOT_CONFIGURED', 'Google Meet is not configured on this server.');
export const meetNotConnected = () =>
  new ApiProblem(409, 'MEET_NOT_CONNECTED', 'No Google account is connected for Google Meet. An administrator can connect one under Administration › Integrations.');
export const meetReconnectNeeded = () =>
  new ApiProblem(409, 'MEET_RECONNECT_NEEDED', 'The Google account used for Google Meet must be connected again by an administrator (Administration › Integrations).');
export const meetUnavailable = () =>
  new ApiProblem(502, 'MEET_UNAVAILABLE', 'Google Meet did not answer as expected. Nothing was changed; try again in a moment or add a link by hand.');

export function requireMeetConfig(ctx: MeetContext): GoogleMeetConfig {
  if (!ctx.config.googleMeet) throw meetNotConfigured();
  return ctx.config.googleMeet;
}

export async function loadConnection(ctx: Pick<MeetContext, 'db'>): Promise<ConnectionRow | null> {
  const [row] = await ctx.db.select().from(googleMeetConnection).where(eq(googleMeetConnection.id, 1));
  return row ?? null;
}

export const loadMeetAccount = (ctx: Pick<MeetContext, 'db'>, ref: AccountRef): Promise<MeetAccount | null> => (ref.kind === 'shared' ? loadConnection(ctx) : personalAccountById(ctx.db, ref.id));

export function statusOf(ctx: MeetContext, row: ConnectionRow | null): MeetStatus {
  if (!ctx.config.googleMeet) return 'not_configured';
  if (!row) return 'disconnected';
  return row.status === 'reconnect_needed' ? 'reconnect_needed' : 'connected';
}

export const redirectUris = (ctx: MeetContext) => ctx.config.allowedOrigins.map((origin) => `${origin}${CALLBACK_PATH}`);
const hashState = (state: string) => createHash('sha256').update(state, 'utf8').digest('hex');
const logFailure = (ctx: MeetContext, step: string, error: unknown) =>
  ctx.log.warn({ googleMeet: { step, ...(error instanceof GoogleRequestError ? error.details : { kind: 'internal' }) } }, `Google Meet: ${step} failed`);

/**
 * Starts a connection (the institution's, or with `personal` the person's own) for their sign-in session: a fresh state
 * and PKCE verifier, and the Google authorization URL. The redirect URI is on the web origin the person uses (it must be
 * registered exactly on the OAuth client), so the callback goes through the web proxy with the session cookie.
 */
export async function startAuthorization(ctx: MeetContext, who: { userId: string; sessionId: string; origin: string | undefined }, personal = false): Promise<string> {
  const meet = requireMeetConfig(ctx);
  const origin = who.origin && ctx.config.allowedOrigins.includes(who.origin) ? who.origin : ctx.config.allowedOrigins[0]!;
  const redirectUri = `${origin}${CALLBACK_PATH}`;
  const state = newState(randomBytes(32).toString('base64url'), personal);
  const verifier = randomBytes(48).toString('base64url');
  const now = ctx.now();
  await ctx.db.delete(googleOauthStates).where(lt(googleOauthStates.expiresAt, now));
  await ctx.db.insert(googleOauthStates).values({
    stateHash: hashState(state),
    userId: who.userId,
    sessionId: who.sessionId,
    codeVerifierEnc: sealToken(meet.tokenKey, 'code_verifier', verifier),
    redirectUri,
    createdAt: now,
    expiresAt: new Date(now.getTime() + STATE_TTL_MS),
  });
  const url = new URL(meet.endpoints.authorize);
  url.searchParams.set('client_id', meet.clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', (personal ? PERSONAL_SCOPES : REQUESTED_SCOPES).join(' '));
  url.searchParams.set('access_type', 'offline');
  // A person may be signed in to several Google accounts: let them choose which one is theirs.
  url.searchParams.set('prompt', personal ? 'consent select_account' : 'consent');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export type CallbackResult = 'connected' | 'denied' | 'invalid_state' | 'expired' | 'failed' | 'scopes_missing' | 'not_configured' | 'forbidden' | 'signed_out';

type Query = { state?: unknown; code?: unknown; error?: unknown };
type Redeemed = { result: Exclude<CallbackResult, 'connected'> } | { result: 'granted'; subject: string; email: string; scopes: string[]; refreshToken: string; accessToken: string; expiresInSeconds: number };

/**
 * Google sent the person back. The state is consumed only by the sign-in session that created it, for the kind of
 * connection it was created for; then the code is exchanged with that request's verifier and redirect URI and the
 * identity in the ID token and the granted scopes are checked. `allowed`: whether the person may connect this account.
 */
async function redeem(ctx: MeetContext, who: { userId: string; sessionId: string; allowed: boolean } | null, query: Query, personal: boolean): Promise<Redeemed> {
  const meet = ctx.config.googleMeet;
  if (!meet) return { result: 'not_configured' };
  if (!who) return { result: 'signed_out' };
  const state = typeof query.state === 'string' && query.state.length <= 512 ? query.state : '';
  if (!state || isPersonalState(state) !== personal) return { result: 'invalid_state' };
  const [pending] = await ctx.db
    .delete(googleOauthStates)
    .where(and(eq(googleOauthStates.stateHash, hashState(state)), eq(googleOauthStates.sessionId, who.sessionId), eq(googleOauthStates.userId, who.userId)))
    .returning();
  if (!pending) return { result: 'invalid_state' };
  if (pending.expiresAt.getTime() <= ctx.now().getTime()) return { result: 'expired' };
  if (!who.allowed) return { result: 'forbidden' };
  if (query.error !== undefined) return { result: query.error === 'access_denied' ? 'denied' : 'failed' };
  const code = typeof query.code === 'string' && query.code.length <= 2048 ? query.code : '';
  if (!code) return { result: 'failed' };

  let grant;
  try {
    grant = await exchangeCode(meet, { code, codeVerifier: openToken(meet.tokenKey, 'code_verifier', pending.codeVerifierEnc), redirectUri: pending.redirectUri });
  } catch (error) {
    logFailure(ctx, 'authorization code exchange', error);
    return { result: 'failed' };
  }
  const identity = readIdToken(grant.idToken, meet.clientId, ctx.now());
  if (!grant.refreshToken || !identity) {
    if (grant.refreshToken) await revokeToken(meet, grant.refreshToken);
    ctx.log.warn({ googleMeet: { step: 'authorization', refreshToken: Boolean(grant.refreshToken), identity: Boolean(identity) } }, 'Google Meet: the authorization did not return what is needed');
    return { result: 'failed' };
  }
  const scopes = grant.scopes ?? [];
  if (!scopes.includes(SCOPE_SPACE_CREATED) || !scopes.includes('email')) {
    // Without the scope that creates meetings the grant is useless: give it back.
    await giveBack(ctx, meet, identity.subject, grant.refreshToken);
    return { result: 'scopes_missing' };
  }
  return { result: 'granted', subject: identity.subject, email: identity.email, scopes, refreshToken: grant.refreshToken, accessToken: grant.accessToken, expiresInSeconds: grant.expiresInSeconds };
}

/**
 * Gives a grant back to Google, best effort. Google revokes a user's whole grant to this client when one of its tokens
 * is revoked, so this is only done when the account is not (or no longer) connected here in any way.
 */
async function giveBack(ctx: MeetContext, meet: GoogleMeetConfig, subject: string, refreshToken: string): Promise<'revoked' | 'not_confirmed' | 'still_connected'> {
  if (await accountStillConnected(ctx.db, 'google_meet', subject)) return 'still_connected';
  return (await revokeToken(meet, refreshToken)) ? 'revoked' : 'not_confirmed';
}

/** The same for a stored (sealed) grant that was just deleted here; true when Google confirmed the revocation. */
async function giveBackStored(ctx: MeetContext, removed: Pick<MeetAccount, 'accountSubject' | 'refreshTokenEnc'>): Promise<boolean> {
  const meet = ctx.config.googleMeet;
  if (!meet) return false;
  let refreshToken: string;
  try {
    refreshToken = openToken(meet.tokenKey, 'refresh_token', removed.refreshTokenEnc);
  } catch {
    // A token the current key cannot read cannot be revoked either.
    ctx.log.warn({ googleMeet: { step: 'revoke' } }, 'Google Meet: the stored token could not be read to revoke it; it was deleted here anyway');
    return false;
  }
  const outcome = await giveBack(ctx, meet, removed.accountSubject, refreshToken);
  if (outcome === 'not_confirmed') ctx.log.warn({ googleMeet: { step: 'revoke' } }, 'Google Meet: Google did not confirm the revocation; the token was deleted here anyway');
  if (outcome === 'still_connected') ctx.log.info({ googleMeet: { step: 'revoke' } }, 'Google Meet: not revoked at Google, the same account is still connected in AcademiaPath');
  return outcome === 'revoked';
}

const sealedTokens = (meet: GoogleMeetConfig, granted: { refreshToken: string; accessToken: string; expiresInSeconds: number }, now: Date) => ({
  refreshTokenEnc: sealToken(meet.tokenKey, 'refresh_token', granted.refreshToken),
  accessTokenEnc: sealToken(meet.tokenKey, 'access_token', granted.accessToken),
  accessTokenExpiresAt: new Date(now.getTime() + granted.expiresInSeconds * 1000),
});

/**
 * Completes the institution connection when Google sends the administrator back: the refresh token is sealed and stored.
 * Returns the result shown on the Integrations page.
 */
export async function completeAuthorization(
  ctx: MeetContext,
  who: { userId: string; sessionId: string; isAdministrator: boolean } | null,
  query: Query,
): Promise<{ result: CallbackResult; connection?: ConnectionRow; replaced?: ConnectionRow | null }> {
  const granted = await redeem(ctx, who && { userId: who.userId, sessionId: who.sessionId, allowed: who.isAdministrator }, query, false);
  if (granted.result !== 'granted') return { result: granted.result };
  const meet = requireMeetConfig(ctx);
  const replaced = await loadConnection(ctx);
  const now = ctx.now();
  const tiedTo = await senderInUse(ctx.db, sendersConfigured(ctx.config));
  const values = {
    accountEmail: granted.email,
    accountSubject: granted.subject,
    scopes: granted.scopes,
    ...sealedTokens(meet, granted, now),
    status: 'connected',
    connectedByUserId: who!.userId,
    connectedAt: now,
    updatedAt: now,
  };
  const [connection] = await ctx.db
    .insert(googleMeetConnection)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: googleMeetConnection.id, set: values })
    .returning();
  // AP-MAIL-01: gmail.send is optional; an account connected without it cannot send email, so email stops (AP-MAIL-02:
  // when Google was the account email went out from).
  if (!granted.scopes.includes(SCOPE_GMAIL_SEND)) await stopEmailIfSender(ctx.db, 'google', tiedTo, now);
  // The grant of another account this one replaces is given back to Google.
  if (replaced && replaced.accountSubject !== granted.subject) await giveBackStored(ctx, replaced);
  return { result: 'connected', connection: connection!, replaced };
}

/** AP-MEET-04: completes the connection of a person's own account (the institution connection and email are not touched). */
export async function completePersonalAuthorization(
  ctx: MeetContext,
  who: { userId: string; sessionId: string; canSchedule: boolean } | null,
  query: Query,
): Promise<{ result: CallbackResult | 'other_account'; account?: PersonalAccount }> {
  const granted = await redeem(ctx, who && { userId: who.userId, sessionId: who.sessionId, allowed: who.canSchedule }, query, true);
  if (granted.result !== 'granted') return { result: granted.result };
  const meet = requireMeetConfig(ctx);
  const now = ctx.now();
  const account = await savePersonalAccount(ctx.db, {
    userId: who!.userId,
    platform: 'google_meet',
    accountEmail: granted.email,
    accountSubject: granted.subject,
    scopes: granted.scopes,
    ...sealedTokens(meet, granted, now),
    connectedAt: now,
    updatedAt: now,
  });
  if (account) return { result: 'connected', account };
  await giveBack(ctx, meet, granted.subject, granted.refreshToken);
  return { result: 'other_account' };
}

/** AP-MEET-04: a person's own account was deleted here: its grant is given back to Google. */
export const forgetPersonalAccount = (ctx: MeetContext, removed: PersonalAccount): Promise<boolean> => giveBackStored(ctx, removed);

/**
 * Removes the connection: the refresh token is revoked at Google (best effort) and deleted here in any case. Email
 * stops too (AP-MAIL-01: switch off, emails still waiting dropped) when it went out from Google (AP-MAIL-02).
 */
export async function disconnect(ctx: MeetContext): Promise<{ removed: ConnectionRow | null; revokedAtGoogle: boolean }> {
  requireMeetConfig(ctx);
  const tiedTo = await senderInUse(ctx.db, sendersConfigured(ctx.config));
  const [removed] = await ctx.db.delete(googleMeetConnection).where(eq(googleMeetConnection.id, 1)).returning();
  await stopEmailIfSender(ctx.db, 'google', tiedTo, ctx.now());
  if (!removed) return { removed: null, revokedAtGoogle: false };
  return { removed, revokedAtGoogle: await giveBackStored(ctx, removed) };
}

/** Changes the stored grant of an account (only if it is still the same one). */
async function updateAccount(ctx: MeetContext, ref: AccountRef, row: MeetAccount, values: Partial<Pick<MeetAccount, 'status' | 'accessTokenEnc' | 'accessTokenExpiresAt'>>) {
  const changed = { ...values, updatedAt: ctx.now() };
  if (ref.kind === 'personal') return void (await updatePersonalAccount(ctx.db, ref.id, row.refreshTokenEnc, changed));
  await ctx.db
    .update(googleMeetConnection)
    .set(changed)
    .where(and(eq(googleMeetConnection.id, 1), eq(googleMeetConnection.refreshTokenEnc, row.refreshTokenEnc)));
}

/** Marks the stored grant unusable. */
const markReconnectNeeded = (ctx: MeetContext, ref: AccountRef, row: MeetAccount) => updateAccount(ctx, ref, row, { status: 'reconnect_needed', accessTokenEnc: null, accessTokenExpiresAt: null });
const reconnectNeeded = (ref: AccountRef) => (ref.kind === 'personal' ? accountReconnectNeeded() : meetReconnectNeeded());

/** A usable access token: the cached one while it is valid, else a refreshed one (stored sealed). */
async function accessToken(ctx: MeetContext, meet: GoogleMeetConfig, ref: AccountRef, force: boolean): Promise<{ token: string; row: MeetAccount }> {
  const row = await loadMeetAccount(ctx, ref);
  if (!row) throw ref.kind === 'personal' ? linkOnly() : meetNotConnected();
  if (row.status === 'reconnect_needed') throw reconnectNeeded(ref);
  const now = ctx.now().getTime();
  if (!force && row.accessTokenEnc && row.accessTokenExpiresAt && row.accessTokenExpiresAt.getTime() - EXPIRY_MARGIN_MS > now) {
    try {
      return { token: openToken(meet.tokenKey, 'access_token', row.accessTokenEnc), row };
    } catch {
      // Unreadable (for example MEET_TOKEN_KEY changed): fall through to a refresh, which needs the refresh token.
    }
  }
  let refreshToken: string;
  try {
    refreshToken = openToken(meet.tokenKey, 'refresh_token', row.refreshTokenEnc);
  } catch {
    ctx.log.warn({ googleMeet: { step: 'refresh' } }, 'Google Meet: the stored token cannot be read with MEET_TOKEN_KEY; the account must be connected again');
    await markReconnectNeeded(ctx, ref, row);
    throw reconnectNeeded(ref);
  }
  let grant;
  try {
    grant = await refreshAccessToken(meet, refreshToken);
  } catch (error) {
    logFailure(ctx, 'token refresh', error);
    if (error instanceof GoogleRequestError && error.kind === 'invalid_grant') {
      await markReconnectNeeded(ctx, ref, row);
      throw reconnectNeeded(ref);
    }
    throw meetUnavailable();
  }
  await updateAccount(ctx, ref, row, { accessTokenEnc: sealToken(meet.tokenKey, 'access_token', grant.accessToken), accessTokenExpiresAt: new Date(now + grant.expiresInSeconds * 1000) });
  return { token: grant.accessToken, row };
}

/**
 * Runs one Google call with a valid access token; when Google answers 401 the token is refreshed once and the call
 * retried. Google failures become MEET_UNAVAILABLE (502); a lost grant MEET_RECONNECT_NEEDED (or, on a person's own
 * account, MEETING_ACCOUNT_RECONNECT_NEEDED).
 */
export async function withAccessToken<T>(ctx: MeetContext, step: string, run: (token: string, account: MeetAccount) => Promise<T>, ref: AccountRef = SHARED): Promise<T> {
  const meet = requireMeetConfig(ctx);
  let current = await accessToken(ctx, meet, ref, false);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run(current.token, current.row);
    } catch (error) {
      if (error instanceof GoogleRequestError && error.kind === 'unauthorized' && attempt === 0) {
        current = await accessToken(ctx, meet, ref, true);
        continue;
      }
      if (error instanceof ApiProblem) throw error;
      logFailure(ctx, step, error);
      throw meetUnavailable();
    }
  }
}

/** Whether new spaces can be recorded automatically: the account granted meetings.space.settings. */
export const canAutoRecord = (row: Pick<ConnectionRow, 'scopes'> | null) => Boolean(row?.scopes.includes(SCOPE_SPACE_SETTINGS));
