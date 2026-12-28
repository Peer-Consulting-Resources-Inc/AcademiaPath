/**
 * AP-MEET-03: the one Microsoft 365 account AcademiaPath creates Teams meetings with, connected by an administrator
 * through the OAuth 2.0 authorization-code flow with PKCE (S256) on the Microsoft identity platform of the configured
 * tenant. Like Google's (AP-MEET-02): the `state` is random, stored only as a SHA-256 hash, bound to the
 * administrator's sign-in session, single use and valid for 10 minutes; the refresh token and the cached access token
 * are sealed (token-box.ts, MEET_TOKEN_KEY, Microsoft purposes); an access token is refreshed shortly before it expires
 * and once more when Graph rejects it; a refresh refused with `invalid_grant` marks the connection `reconnect_needed`.
 * Only accounts of the configured tenant are accepted. The administrator signs in on Microsoft's page only; AcademiaPath
 * never sees a password. Nothing here logs or returns a token, code or Microsoft error body.
 *
 * AP-MEET-04: a person who schedules classes can connect their own account of the tenant the same way (same callback,
 * state marked as personal, no Mail.Send; live-class/accounts.ts). Calls name the account they use: the institution's by
 * default.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { MicrosoftTeamsConfig } from '../../config.js';
import { microsoftOauthStates, microsoftTeamsConnection } from '../../db/schema/index.js';
import { ApiProblem } from '../../http/errors.js';
import { senderInUse, sendersConfigured, stopEmailIfSender } from '../../messaging/email/outbox.js';
import { openToken, sealToken } from '../google-meet/token-box.js';
import {
  accountReconnectNeeded,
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
import { exchangeCode, hasScope, MicrosoftRequestError, PERSONAL_SCOPES, readAccount, readIdToken, refreshAccessToken, REQUESTED_SCOPES, SCOPE_FILES, SCOPE_MAIL_SEND, SCOPE_MEETINGS, SCOPE_RECORDINGS } from './graph.js';

export type TeamsContext = Pick<FastifyInstance, 'config' | 'db' | 'now' | 'log'>;
export type TeamsConnectionRow = typeof microsoftTeamsConnection.$inferSelect;
/** What a call needs to know of the account it uses (the institution's, or a person's own). */
export type TeamsAccount = Pick<TeamsConnectionRow, 'accountEmail' | 'accountObjectId' | 'scopes' | 'refreshTokenEnc' | 'accessTokenEnc' | 'accessTokenExpiresAt' | 'status'>;
export type TeamsStatus = 'not_configured' | 'disconnected' | 'connected' | 'reconnect_needed';

export const TEAMS_CALLBACK_PATH = '/api/v1/integrations/microsoft-teams/callback';
const STATE_TTL_MS = 10 * 60_000;
const EXPIRY_MARGIN_MS = 60_000;

export const teamsNotConfigured = () => new ApiProblem(409, 'TEAMS_NOT_CONFIGURED', 'Microsoft Teams is not set up on this server.');
export const teamsNotConnected = () =>
  new ApiProblem(409, 'TEAMS_NOT_CONNECTED', 'No Microsoft account is connected for Teams. An administrator can connect one under Administration › Integrations.');
export const teamsReconnectNeeded = () =>
  new ApiProblem(409, 'TEAMS_RECONNECT_NEEDED', 'The Microsoft account used for Teams must be connected again by an administrator (Administration › Integrations).');
export const teamsUnavailable = () =>
  new ApiProblem(502, 'TEAMS_UNAVAILABLE', 'Microsoft Teams did not answer as expected. Nothing was changed; try again in a moment or add a link by hand.');

export function requireTeamsConfig(ctx: Pick<TeamsContext, 'config'>): MicrosoftTeamsConfig {
  if (!ctx.config.microsoftTeams) throw teamsNotConfigured();
  return ctx.config.microsoftTeams;
}

export async function loadTeamsConnection(ctx: Pick<TeamsContext, 'db'>): Promise<TeamsConnectionRow | null> {
  const [row] = await ctx.db.select().from(microsoftTeamsConnection).where(eq(microsoftTeamsConnection.id, 1));
  return row ?? null;
}

const asTeams = (row: PersonalAccount | null): TeamsAccount | null => row && { ...row, accountObjectId: row.accountSubject };
export const loadTeamsAccount = async (ctx: Pick<TeamsContext, 'db'>, ref: AccountRef): Promise<TeamsAccount | null> =>
  ref.kind === 'shared' ? loadTeamsConnection(ctx) : asTeams(await personalAccountById(ctx.db, ref.id));

export function teamsStatusOf(ctx: Pick<TeamsContext, 'config'>, row: TeamsConnectionRow | null): TeamsStatus {
  if (!ctx.config.microsoftTeams) return 'not_configured';
  if (!row) return 'disconnected';
  return row.status === 'reconnect_needed' ? 'reconnect_needed' : 'connected';
}

export const teamsRedirectUris = (ctx: Pick<TeamsContext, 'config'>) => ctx.config.allowedOrigins.map((origin) => `${origin}${TEAMS_CALLBACK_PATH}`);
/** Recordings can be listed (OnlineMeetingRecording.Read.All) and their files found (Files.Read). */
export const teamsRecordingsGranted = (row: Pick<TeamsConnectionRow, 'scopes'> | null) => Boolean(row && hasScope(row.scopes, SCOPE_RECORDINGS));
export const teamsFilesGranted = (row: Pick<TeamsConnectionRow, 'scopes'> | null) => Boolean(row && hasScope(row.scopes, SCOPE_FILES));

const hashState = (state: string) => createHash('sha256').update(state, 'utf8').digest('hex');
export const logTeamsFailure = (ctx: Pick<TeamsContext, 'log'>, step: string, error: unknown) =>
  ctx.log.warn({ microsoftTeams: { step, ...(error instanceof MicrosoftRequestError ? error.details : { kind: 'internal' }) } }, `Microsoft Teams: ${step} failed`);

/** Starts a connection (the institution's, or with `personal` the person's own): a fresh state and PKCE verifier, and Microsoft's URL. */
export async function startTeamsAuthorization(ctx: TeamsContext, who: { userId: string; sessionId: string; origin: string | undefined }, personal = false): Promise<string> {
  const teams = requireTeamsConfig(ctx);
  const origin = who.origin && ctx.config.allowedOrigins.includes(who.origin) ? who.origin : ctx.config.allowedOrigins[0]!;
  const redirectUri = `${origin}${TEAMS_CALLBACK_PATH}`;
  const state = newState(randomBytes(32).toString('base64url'), personal);
  const verifier = randomBytes(48).toString('base64url');
  const now = ctx.now();
  await ctx.db.delete(microsoftOauthStates).where(lt(microsoftOauthStates.expiresAt, now));
  await ctx.db.insert(microsoftOauthStates).values({
    stateHash: hashState(state),
    userId: who.userId,
    sessionId: who.sessionId,
    codeVerifierEnc: sealToken(teams.tokenKey, 'ms_code_verifier', verifier),
    redirectUri,
    createdAt: now,
    expiresAt: new Date(now.getTime() + STATE_TTL_MS),
  });
  const url = new URL(teams.endpoints.authorize);
  url.searchParams.set('client_id', teams.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_mode', 'query');
  url.searchParams.set('scope', (personal ? PERSONAL_SCOPES : REQUESTED_SCOPES).join(' '));
  url.searchParams.set('state', state);
  url.searchParams.set('prompt', 'select_account');
  url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export type TeamsCallbackResult = 'connected' | 'denied' | 'invalid_state' | 'expired' | 'failed' | 'scopes_missing' | 'wrong_tenant' | 'not_configured' | 'forbidden' | 'signed_out';

type Query = { state?: unknown; code?: unknown; error?: unknown };
type Redeemed = { result: Exclude<TeamsCallbackResult, 'connected'> } | { result: 'granted'; email: string; objectId: string; tenantId: string; scopes: string[]; refreshToken: string; accessToken: string; expiresInSeconds: number };

/** Microsoft sent the person back: the same checks, in the same order, as Google's (`allowed`: they may connect this account). */
async function redeem(ctx: TeamsContext, who: { userId: string; sessionId: string; allowed: boolean } | null, query: Query, personal: boolean): Promise<Redeemed> {
  const teams = ctx.config.microsoftTeams;
  if (!teams) return { result: 'not_configured' };
  if (!who) return { result: 'signed_out' };
  const state = typeof query.state === 'string' && query.state.length <= 512 ? query.state : '';
  if (!state || isPersonalState(state) !== personal) return { result: 'invalid_state' };
  const [pending] = await ctx.db
    .delete(microsoftOauthStates)
    .where(and(eq(microsoftOauthStates.stateHash, hashState(state)), eq(microsoftOauthStates.sessionId, who.sessionId), eq(microsoftOauthStates.userId, who.userId)))
    .returning();
  if (!pending) return { result: 'invalid_state' };
  if (pending.expiresAt.getTime() <= ctx.now().getTime()) return { result: 'expired' };
  if (!who.allowed) return { result: 'forbidden' };
  if (query.error !== undefined) return { result: query.error === 'access_denied' ? 'denied' : 'failed' };
  const code = typeof query.code === 'string' && query.code.length <= 4096 ? query.code : '';
  if (!code) return { result: 'failed' };

  let grant;
  try {
    grant = await exchangeCode(
      teams,
      { code, codeVerifier: openToken(teams.tokenKey, 'ms_code_verifier', pending.codeVerifierEnc), redirectUri: pending.redirectUri },
      personal ? PERSONAL_SCOPES : REQUESTED_SCOPES,
    );
  } catch (error) {
    logTeamsFailure(ctx, 'exchange', error);
    return { result: 'failed' };
  }
  const claims = readIdToken(grant.idToken, teams, ctx.now());
  if (claims === 'wrong_tenant') return { result: 'wrong_tenant' };
  if (typeof claims === 'string') {
    ctx.log.warn({ microsoftTeams: { step: 'id_token', reason: claims } }, 'Microsoft Teams: id_token failed');
    return { result: 'failed' };
  }
  if (!grant.refreshToken) {
    ctx.log.warn({ microsoftTeams: { step: 'refresh_token', reason: 'missing' } }, 'Microsoft Teams: refresh_token failed');
    return { result: 'failed' };
  }
  const scopes = grant.scopes ?? [];
  if (!hasScope(scopes, SCOPE_MEETINGS)) return { result: 'scopes_missing' };
  // AP-MEET-05: what the ID token leaves out without the `profile` scope comes from Graph.
  let { objectId, email } = claims;
  if (!objectId || !email) {
    try {
      const account = await readAccount(teams, grant.accessToken);
      objectId ??= account.objectId;
      email ??= account.email;
    } catch (error) {
      logTeamsFailure(ctx, 'identity', error);
      return { result: 'failed' };
    }
  }
  return { result: 'granted', email, objectId, tenantId: claims.tenantId, scopes, refreshToken: grant.refreshToken, accessToken: grant.accessToken, expiresInSeconds: grant.expiresInSeconds };
}

const sealedTokens = (teams: MicrosoftTeamsConfig, granted: { refreshToken: string; accessToken: string; expiresInSeconds: number }, now: Date) => ({
  refreshTokenEnc: sealToken(teams.tokenKey, 'ms_refresh_token', granted.refreshToken),
  accessTokenEnc: sealToken(teams.tokenKey, 'ms_access_token', granted.accessToken),
  accessTokenExpiresAt: new Date(now.getTime() + granted.expiresInSeconds * 1000),
});

/** Completes the institution connection when Microsoft sends the administrator back. */
export async function completeTeamsAuthorization(
  ctx: TeamsContext,
  who: { userId: string; sessionId: string; isAdministrator: boolean } | null,
  query: Query,
): Promise<{ result: TeamsCallbackResult; connection?: TeamsConnectionRow; replaced?: TeamsConnectionRow | null }> {
  const granted = await redeem(ctx, who && { userId: who.userId, sessionId: who.sessionId, allowed: who.isAdministrator }, query, false);
  if (granted.result !== 'granted') return { result: granted.result };
  const replaced = await loadTeamsConnection(ctx);
  const now = ctx.now();
  const tiedTo = await senderInUse(ctx.db, sendersConfigured(ctx.config));
  const values = {
    accountEmail: granted.email,
    accountObjectId: granted.objectId,
    tenantId: granted.tenantId,
    scopes: granted.scopes,
    ...sealedTokens(requireTeamsConfig(ctx), granted, now),
    status: 'connected',
    connectedByUserId: who!.userId,
    connectedAt: now,
    updatedAt: now,
  };
  const [connection] = await ctx.db
    .insert(microsoftTeamsConnection)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: microsoftTeamsConnection.id, set: values })
    .returning();
  // AP-MAIL-02: Mail.Send is optional; when email went out from this account and it no longer may send, email stops.
  if (!hasScope(granted.scopes, SCOPE_MAIL_SEND)) await stopEmailIfSender(ctx.db, 'microsoft', tiedTo, now);
  return { result: 'connected', connection: connection!, replaced };
}

/** AP-MEET-04: completes the connection of a person's own account (the institution connection and email are not touched). */
export async function completePersonalTeamsAuthorization(
  ctx: TeamsContext,
  who: { userId: string; sessionId: string; canSchedule: boolean } | null,
  query: Query,
): Promise<{ result: TeamsCallbackResult | 'other_account'; account?: PersonalAccount }> {
  const granted = await redeem(ctx, who && { userId: who.userId, sessionId: who.sessionId, allowed: who.canSchedule }, query, true);
  if (granted.result !== 'granted') return { result: granted.result };
  const now = ctx.now();
  const account = await savePersonalAccount(ctx.db, {
    userId: who!.userId,
    platform: 'microsoft_teams',
    accountEmail: granted.email,
    accountSubject: granted.objectId,
    tenantId: granted.tenantId,
    scopes: granted.scopes,
    ...sealedTokens(requireTeamsConfig(ctx), granted, now),
    connectedAt: now,
    updatedAt: now,
  });
  return account ? { result: 'connected', account } : { result: 'other_account' };
}

/**
 * Removes the connection: its tokens are deleted here (Microsoft has no endpoint that revokes one refresh token). Email
 * stops when it went out from this account (AP-MAIL-02, as AP-MAIL-01 for Google).
 */
export async function disconnectTeams(ctx: TeamsContext): Promise<{ removed: TeamsConnectionRow | null }> {
  requireTeamsConfig(ctx);
  const tiedTo = await senderInUse(ctx.db, sendersConfigured(ctx.config));
  const [removed] = await ctx.db.delete(microsoftTeamsConnection).where(eq(microsoftTeamsConnection.id, 1)).returning();
  await stopEmailIfSender(ctx.db, 'microsoft', tiedTo, ctx.now());
  return { removed: removed ?? null };
}

/** Changes the stored grant of an account (only if it is still the same one); null when it is not. */
async function updateAccount(ctx: TeamsContext, ref: AccountRef, row: TeamsAccount, values: Partial<Pick<TeamsAccount, 'status' | 'refreshTokenEnc' | 'accessTokenEnc' | 'accessTokenExpiresAt'>>): Promise<TeamsAccount | null> {
  const changed = { ...values, updatedAt: ctx.now() };
  if (ref.kind === 'personal') return asTeams(await updatePersonalAccount(ctx.db, ref.id, row.refreshTokenEnc, changed));
  const [updated] = await ctx.db
    .update(microsoftTeamsConnection)
    .set(changed)
    .where(and(eq(microsoftTeamsConnection.id, 1), eq(microsoftTeamsConnection.refreshTokenEnc, row.refreshTokenEnc)))
    .returning();
  return updated ?? null;
}

const markReconnectNeeded = (ctx: TeamsContext, ref: AccountRef, row: TeamsAccount) => updateAccount(ctx, ref, row, { status: 'reconnect_needed', accessTokenEnc: null, accessTokenExpiresAt: null });
const reconnectNeeded = (ref: AccountRef) => (ref.kind === 'personal' ? accountReconnectNeeded() : teamsReconnectNeeded());

/** A usable access token: the cached one while valid, else a refreshed one (Microsoft may rotate the refresh token). */
async function accessToken(ctx: TeamsContext, teams: MicrosoftTeamsConfig, ref: AccountRef, force: boolean): Promise<{ token: string; row: TeamsAccount }> {
  const row = await loadTeamsAccount(ctx, ref);
  if (!row) throw ref.kind === 'personal' ? linkOnly() : teamsNotConnected();
  if (row.status === 'reconnect_needed') throw reconnectNeeded(ref);
  const now = ctx.now().getTime();
  if (!force && row.accessTokenEnc && row.accessTokenExpiresAt && row.accessTokenExpiresAt.getTime() - EXPIRY_MARGIN_MS > now) {
    try {
      return { token: openToken(teams.tokenKey, 'ms_access_token', row.accessTokenEnc), row };
    } catch {
      // Unreadable: fall through to a refresh.
    }
  }
  let refreshToken: string;
  try {
    refreshToken = openToken(teams.tokenKey, 'ms_refresh_token', row.refreshTokenEnc);
  } catch {
    ctx.log.warn({ microsoftTeams: { step: 'refresh' } }, 'Microsoft Teams: the stored token cannot be read with MEET_TOKEN_KEY; the account must be connected again');
    await markReconnectNeeded(ctx, ref, row);
    throw reconnectNeeded(ref);
  }
  let grant;
  try {
    grant = await refreshAccessToken(teams, refreshToken, ref.kind === 'personal' ? PERSONAL_SCOPES : REQUESTED_SCOPES);
  } catch (error) {
    logTeamsFailure(ctx, 'token refresh', error);
    if (error instanceof MicrosoftRequestError && error.kind === 'invalid_grant') {
      await markReconnectNeeded(ctx, ref, row);
      throw reconnectNeeded(ref);
    }
    throw teamsUnavailable();
  }
  const updated = await updateAccount(ctx, ref, row, {
    refreshTokenEnc: grant.refreshToken ? sealToken(teams.tokenKey, 'ms_refresh_token', grant.refreshToken) : row.refreshTokenEnc,
    accessTokenEnc: sealToken(teams.tokenKey, 'ms_access_token', grant.accessToken),
    accessTokenExpiresAt: new Date(now + grant.expiresInSeconds * 1000),
  });
  return { token: grant.accessToken, row: updated ?? row };
}

/**
 * AP-MEET-06 "Check connection" (the institution account): asks Microsoft for a new access token with the stored grant,
 * so a grant that was revoked is noticed even while the last access token still works, and reads the account with it
 * (Graph /me). No meeting is created. When Microsoft refuses either, the connection is marked `reconnect_needed`; when it
 * does not answer, nothing is known (TEAMS_UNAVAILABLE) and nothing changes.
 */
export async function checkTeamsConnection(ctx: TeamsContext): Promise<'working' | 'reconnect_needed'> {
  const teams = requireTeamsConfig(ctx);
  let current;
  try {
    current = await accessToken(ctx, teams, SHARED, true);
  } catch (error) {
    if (error instanceof ApiProblem && error.code === 'TEAMS_RECONNECT_NEEDED') return 'reconnect_needed';
    throw error;
  }
  try {
    await readAccount(teams, current.token);
    return 'working';
  } catch (error) {
    logTeamsFailure(ctx, 'connection check', error);
    if (!(error instanceof MicrosoftRequestError && error.kind === 'unauthorized')) throw teamsUnavailable();
    await markReconnectNeeded(ctx, SHARED, current.row);
    return 'reconnect_needed';
  }
}

/**
 * Runs Graph calls with a valid access token; when Graph answers 401 the token is refreshed once and the call retried.
 * Microsoft failures become TEAMS_UNAVAILABLE (502); a lost grant TEAMS_RECONNECT_NEEDED (or, on a person's own account,
 * MEETING_ACCOUNT_RECONNECT_NEEDED).
 */
export async function withTeamsToken<T>(ctx: TeamsContext, step: string, run: (token: string, account: TeamsAccount) => Promise<T>, ref: AccountRef = SHARED): Promise<T> {
  const teams = requireTeamsConfig(ctx);
  let current = await accessToken(ctx, teams, ref, false);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run(current.token, current.row);
    } catch (error) {
      if (error instanceof MicrosoftRequestError && error.kind === 'unauthorized' && attempt === 0) {
        current = await accessToken(ctx, teams, ref, true);
        continue;
      }
      if (error instanceof ApiProblem) throw error;
      logTeamsFailure(ctx, step, error);
      throw teamsUnavailable();
    }
  }
}
