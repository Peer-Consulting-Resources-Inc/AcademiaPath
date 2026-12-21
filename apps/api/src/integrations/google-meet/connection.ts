/**
 * AP-MEET-02: the one Google account AcademiaPath creates meetings with, connected by an administrator through the
 * OAuth 2.0 authorization-code flow for web server applications with PKCE (S256), `access_type=offline` and
 * `prompt=consent` (so Google returns a refresh token). The `state` is random, stored only as a SHA-256 hash, bound to
 * the administrator's sign-in session, single use and valid for 10 minutes. The refresh token and the cached access
 * token are sealed (token-box.ts). An access token is refreshed shortly before it expires, and once more if Google
 * rejects it; a refresh refused with `invalid_grant` (revoked, expired, or a key that cannot read the stored token)
 * marks the connection `reconnect_needed` until an administrator connects again. Nothing here logs or returns a token.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { GoogleMeetConfig } from '../../config.js';
import { googleMeetConnection, googleOauthStates } from '../../db/schema/index.js';
import { ApiProblem } from '../../http/errors.js';
import { senderInUse, sendersConfigured, stopEmailIfSender } from '../../messaging/email/outbox.js';
import { exchangeCode, GoogleRequestError, readIdToken, refreshAccessToken, REQUESTED_SCOPES, revokeToken, SCOPE_GMAIL_SEND, SCOPE_SPACE_CREATED, SCOPE_SPACE_SETTINGS } from './google.js';
import { openToken, sealToken } from './token-box.js';

export type MeetContext = Pick<FastifyInstance, 'config' | 'db' | 'now' | 'log'>;
export type ConnectionRow = typeof googleMeetConnection.$inferSelect;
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
 * Starts the connection for an administrator's sign-in session: a fresh state and PKCE verifier, and the Google
 * authorization URL. The redirect URI is on the web origin the administrator uses (it must be registered exactly on
 * the OAuth client), so the callback goes through the web proxy with the session cookie.
 */
export async function startAuthorization(ctx: MeetContext, who: { userId: string; sessionId: string; origin: string | undefined }): Promise<string> {
  const meet = requireMeetConfig(ctx);
  const origin = who.origin && ctx.config.allowedOrigins.includes(who.origin) ? who.origin : ctx.config.allowedOrigins[0]!;
  const redirectUri = `${origin}${CALLBACK_PATH}`;
  const state = randomBytes(32).toString('base64url');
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
  url.searchParams.set('scope', REQUESTED_SCOPES.join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export type CallbackResult = 'connected' | 'denied' | 'invalid_state' | 'expired' | 'failed' | 'scopes_missing' | 'not_configured' | 'forbidden' | 'signed_out';

/**
 * Completes the connection when Google sends the administrator back. The state is consumed only by the sign-in
 * session that created it; then the code is exchanged with that request's verifier and redirect URI, the identity in
 * the ID token checked, and the refresh token sealed and stored. Returns the result shown on the Integrations page.
 */
export async function completeAuthorization(
  ctx: MeetContext,
  who: { userId: string; sessionId: string; isAdministrator: boolean } | null,
  query: { state?: unknown; code?: unknown; error?: unknown },
): Promise<{ result: CallbackResult; connection?: ConnectionRow; replaced?: ConnectionRow | null }> {
  const meet = ctx.config.googleMeet;
  if (!meet) return { result: 'not_configured' };
  if (!who) return { result: 'signed_out' };
  const state = typeof query.state === 'string' && query.state.length <= 512 ? query.state : '';
  if (!state) return { result: 'invalid_state' };
  const [pending] = await ctx.db
    .delete(googleOauthStates)
    .where(and(eq(googleOauthStates.stateHash, hashState(state)), eq(googleOauthStates.sessionId, who.sessionId), eq(googleOauthStates.userId, who.userId)))
    .returning();
  if (!pending) return { result: 'invalid_state' };
  if (pending.expiresAt.getTime() <= ctx.now().getTime()) return { result: 'expired' };
  if (!who.isAdministrator) return { result: 'forbidden' };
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
  // Google revokes a user's whole grant to this client when one of its tokens is revoked, so a grant is only given back
  // when it is not the account already connected.
  const replaced = await loadConnection(ctx);
  const sameAccount = replaced?.accountSubject === identity.subject;
  const scopes = grant.scopes ?? [];
  if (!scopes.includes(SCOPE_SPACE_CREATED) || !scopes.includes('email')) {
    // Without the scope that creates meetings the grant is useless: give it back.
    if (!sameAccount) await revokeToken(meet, grant.refreshToken);
    return { result: 'scopes_missing' };
  }
  const now = ctx.now();
  const tiedTo = await senderInUse(ctx.db, sendersConfigured(ctx.config));
  const values = {
    accountEmail: identity.email,
    accountSubject: identity.subject,
    scopes,
    refreshTokenEnc: sealToken(meet.tokenKey, 'refresh_token', grant.refreshToken),
    accessTokenEnc: sealToken(meet.tokenKey, 'access_token', grant.accessToken),
    accessTokenExpiresAt: new Date(now.getTime() + grant.expiresInSeconds * 1000),
    status: 'connected',
    connectedByUserId: who.userId,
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
  if (!scopes.includes(SCOPE_GMAIL_SEND)) await stopEmailIfSender(ctx.db, 'google', tiedTo, now);
  // The grant of another account this one replaces is given back to Google.
  if (replaced && !sameAccount) {
    try {
      await revokeToken(meet, openToken(meet.tokenKey, 'refresh_token', replaced.refreshTokenEnc));
    } catch {
      // A token the current key cannot read cannot be revoked either.
    }
  }
  return { result: 'connected', connection: connection!, replaced };
}

/**
 * Removes the connection: the refresh token is revoked at Google (best effort) and deleted here in any case. Email
 * stops too (AP-MAIL-01: switch off, emails still waiting dropped) when it went out from Google (AP-MAIL-02).
 */
export async function disconnect(ctx: MeetContext): Promise<{ removed: ConnectionRow | null; revokedAtGoogle: boolean }> {
  const meet = requireMeetConfig(ctx);
  const tiedTo = await senderInUse(ctx.db, sendersConfigured(ctx.config));
  const [removed] = await ctx.db.delete(googleMeetConnection).where(eq(googleMeetConnection.id, 1)).returning();
  await stopEmailIfSender(ctx.db, 'google', tiedTo, ctx.now());
  if (!removed) return { removed: null, revokedAtGoogle: false };
  let refreshToken: string | null = null;
  try {
    refreshToken = openToken(meet.tokenKey, 'refresh_token', removed.refreshTokenEnc);
  } catch {
    refreshToken = null;
  }
  const revokedAtGoogle = refreshToken ? await revokeToken(meet, refreshToken) : false;
  if (!revokedAtGoogle) ctx.log.warn({ googleMeet: { step: 'revoke' } }, 'Google Meet: Google did not confirm the revocation; the token was deleted here anyway');
  return { removed, revokedAtGoogle };
}

/** Marks the stored grant unusable (only if it is still the same one). */
async function markReconnectNeeded(ctx: MeetContext, row: ConnectionRow) {
  await ctx.db
    .update(googleMeetConnection)
    .set({ status: 'reconnect_needed', accessTokenEnc: null, accessTokenExpiresAt: null, updatedAt: ctx.now() })
    .where(and(eq(googleMeetConnection.id, 1), eq(googleMeetConnection.refreshTokenEnc, row.refreshTokenEnc)));
}

/** A usable access token: the cached one while it is valid, else a refreshed one (stored sealed). */
async function accessToken(ctx: MeetContext, meet: GoogleMeetConfig, force: boolean): Promise<{ token: string; row: ConnectionRow }> {
  const row = await loadConnection(ctx);
  if (!row) throw meetNotConnected();
  if (row.status === 'reconnect_needed') throw meetReconnectNeeded();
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
    ctx.log.warn({ googleMeet: { step: 'refresh' } }, 'Google Meet: the stored token cannot be read with MEET_TOKEN_KEY; an administrator must connect again');
    await markReconnectNeeded(ctx, row);
    throw meetReconnectNeeded();
  }
  let grant;
  try {
    grant = await refreshAccessToken(meet, refreshToken);
  } catch (error) {
    logFailure(ctx, 'token refresh', error);
    if (error instanceof GoogleRequestError && error.kind === 'invalid_grant') {
      await markReconnectNeeded(ctx, row);
      throw meetReconnectNeeded();
    }
    throw meetUnavailable();
  }
  await ctx.db
    .update(googleMeetConnection)
    .set({ accessTokenEnc: sealToken(meet.tokenKey, 'access_token', grant.accessToken), accessTokenExpiresAt: new Date(now + grant.expiresInSeconds * 1000), updatedAt: ctx.now() })
    .where(and(eq(googleMeetConnection.id, 1), eq(googleMeetConnection.refreshTokenEnc, row.refreshTokenEnc)));
  return { token: grant.accessToken, row };
}

/**
 * Runs one Google call with a valid access token; when Google answers 401 the token is refreshed once and the call
 * retried. Google failures become MEET_UNAVAILABLE (502); a lost grant MEET_RECONNECT_NEEDED.
 */
export async function withAccessToken<T>(ctx: MeetContext, step: string, run: (token: string, connection: ConnectionRow) => Promise<T>): Promise<T> {
  const meet = requireMeetConfig(ctx);
  let current = await accessToken(ctx, meet, false);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run(current.token, current.row);
    } catch (error) {
      if (error instanceof GoogleRequestError && error.kind === 'unauthorized' && attempt === 0) {
        current = await accessToken(ctx, meet, true);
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
