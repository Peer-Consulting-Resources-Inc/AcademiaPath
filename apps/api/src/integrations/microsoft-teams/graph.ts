/**
 * AP-MEET-03: the few Microsoft endpoints AcademiaPath calls, with fetch (no SDK), each request limited by `timeoutMs`:
 *
 * - Microsoft identity platform v2.0 (learn.microsoft.com/entra/identity-platform/v2-oauth2-auth-code-flow): the token
 *   endpoint of the configured tenant (authorization code with the PKCE verifier; refresh token, which Microsoft may
 *   rotate). There is no endpoint that revokes one refresh token: disconnecting deletes it here.
 * - Microsoft Graph v1.0, as the connected account (delegated): its own id and address (User.Read, when the ID token
 *   lacks them, and to check the connection), onlineMeetings create, update and delete
 *   (OnlineMeetings.ReadWrite), the meeting's recordings (OnlineMeetingRecording.Read.All) and the recording's file in
 *   the account's OneDrive (Files.Read): Teams keeps it there, and a recording's own content request is documented to
 *   answer with the video itself, not with an address. Recording content is never downloaded: only the short-lived
 *   pre-authenticated address Microsoft redirects a file's content request to is read.
 *
 * Every answer is validated before use. Errors never carry tokens or response bodies: only a kind, the HTTP status and
 * Microsoft's error code.
 */
import type { MicrosoftTeamsConfig } from '../../config.js';

/** The delegated permissions asked for (short names; Microsoft Graph is the default resource). */
export const SCOPE_MEETINGS = 'OnlineMeetings.ReadWrite';
export const SCOPE_RECORDINGS = 'OnlineMeetingRecording.Read.All';
export const SCOPE_FILES = 'Files.Read';
/** AP-MAIL-02: send notification email as the connected account (optional: Teams works without it). Cannot read mail. */
export const SCOPE_MAIL_SEND = 'Mail.Send';
export const REQUESTED_SCOPES = ['openid', 'email', 'offline_access', 'User.Read', SCOPE_MEETINGS, SCOPE_RECORDINGS, SCOPE_FILES, SCOPE_MAIL_SEND] as const;
/** AP-MEET-04: what a person's own account is asked for: meetings and their recordings only, never email. */
export const PERSONAL_SCOPES = ['openid', 'email', 'offline_access', 'User.Read', SCOPE_MEETINGS, SCOPE_RECORDINGS, SCOPE_FILES] as const;
const GRAPH_RESOURCE = 'https://graph.microsoft.com/';
const MAX_PAGES = 5;

export type MicrosoftFailure = 'invalid_grant' | 'unauthorized' | 'not_found' | 'rejected' | 'timeout' | 'network' | 'malformed';
export class MicrosoftRequestError extends Error {
  constructor(
    readonly kind: MicrosoftFailure,
    readonly status: number | null = null,
    readonly code: string | null = null,
  ) {
    super(`Microsoft request failed: ${kind}${status ? ` (HTTP ${status})` : ''}${code ? ` ${code}` : ''}`);
  }
  /** Safe to log: no token, no body. */
  get details() {
    return { kind: this.kind, status: this.status, code: this.code };
  }
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, pattern: RegExp): string | null => (typeof value === 'string' && pattern.test(value) ? value : null);
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const date = (value: unknown): Date | null => {
  const found = text(value, TIMESTAMP);
  return found ? new Date(found) : null;
};

async function send(config: MicrosoftTeamsConfig, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(config.timeoutMs) });
  } catch (error) {
    throw new MicrosoftRequestError((error as Error)?.name === 'TimeoutError' ? 'timeout' : 'network');
  }
}

async function call(config: MicrosoftTeamsConfig, url: string, init: RequestInit): Promise<{ status: number; body: Json | null }> {
  const response = await send(config, url, { ...init, redirect: 'error' });
  let body: unknown = null;
  try {
    body = response.status === 204 ? null : await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body: isObject(body) ? body : null };
}

/** Microsoft's error code: `error` (identity platform) or `error.code` (Graph). Never the message. */
function errorCode(body: Json | null): string | null {
  if (!body) return null;
  if (typeof body.error === 'string') return /^[a-z_]{1,64}$/.test(body.error) ? body.error : null;
  if (isObject(body.error) && typeof body.error.code === 'string') return /^[A-Za-z0-9_.]{1,64}$/.test(body.error.code) ? body.error.code : null;
  return null;
}

function graphFailure(status: number, body: Json | null): never {
  if (status === 401) throw new MicrosoftRequestError('unauthorized', status, errorCode(body));
  if (status === 404) throw new MicrosoftRequestError('not_found', status, errorCode(body));
  throw new MicrosoftRequestError('rejected', status, errorCode(body));
}

const form = (values: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(values).toString(),
});
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** Graph permissions under their short names (Microsoft may list them with the Graph resource prefix). */
export const normalizeScopes = (scope: string) =>
  [...new Set(scope.split(' ').filter(Boolean).map((value) => (value.toLowerCase().startsWith(GRAPH_RESOURCE) ? value.slice(GRAPH_RESOURCE.length) : value)))].sort();
/** Whether a permission was granted (Microsoft's names are case-insensitive). */
export const hasScope = (scopes: readonly string[], wanted: string) => scopes.some((scope) => scope.toLowerCase() === wanted.toLowerCase());

export type TokenGrant = { accessToken: string; expiresInSeconds: number; refreshToken: string | null; scopes: string[] | null; idToken: string | null };

function readGrant(status: number, body: Json | null): TokenGrant {
  if (status === 400 && errorCode(body) === 'invalid_grant') throw new MicrosoftRequestError('invalid_grant', status, 'invalid_grant');
  if (status !== 200) throw new MicrosoftRequestError('rejected', status, errorCode(body));
  const accessToken = text(body?.access_token, /^[\x21-\x7e]{10,8192}$/);
  const expires = body?.expires_in;
  if (!accessToken || typeof expires !== 'number' || !Number.isFinite(expires) || expires <= 0) throw new MicrosoftRequestError('malformed', status);
  return {
    accessToken,
    expiresInSeconds: Math.min(Math.floor(expires), 24 * 3600),
    refreshToken: text(body?.refresh_token, /^[\x21-\x7e]{10,8192}$/),
    scopes: typeof body?.scope === 'string' ? normalizeScopes(body.scope) : null,
    idToken: text(body?.id_token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/),
  };
}

/** Exchanges an authorization code (with its PKCE verifier, the redirect URI and the scopes it was issued for). */
export async function exchangeCode(config: MicrosoftTeamsConfig, values: { code: string; codeVerifier: string; redirectUri: string }, scopes: readonly string[] = REQUESTED_SCOPES): Promise<TokenGrant> {
  const { status, body } = await call(
    config,
    config.endpoints.token,
    form({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: 'authorization_code',
      code: values.code,
      code_verifier: values.codeVerifier,
      redirect_uri: values.redirectUri,
      scope: scopes.join(' '),
    }),
  );
  return readGrant(status, body);
}

/** A new access token (and possibly a new refresh token); `invalid_grant` means the grant is gone (reconnect needed). */
export async function refreshAccessToken(config: MicrosoftTeamsConfig, refreshToken: string, scopes: readonly string[] = REQUESTED_SCOPES): Promise<TokenGrant> {
  const { status, body } = await call(
    config,
    config.endpoints.token,
    form({ client_id: config.clientId, client_secret: config.clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken, scope: scopes.join(' ') }),
  );
  return readGrant(status, body);
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
const GUID = /^[0-9a-fA-F-]{36}$/;
const ISSUER = /^https:\/\/login\.microsoftonline\.com\/([0-9a-fA-F-]{36})\/v2\.0$/;

/** Why an ID token was not accepted (safe to log: no claim value). */
export type IdTokenProblem = 'missing' | 'malformed' | 'issuer' | 'audience' | 'expired' | 'wrong_tenant';
export type IdTokenIdentity = { tenantId: string; objectId: string | null; email: string | null };

/**
 * The ID token from the token endpoint. It came straight from Microsoft over HTTPS in exchange for the client secret, so
 * its signature is not re-checked (OpenID Connect, as for Google); its issuer, audience, expiry and tenant are.
 * `wrong_tenant`: a valid token of another tenant than the configured one.
 *
 * AP-MEET-05: AcademiaPath does not ask for the `profile` scope, so Microsoft leaves out `oid` and `preferred_username`
 * (its access token reference says the same of `tid`): the tenant is read from the issuer, which always names it, and `tid`
 * must agree when present; an account detail that is missing here is null and comes from Graph (`readAccount`).
 */
export function readIdToken(idToken: string | null, config: Pick<MicrosoftTeamsConfig, 'clientId' | 'tenantId'>, now: Date): IdTokenIdentity | IdTokenProblem {
  if (!idToken) return 'missing';
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    return 'malformed';
  }
  if (!isObject(claims)) return 'malformed';
  const tenantId = typeof claims.iss === 'string' ? ISSUER.exec(claims.iss)?.[1]?.toLowerCase() : undefined;
  if (!tenantId || (claims.tid !== undefined && text(claims.tid, GUID)?.toLowerCase() !== tenantId)) return 'issuer';
  if (claims.aud !== config.clientId) return 'audience';
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now.getTime()) return 'expired';
  if (tenantId !== config.tenantId) return 'wrong_tenant';
  return {
    tenantId,
    objectId: text(claims.oid, GUID)?.toLowerCase() ?? null,
    email: (text(claims.email, EMAIL) ?? text(claims.preferred_username, EMAIL))?.toLowerCase() ?? null,
  };
}

/** AP-MEET-05: who the access token belongs to (User.Read): the object id, and the mailbox address or else the sign-in name. */
export async function readAccount(config: MicrosoftTeamsConfig, token: string): Promise<{ objectId: string; email: string }> {
  const { status, body } = await call(config, `${config.endpoints.graph}/me?$select=id,mail,userPrincipalName`, { headers: bearer(token) });
  if (status !== 200) graphFailure(status, body);
  const objectId = text(body?.id, GUID)?.toLowerCase();
  const email = (text(body?.mail, EMAIL) ?? text(body?.userPrincipalName, EMAIL))?.toLowerCase();
  if (!objectId || !email) throw new MicrosoftRequestError('malformed', status);
  return { objectId, email };
}

export type OnlineMeeting = { id: string; joinUrl: string };
export type MeetingDetails = { subject: string; start: Date; end: Date };
/**
 * AP-MEET-06: who joins without waiting in the lobby and who can present (share their screen, mute, remove people). The
 * values are Graph's own (`lobbyBypassScope`, `onlineMeetingPresenters`); the organizer is the account hosting the meeting.
 */
export const LOBBY_BYPASS = ['everyone', 'organization', 'organizer'] as const;
export const PRESENTERS = ['organizer', 'everyone'] as const;
/** AP-REBUILD-01 `recordAutomatically`: Teams starts recording when the meeting starts (Graph's property of the same name). */
export type MeetingOptions = { lobbyBypass: (typeof LOBBY_BYPASS)[number]; presenters: (typeof PRESENTERS)[number]; recordAutomatically: boolean };
const MEETING_ID = /^[!-~]{1,1024}$/;
const meetingPath = (config: MicrosoftTeamsConfig, id: string) => `${config.endpoints.graph}/me/onlineMeetings/${encodeURIComponent(id)}`;

/** A Teams join link: an https address on teams.microsoft.com, at most 2,000 characters. */
export function isTeamsJoinUrl(value: string): boolean {
  if (value.length > 2000) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'teams.microsoft.com' || url.hostname.endsWith('.teams.microsoft.com'));
  } catch {
    return false;
  }
}

const detailsBody = (details: MeetingDetails) => ({ subject: details.subject, startDateTime: details.start.toISOString(), endDateTime: details.end.toISOString() });
const optionsBody = (options: MeetingOptions) => ({
  lobbyBypassSettings: { scope: options.lobbyBypass },
  allowedPresenters: options.presenters,
  recordAutomatically: options.recordAutomatically,
});

/** onlineMeetings create: a meeting of the connected account with the class's title and times and the institution's meeting options. */
export async function createOnlineMeeting(config: MicrosoftTeamsConfig, token: string, details: MeetingDetails, options: MeetingOptions): Promise<OnlineMeeting> {
  const { status, body } = await call(config, `${config.endpoints.graph}/me/onlineMeetings`, {
    method: 'POST',
    headers: { ...bearer(token), 'content-type': 'application/json' },
    body: JSON.stringify({ ...detailsBody(details), ...optionsBody(options) }),
  });
  if (status !== 201 && status !== 200) graphFailure(status, body);
  const id = text(body?.id, MEETING_ID);
  const joinUrl = typeof body?.joinWebUrl === 'string' && isTeamsJoinUrl(body.joinWebUrl) ? body.joinWebUrl : null;
  if (!id || !joinUrl) throw new MicrosoftRequestError('malformed', status);
  return { id, joinUrl };
}

async function patchMeeting(config: MicrosoftTeamsConfig, token: string, id: string, changes: object): Promise<void> {
  const { status, body } = await call(config, meetingPath(config, id), { method: 'PATCH', headers: { ...bearer(token), 'content-type': 'application/json' }, body: JSON.stringify(changes) });
  if (status !== 200 && status !== 204) graphFailure(status, body);
}
/** onlineMeetings update: the class's new title and times. Its options stay as they are (perhaps changed by hand in Teams). */
export const updateOnlineMeeting = (config: MicrosoftTeamsConfig, token: string, id: string, details: MeetingDetails) => patchMeeting(config, token, id, detailsBody(details));
/** AP-MEET-06: onlineMeetings update: only the institution's meeting options (lobby, presenters, automatic recording). */
export const updateMeetingOptions = (config: MicrosoftTeamsConfig, token: string, id: string, options: MeetingOptions) => patchMeeting(config, token, id, optionsBody(options));

/** onlineMeetings delete; a meeting that no longer exists counts as deleted. */
export async function deleteOnlineMeeting(config: MicrosoftTeamsConfig, token: string, id: string): Promise<void> {
  const { status, body } = await call(config, meetingPath(config, id), { method: 'DELETE', headers: bearer(token) });
  if (status === 204 || status === 200 || status === 404) return;
  graphFailure(status, body);
}

/** AP-MAIL-02: one notification email, sent as the connected account. */
export type MailMessage = { subject: string; html: string; to: string[]; bcc: string[] };

/** sendMail (Mail.Send) as the connected account, not kept in its Sent Items. Graph accepts it with 202. */
export async function sendMail(config: MicrosoftTeamsConfig, token: string, message: MailMessage): Promise<void> {
  const recipients = (addresses: string[]) => addresses.map((address) => ({ emailAddress: { address } }));
  const { status, body } = await call(config, `${config.endpoints.graph}/me/sendMail`, {
    method: 'POST',
    headers: { ...bearer(token), 'content-type': 'application/json' },
    body: JSON.stringify({
      message: { subject: message.subject, body: { contentType: 'HTML', content: message.html }, toRecipients: recipients(message.to), bccRecipients: recipients(message.bcc) },
      saveToSentItems: false,
    }),
  });
  if (status !== 202) graphFailure(status, body);
}

export type TeamsRecording = { id: string; createdAt: Date; endAt: Date | null };
const RECORDING_ID = /^[!-~]{1,1024}$/;
const readRecording = (item: unknown): TeamsRecording | null => {
  if (!isObject(item)) return null;
  const id = text(item.id, RECORDING_ID);
  const createdAt = date(item.createdDateTime);
  if (!id || !createdAt) return null;
  return { id, createdAt, endAt: date(item.endDateTime) };
};

async function pages<T>(config: MicrosoftTeamsConfig, token: string, first: string, read: (item: unknown) => T | null): Promise<T[]> {
  const items: T[] = [];
  let url: string | null = first;
  for (let page = 0; url && page < MAX_PAGES; page += 1) {
    const { status, body }: { status: number; body: Json | null } = await call(config, url, { headers: bearer(token) });
    if (status !== 200) graphFailure(status, body);
    const list = body?.value;
    if (list !== undefined && !Array.isArray(list)) throw new MicrosoftRequestError('malformed', status);
    for (const item of (list as unknown[] | undefined) ?? []) {
      const value = read(item);
      if (value) items.push(value);
    }
    // Only follow next links on the same Graph host (never another address an answer names).
    const next = typeof body?.['@odata.nextLink'] === 'string' ? body['@odata.nextLink'] : null;
    url = next && next.startsWith(`${config.endpoints.graph}/`) ? next : null;
  }
  return items;
}

/** The meeting's recordings (Teams keeps them in the organizer's OneDrive). */
export async function listMeetingRecordings(config: MicrosoftTeamsConfig, token: string, meetingId: string): Promise<TeamsRecording[]> {
  return pages(config, token, `${meetingPath(config, meetingId)}/recordings`, readRecording);
}

/** Where OneDrive for Business and SharePoint serve files from: the only hosts the browser may load a recording from. */
const isMediaHost = (host: string) => /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.sharepoint\.com$/.test(host);
/** `url`: the short-lived pre-authenticated address; null when Microsoft gave none that can be used (`status`: what it answered). */
export type ContentLink = { url: string | null; status: number };

/**
 * Where Microsoft redirects a content request (a short-lived pre-authenticated https address on SharePoint), without
 * following it and without reading any content: an answer that is not a redirect is closed unread.
 */
async function redirectOf(config: MicrosoftTeamsConfig, token: string, url: string): Promise<ContentLink> {
  const response = await send(config, url, { headers: bearer(token), redirect: 'manual' });
  const location = response.headers.get('location');
  await response.body?.cancel().catch(() => undefined);
  const { status } = response;
  if (status === 401) throw new MicrosoftRequestError('unauthorized', 401);
  if (![301, 302, 303, 307, 308].includes(status) || !location) return { url: null, status };
  try {
    const target = new URL(location);
    return { url: target.protocol === 'https:' && isMediaHost(target.hostname) && !target.port && target.href.length <= 8192 ? target.href : null, status };
  } catch {
    return { url: null, status };
  }
}

/**
 * A recording's content request: documented to answer 200 with the video; a redirect is used if Microsoft gives one. The
 * file in OneDrive is what counts, so a content request that fails or takes too long only gives no link (`status` 0).
 */
export async function recordingContentLink(config: MicrosoftTeamsConfig, token: string, meetingId: string, recordingId: string): Promise<ContentLink> {
  try {
    return await redirectOf(config, token, `${meetingPath(config, meetingId)}/recordings/${encodeURIComponent(recordingId)}/content`);
  } catch (error) {
    if (error instanceof MicrosoftRequestError && error.kind !== 'unauthorized') return { url: null, status: 0 };
    throw error;
  }
}

/** A OneDrive file's content as a pre-authenticated address (driveItem content answers with a redirect). */
export const driveItemLink = (config: MicrosoftTeamsConfig, token: string, itemId: string) =>
  redirectOf(config, token, `${config.endpoints.graph}/me/drive/items/${encodeURIComponent(itemId)}/content`);

/** `durationMs`: the length of the video, when OneDrive knows it. */
export type DriveFile = { id: string; name: string; createdAt: Date; video: boolean; durationMs: number | null };
/** Where to look for recordings: OneDrive's special folder (any language), a folder by name, or the whole drive. */
export type FileSource = { special: 'recordings' } | { folder: string } | { search: string };
export type FileListing = { found: true; files: DriveFile[] } | { found: false; status: number };

const FILE_FIELDS = '$select=id,name,file,video,createdDateTime&$top=200';

/** The files of one place in the account's OneDrive (Files.Read); `found: false` when it does not exist or is refused. */
export async function listDriveFiles(config: MicrosoftTeamsConfig, token: string, source: FileSource): Promise<FileListing> {
  const drive = `${config.endpoints.graph}/me/drive`;
  const url =
    'special' in source
      ? `${drive}/special/${source.special}/children?${FILE_FIELDS}`
      : 'folder' in source
        ? `${drive}/root:/${encodeURIComponent(source.folder)}:/children?${FILE_FIELDS}`
        : `${drive}/root/search(q='${encodeURIComponent(source.search)}')?${FILE_FIELDS}`;
  try {
    const files = await pages(config, token, url, (item): DriveFile | null => {
      if (!isObject(item)) return null;
      const id = text(item.id, /^[!-~]{1,512}$/);
      const name = typeof item.name === 'string' && item.name.length <= 400 ? item.name : null;
      const createdAt = date(item.createdDateTime);
      if (!id || !name || !createdAt) return null;
      const mime = isObject(item.file) && typeof item.file.mimeType === 'string' ? item.file.mimeType : '';
      const duration = isObject(item.video) && typeof item.video.duration === 'number' && item.video.duration > 0 ? item.video.duration : null;
      return { id, name, createdAt, video: isObject(item.video) || mime.startsWith('video/') || /\.mp4$/i.test(name), durationMs: duration };
    });
    return { found: true, files };
  } catch (error) {
    // A missing folder is 404, or 403 when Microsoft would have to create it; the caller tells the two apart from the rest.
    if (error instanceof MicrosoftRequestError && (error.status === 404 || error.status === 403 || error.status === 400)) return { found: false, status: error.status };
    throw error;
  }
}
