/**
 * AP-MEET-02: the few Google endpoints AcademiaPath calls, with fetch (no Google SDK), each request limited by
 * `timeoutMs`. Generally available endpoints and fields only:
 *
 * - OAuth 2.0 for web server applications (developers.google.com/identity/protocols/oauth2/web-server): the token
 *   endpoint (authorization code with the PKCE verifier; refresh token) and the revoke endpoint.
 * - Google Meet REST API v2 (developers.google.com/workspace/meet/api/reference/rest/v2): spaces.create, spaces.patch,
 *   conferenceRecords.list (filtered by space) and conferenceRecords.recordings.list.
 * - Gmail API v1 users.messages.send (AP-MAIL-01, developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send)
 *   with the optional gmail.send scope: notification emails from the connected account.
 *
 * Every answer is validated before use. Errors never carry tokens or response bodies: only a kind, the HTTP status and
 * Google's error code.
 */
import type { GoogleMeetConfig, MeetAccessType } from '../../config.js';

export const SCOPE_SPACE_CREATED = 'https://www.googleapis.com/auth/meetings.space.created';
export const SCOPE_SPACE_SETTINGS = 'https://www.googleapis.com/auth/meetings.space.settings';
/** AP-MAIL-01: send email as the connected account (optional: Meet works without it). Cannot read mail. */
export const SCOPE_GMAIL_SEND = 'https://www.googleapis.com/auth/gmail.send';
/** What AcademiaPath asks for: sign-in identity (openid, email), Meet spaces it creates and sending email. No Drive scope. */
export const REQUESTED_SCOPES = ['openid', 'email', SCOPE_SPACE_CREATED, SCOPE_SPACE_SETTINGS, SCOPE_GMAIL_SEND] as const;
/** AP-MEET-04: what a person's own account is asked for: meetings only, never email. */
export const PERSONAL_SCOPES = ['openid', 'email', SCOPE_SPACE_CREATED, SCOPE_SPACE_SETTINGS] as const;
const EMAIL_SCOPE_FULL = 'https://www.googleapis.com/auth/userinfo.email';
const MAX_PAGES = 5;

export type GoogleFailure = 'invalid_grant' | 'unauthorized' | 'rejected' | 'timeout' | 'network' | 'malformed';
export class GoogleRequestError extends Error {
  constructor(
    readonly kind: GoogleFailure,
    readonly status: number | null = null,
    readonly code: string | null = null,
  ) {
    super(`Google request failed: ${kind}${status ? ` (HTTP ${status})` : ''}${code ? ` ${code}` : ''}`);
  }
  /** Safe to log: no token, no body. */
  get details() {
    return { kind: this.kind, status: this.status, code: this.code };
  }
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, pattern: RegExp): string | null => (typeof value === 'string' && pattern.test(value) ? value : null);

async function call(config: GoogleMeetConfig, url: string, init: RequestInit): Promise<{ status: number; body: Json | null }> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(config.timeoutMs) });
  } catch (error) {
    throw new GoogleRequestError((error as Error)?.name === 'TimeoutError' ? 'timeout' : 'network');
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body: isObject(body) ? body : null };
}

/** Google's error code: `error` (OAuth endpoints) or `error.status` (Meet and Gmail APIs). */
function errorCode(body: Json | null): string | null {
  if (!body) return null;
  if (typeof body.error === 'string') return /^[a-z_]{1,64}$/.test(body.error) ? body.error : null;
  if (isObject(body.error) && typeof body.error.status === 'string') return /^[A-Z_]{1,64}$/.test(body.error.status) ? body.error.status : null;
  return null;
}

const form = (values: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(values).toString(),
});

export type TokenGrant = { accessToken: string; expiresInSeconds: number; refreshToken: string | null; scopes: string[] | null; idToken: string | null };

/** Google lists the `email` scope under its full name; AcademiaPath keeps the short one. */
export const normalizeScopes = (scope: string) =>
  [...new Set(scope.split(' ').filter(Boolean).map((value) => (value === EMAIL_SCOPE_FULL ? 'email' : value)))].sort();

function readGrant(status: number, body: Json | null): TokenGrant {
  if (status === 400 && errorCode(body) === 'invalid_grant') throw new GoogleRequestError('invalid_grant', status, 'invalid_grant');
  if (status !== 200) throw new GoogleRequestError('rejected', status, errorCode(body));
  const accessToken = text(body?.access_token, /^[\x21-\x7e]{10,4096}$/);
  const expires = body?.expires_in;
  if (!accessToken || typeof expires !== 'number' || !Number.isFinite(expires) || expires <= 0) throw new GoogleRequestError('malformed', status);
  return {
    accessToken,
    expiresInSeconds: Math.min(Math.floor(expires), 24 * 3600),
    refreshToken: text(body?.refresh_token, /^[\x21-\x7e]{10,4096}$/),
    scopes: typeof body?.scope === 'string' ? normalizeScopes(body.scope) : null,
    idToken: text(body?.id_token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/),
  };
}

/** Exchanges an authorization code (with its PKCE verifier and the redirect URI it was issued for). */
export async function exchangeCode(config: GoogleMeetConfig, values: { code: string; codeVerifier: string; redirectUri: string }): Promise<TokenGrant> {
  const { status, body } = await call(
    config,
    config.endpoints.token,
    form({ grant_type: 'authorization_code', code: values.code, code_verifier: values.codeVerifier, redirect_uri: values.redirectUri, client_id: config.clientId, client_secret: config.clientSecret }),
  );
  return readGrant(status, body);
}

/** A new access token for the stored refresh token; `invalid_grant` means the grant is gone (reconnect needed). */
export async function refreshAccessToken(config: GoogleMeetConfig, refreshToken: string): Promise<TokenGrant> {
  const { status, body } = await call(config, config.endpoints.token, form({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: config.clientId, client_secret: config.clientSecret }));
  return readGrant(status, body);
}

/** Revokes a token (and with it the whole grant). True when Google confirmed it. */
export async function revokeToken(config: GoogleMeetConfig, token: string): Promise<boolean> {
  try {
    const { status } = await call(config, config.endpoints.revoke, form({ token }));
    return status === 200;
  } catch {
    return false;
  }
}

/**
 * The identity in the ID token from the token endpoint. It came straight from Google over HTTPS in exchange for the
 * client secret, so its signature is not re-checked (Google's OpenID Connect guide); its issuer, audience, expiry and
 * verified email are.
 */
export function readIdToken(idToken: string | null, clientId: string, now: Date): { email: string; subject: string } | null {
  if (!idToken) return null;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!isObject(claims)) return null;
  if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') return null;
  if (claims.aud !== clientId) return null;
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now.getTime()) return null;
  const email = text(claims.email, /^[^\s@]{1,64}@[^\s@]{1,255}$/);
  const subject = text(claims.sub, /^[0-9A-Za-z_-]{1,255}$/);
  if (!email || !subject || claims.email_verified !== true) return null;
  return { email: email.toLowerCase(), subject };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
function meetFailure(status: number, body: Json | null): never {
  if (status === 401) throw new GoogleRequestError('unauthorized', status, errorCode(body));
  throw new GoogleRequestError('rejected', status, errorCode(body));
}

/**
 * AP-MAIL-01 users.messages.send: sends one message (`raw`: the RFC 5322 message in base64url) as the connected
 * account. Returns nothing: the answer's id is not kept.
 */
export async function sendGmailMessage(config: GoogleMeetConfig, accessToken: string, raw: string): Promise<void> {
  const { status, body } = await call(config, `${config.endpoints.gmail}/users/me/messages/send`, {
    method: 'POST',
    headers: { ...bearer(accessToken), 'content-type': 'application/json' },
    body: JSON.stringify({ raw }),
  });
  if (status !== 200) meetFailure(status, body);
}

export type CreatedSpace = { name: string; meetingUri: string };
export const SPACE_NAME = /^spaces\/[A-Za-z0-9_-]{1,128}$/;
const MEETING_URI = /^https:\/\/meet\.google\.com\/[A-Za-z0-9_-]{1,128}$/;

/**
 * spaces.create: a new meeting space with the access type and, when asked (needs meetings.space.settings), automatic
 * recording (SpaceConfig.artifactConfig.recordingConfig.autoRecordingGeneration = ON).
 */
export async function createSpace(config: GoogleMeetConfig, accessToken: string, options: { accessType: MeetAccessType; autoRecording: boolean }): Promise<CreatedSpace> {
  const spaceConfig: Json = { accessType: options.accessType };
  if (options.autoRecording) spaceConfig.artifactConfig = { recordingConfig: { autoRecordingGeneration: 'ON' } };
  const { status, body } = await call(config, `${config.endpoints.meet}/spaces`, {
    method: 'POST',
    headers: { ...bearer(accessToken), 'content-type': 'application/json' },
    body: JSON.stringify({ config: spaceConfig }),
  });
  if (status !== 200) meetFailure(status, body);
  const name = text(body?.name, SPACE_NAME);
  const meetingUri = text(body?.meetingUri, MEETING_URI);
  if (!name || !meetingUri) throw new GoogleRequestError('malformed', status);
  return { name, meetingUri };
}

/** AP-REBUILD-01 spaces.patch: only whether the meeting records by itself (needs meetings.space.settings). */
export async function updateAutoRecording(config: GoogleMeetConfig, accessToken: string, spaceName: string, on: boolean): Promise<void> {
  if (!SPACE_NAME.test(spaceName)) throw new GoogleRequestError('malformed');
  const url = new URL(`${config.endpoints.meet}/${spaceName}`);
  url.searchParams.set('updateMask', 'config.artifactConfig.recordingConfig.autoRecordingGeneration');
  const { status, body } = await call(config, url.toString(), {
    method: 'PATCH',
    headers: { ...bearer(accessToken), 'content-type': 'application/json' },
    body: JSON.stringify({ config: { artifactConfig: { recordingConfig: { autoRecordingGeneration: on ? 'ON' : 'OFF' } } } }),
  });
  if (status !== 200) meetFailure(status, body);
}

async function pages<T>(config: GoogleMeetConfig, accessToken: string, url: URL, field: string, read: (item: unknown) => T | null): Promise<T[]> {
  const items: T[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { status, body } = await call(config, url.toString(), { headers: bearer(accessToken) });
    if (status !== 200) meetFailure(status, body);
    const list = body?.[field];
    if (list !== undefined && !Array.isArray(list)) throw new GoogleRequestError('malformed', status);
    for (const item of (list as unknown[] | undefined) ?? []) {
      const value = read(item);
      if (value) items.push(value);
    }
    const next = text(body?.nextPageToken, /^[\x21-\x7e]{1,1024}$/);
    if (!next) break;
    url.searchParams.set('pageToken', next);
  }
  return items;
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
export type ConferenceRecord = { name: string; startTime: Date; endTime: Date | null };

/** conferenceRecords.list for one space (records are kept by Google for 30 days after the conference ends). */
export async function listConferenceRecords(config: GoogleMeetConfig, accessToken: string, spaceName: string): Promise<ConferenceRecord[]> {
  if (!SPACE_NAME.test(spaceName)) throw new GoogleRequestError('malformed');
  const url = new URL(`${config.endpoints.meet}/conferenceRecords`);
  url.searchParams.set('filter', `space.name = "${spaceName}"`);
  url.searchParams.set('pageSize', '100');
  return pages(config, accessToken, url, 'conferenceRecords', (item) => {
    if (!isObject(item)) return null;
    const name = text(item.name, /^conferenceRecords\/[A-Za-z0-9_-]{1,128}$/);
    const start = text(item.startTime, TIMESTAMP);
    const end = text(item.endTime, TIMESTAMP);
    return name && start ? { name, startTime: new Date(start), endTime: end ? new Date(end) : null } : null;
  });
}

export type MeetRecording = { name: string; state: string; startTime: Date; exportUri: string | null };

/** conferenceRecords.recordings.list: the recordings of one conference, with the Drive link once the file exists. */
export async function listRecordings(config: GoogleMeetConfig, accessToken: string, conferenceName: string): Promise<MeetRecording[]> {
  const url = new URL(`${config.endpoints.meet}/${conferenceName}/recordings`);
  url.searchParams.set('pageSize', '100');
  return pages(config, accessToken, url, 'recordings', (item) => {
    if (!isObject(item)) return null;
    const name = text(item.name, /^conferenceRecords\/[A-Za-z0-9_-]{1,128}\/recordings\/[A-Za-z0-9_-]{1,128}$/);
    const state = text(item.state, /^[A-Z_]{1,40}$/);
    const start = text(item.startTime, TIMESTAMP);
    const destination = isObject(item.driveDestination) ? item.driveDestination : null;
    const exportUri = text(destination?.exportUri, /^https:\/\/[^\s]{1,1990}$/);
    return name && state && start ? { name, state, startTime: new Date(start), exportUri } : null;
  });
}
