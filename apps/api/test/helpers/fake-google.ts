/**
 * AP-MEET-02: a fake Google for tests and the browser suite. No real Google endpoint is ever called. It implements the
 * parts AcademiaPath uses, with the request and response shapes of Google's documentation:
 *
 * - OAuth 2.0 for web server applications (developers.google.com/identity/protocols/oauth2/web-server): the
 *   authorization page (a consent page with Allow and Deny), the token endpoint (authorization code with PKCE S256,
 *   refresh token) and the revoke endpoint. Codes are single use; a refresh token is issued only with
 *   access_type=offline and prompt=consent; redirect URIs must match a registered one exactly. The ID token is an
 *   unsigned JWT-shaped value with Google's claims (iss, aud, sub, email, email_verified, iat, exp).
 * - Google Meet REST API v2 (developers.google.com/workspace/meet/api/reference/rest/v2): spaces.create,
 *   spaces.patch (artifactConfig only, with an update mask), conferenceRecords.list (filter `space.name = "spaces/…"`, newest first, paged) and conferenceRecords.recordings.list.
 *   Calls need a valid, unexpired bearer token with the right scope; an account sees only its own spaces' conferences.
 * - Gmail API v1 users.messages.send (AP-MAIL-01): needs the gmail.send scope and a base64url `raw` message; the
 *   decoded messages (headers, recipients, subject, text and HTML parts) are kept for tests. Nothing is delivered.
 *
 * Tests drive it in process (`startFakeGoogle`); e2e/run.sh runs it as a server (fake-google-server.ts) and the
 * browser suite uses its /__fake/* control endpoints. Everything it issues is random and synthetic.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const SCOPE_CREATED = 'https://www.googleapis.com/auth/meetings.space.created';
export const SCOPE_SETTINGS = 'https://www.googleapis.com/auth/meetings.space.settings';
export const SCOPE_GMAIL_SEND = 'https://www.googleapis.com/auth/gmail.send';
/** Google reports the `email` scope under its full name in token responses. */
export const SCOPE_EMAIL_FULL = 'https://www.googleapis.com/auth/userinfo.email';

export type FakeEndpoint = 'token' | 'refresh' | 'revoke' | 'spaces.create' | 'spaces.patch' | 'conferenceRecords.list' | 'recordings.list' | 'gmail.send';
/** A message Gmail accepted (decoded by the fake). */
export type SentEmail = { from: string; to: string[]; bcc: string[]; subject: string; headers: Record<string, string>; text: string; html: string; raw: string };
export type FakeFailure = { status: number; body?: unknown } | 'hang';
export type RecordingState = 'STARTED' | 'ENDED' | 'FILE_GENERATED';

type Grant = { clientId: string; redirectUri: string; challenge: string; scopes: string[]; offline: boolean; consent: boolean; email: string; sub: string; used: boolean };
type Conference = { name: string; space: string; startTime: string; endTime?: string; expireTime?: string };
type Recording = { name: string; state: RecordingState; startTime: string; endTime?: string; fileId: string; exportUri: string };

export type FakeGoogleOptions = {
  clientId: string;
  clientSecret: string;
  /** Exact redirect URIs registered on the OAuth client. */
  redirectUris: string[];
  /** The fake's clock (token and ID token expiry); share the API's clock in tests. Default: system time. */
  now?: () => Date;
  /** Lifetime of access tokens in seconds (Google: 3599). */
  accessTokenSeconds?: number;
  /** Loopback port (default: any free port). */
  port?: number;
};

const b64url = (value: Buffer | string) => Buffer.from(value).toString('base64url');
const random = (bytes = 24) => randomBytes(bytes).toString('base64url');
const meetCode = () => {
  const letters = () => Array.from(randomBytes(4), (byte) => 'abcdefghijklmnopqrstuvwxyz'[byte % 26]).join('');
  return `${letters().slice(0, 3)}-${letters()}-${letters().slice(0, 3)}`;
};
const html = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** RFC 2047 encoded words (UTF-8, base64 or Q) back to text; folded lines joined. */
function decodeWords(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?UTF-8\?([BQ])\?([^?]*)\?=/gi, (_all, kind: string, text: string) =>
      kind.toUpperCase() === 'B' ? Buffer.from(text, 'base64').toString('utf8') : text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))),
    );
}

/** A minimal RFC 5322 / MIME reader for the messages AcademiaPath builds (multipart/alternative, base64 parts). */
export function readMime(raw: string): Omit<SentEmail, 'raw'> {
  const [head = '', ...rest] = raw.split('\r\n\r\n');
  const headers: Record<string, string> = {};
  for (const line of head.replace(/\r\n[ \t]/g, ' ').split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  }
  const list = (value: string | undefined) => (value ? value.split(',').map((item) => item.trim()).filter(Boolean) : []);
  const boundary = /boundary="([^"]+)"/.exec(headers['content-type'] ?? '')?.[1] ?? '';
  const parts: Record<string, string> = {};
  for (const part of rest.join('\r\n\r\n').split(`--${boundary}`)) {
    const [partHead = '', ...partBody] = part.split('\r\n\r\n');
    const type = /content-type:\s*([a-z]+\/[a-z]+)/i.exec(partHead)?.[1]?.toLowerCase();
    if (type) parts[type] = Buffer.from(partBody.join('').replace(/\s+/g, ''), 'base64').toString('utf8');
  }
  return { from: headers.from ?? '', to: list(headers.to), bcc: list(headers.bcc), subject: decodeWords(headers.subject ?? ''), headers, text: parts['text/plain'] ?? '', html: parts['text/html'] ?? '' };
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function startFakeGoogle(options: FakeGoogleOptions) {
  const now = options.now ?? (() => new Date());
  const lifetime = options.accessTokenSeconds ?? 3599;
  const grants = new Map<string, Grant>();
  const refreshTokens = new Map<string, { scopes: string[]; sub: string; revoked: boolean }>();
  const accessTokens = new Map<string, { refreshToken: string; sub: string; scopes: string[]; expiresAt: number; revoked: boolean }>();
  const spaces = new Map<string, { name: string; meetingUri: string; meetingCode: string; config: Record<string, unknown> }>();
  /** The account (sub) that created each space. */
  const owners = new Map<string, string>();
  const conferences: Conference[] = [];
  const recordings = new Map<string, Recording[]>();
  const failures = new Map<FakeEndpoint, FakeFailure[]>();
  const emails: SentEmail[] = [];
  /** Every request received (method, path and decoded query), oldest first. */
  const calls: Array<{ method: string; path: string; query: string; endpoint: FakeEndpoint | 'authorize' | 'control' | 'other' }> = [];
  /** Every secret value the fake issued or received (codes, tokens, verifiers): none may appear in AcademiaPath's output. */
  // The state is not listed: it is in the authorization URL the administrator's browser opens.
  const secrets = new Set<string>();
  /** What the consent page grants; tests change it to simulate the account or unticked scopes. */
  const consent: { email: string; sub: string; grantedScopes: string[] | null } = { email: 'it.training@academiapath.example', sub: '108765432109876543210', grantedScopes: null };

  const failure = (endpoint: FakeEndpoint) => failures.get(endpoint)?.shift();
  const json = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
  };
  const googleError = (response: ServerResponse, status: number, statusText: string, message: string) => json(response, status, { error: { code: status, message, status: statusText } });
  /** Serves an injected failure; true when it did (or when it hangs). */
  const injected = (endpoint: FakeEndpoint, response: ServerResponse) => {
    const next = failure(endpoint);
    if (!next) return false;
    if (next === 'hang') return true;
    json(response, next.status, next.body ?? { error: { code: next.status, message: 'Injected failure', status: 'INTERNAL' } });
    return true;
  };
  /** The account and scopes of a valid bearer token, or null after answering 401. */
  const bearer = (request: IncomingMessage, response: ServerResponse): { sub: string; scopes: string[] } | null => {
    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const found = accessTokens.get(token);
    if (!found || found.revoked || found.expiresAt <= now().getTime()) {
      googleError(response, 401, 'UNAUTHENTICATED', 'Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.');
      return null;
    }
    return found;
  };
  const issueAccess = (refreshToken: string, sub: string, scopes: string[]) => {
    const token = `ya29.fake-${random(32)}`;
    secrets.add(token);
    accessTokens.set(token, { refreshToken, sub, scopes, expiresAt: now().getTime() + lifetime * 1000, revoked: false });
    return token;
  };
  const idToken = (grant: Grant) => {
    const iat = Math.floor(now().getTime() / 1000);
    const payload = { iss: 'https://accounts.google.com', azp: grant.clientId, aud: grant.clientId, sub: grant.sub, email: grant.email, email_verified: true, iat, exp: iat + 3600 };
    const token = `${b64url(JSON.stringify({ alg: 'RS256', kid: 'fake', typ: 'JWT' }))}.${b64url(JSON.stringify(payload))}.${b64url('fake-signature')}`;
    secrets.add(token);
    return token;
  };
  /** Google lists `email` under its full name. */
  const reported = (scopes: string[]) => scopes.map((scope) => (scope === 'email' ? SCOPE_EMAIL_FULL : scope)).join(' ');

  function authorize(url: URL, response: ServerResponse) {
    const q = url.searchParams;
    const problem = (text: string) => {
      response.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><title>Error 400</title><h1>Error 400: ${html(text)}</h1>`);
    };
    if (q.get('client_id') !== options.clientId) return problem('invalid_client');
    const redirectUri = q.get('redirect_uri') ?? '';
    if (!options.redirectUris.includes(redirectUri)) return problem('redirect_uri_mismatch');
    if (q.get('response_type') !== 'code') return problem('unsupported_response_type');
    const scopes = (q.get('scope') ?? '').split(' ').filter(Boolean);
    if (!scopes.includes('openid')) return problem('invalid_scope');
    const challenge = q.get('code_challenge') ?? '';
    if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return problem('invalid_request: PKCE S256 required by this fake');
    const state = q.get('state') ?? '';
    const code = `4/0fake-${random(30)}`;
    secrets.add(code);
    grants.set(code, {
      clientId: options.clientId,
      redirectUri,
      challenge,
      scopes: consent.grantedScopes ?? scopes,
      offline: q.get('access_type') === 'offline',
      consent: (q.get('prompt') ?? '').split(' ').includes('consent'),
      email: consent.email,
      sub: consent.sub,
      used: false,
    });
    const allow = new URL(redirectUri);
    allow.searchParams.set('state', state);
    allow.searchParams.set('code', code);
    allow.searchParams.set('scope', reported(consent.grantedScopes ?? scopes));
    const deny = new URL(redirectUri);
    deny.searchParams.set('error', 'access_denied');
    deny.searchParams.set('state', state);
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fake Google sign-in</title></head><body>` +
        `<h1>Fake Google</h1><p>Signed in as <strong>${html(consent.email)}</strong>.</p>` +
        `<p>AcademiaPath wants to:</p><ul>${scopes.map((scope) => `<li>${html(scope)}</li>`).join('')}</ul>` +
        `<p><a id="allow" href="${html(allow.toString())}">Allow</a> <a id="deny" href="${html(deny.toString())}">Deny</a></p></body></html>`,
    );
  }

  async function token(request: IncomingMessage, response: ServerResponse, entry: (typeof calls)[number]) {
    const form = new URLSearchParams(await readBody(request));
    const grantType = form.get('grant_type');
    if (grantType === 'refresh_token') entry.endpoint = 'refresh';
    if (injected(grantType === 'refresh_token' ? 'refresh' : 'token', response)) return;
    if (form.get('client_id') !== options.clientId || form.get('client_secret') !== options.clientSecret) {
      return json(response, 401, { error: 'invalid_client', error_description: 'Unauthorized' });
    }
    if (grantType === 'authorization_code') {
      const code = form.get('code') ?? '';
      const verifier = form.get('code_verifier') ?? '';
      if (verifier) secrets.add(verifier);
      const grant = grants.get(code);
      if (!grant || grant.used) return json(response, 400, { error: 'invalid_grant', error_description: 'Bad Request' });
      grant.used = true;
      if (form.get('redirect_uri') !== grant.redirectUri) return json(response, 400, { error: 'redirect_uri_mismatch', error_description: 'Bad Request' });
      if (createHash('sha256').update(verifier).digest('base64url') !== grant.challenge) {
        return json(response, 400, { error: 'invalid_grant', error_description: 'Invalid code verifier.' });
      }
      const refreshToken = grant.offline && grant.consent ? `1//fake-${random(40)}` : null;
      if (refreshToken) {
        secrets.add(refreshToken);
        refreshTokens.set(refreshToken, { scopes: grant.scopes, sub: grant.sub, revoked: false });
      }
      return json(response, 200, {
        access_token: issueAccess(refreshToken ?? '', grant.sub, grant.scopes),
        expires_in: lifetime,
        ...(refreshToken ? { refresh_token: refreshToken } : {}),
        scope: reported(grant.scopes),
        token_type: 'Bearer',
        id_token: idToken(grant),
      });
    }
    if (grantType === 'refresh_token') {
      const refreshToken = form.get('refresh_token') ?? '';
      const found = refreshTokens.get(refreshToken);
      if (!found || found.revoked) return json(response, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      return json(response, 200, { access_token: issueAccess(refreshToken, found.sub, found.scopes), expires_in: lifetime, scope: reported(found.scopes), token_type: 'Bearer' });
    }
    return json(response, 400, { error: 'unsupported_grant_type' });
  }

  async function revoke(request: IncomingMessage, response: ServerResponse) {
    if (injected('revoke', response)) return;
    const value = new URLSearchParams(await readBody(request)).get('token') ?? '';
    const refresh = refreshTokens.get(value);
    const access = accessTokens.get(value);
    if (!refresh && !access) return json(response, 400, { error: 'invalid_token', error_description: 'Token expired or revoked' });
    // Revoking any token withdraws the account's whole grant to this client: every token issued to it stops working.
    const { sub } = refresh ?? access!;
    for (const entry of [...refreshTokens.values(), ...accessTokens.values()]) if (entry.sub === sub) entry.revoked = true;
    return json(response, 200, {});
  }

  async function createSpace(request: IncomingMessage, response: ServerResponse) {
    const who = bearer(request, response);
    if (!who) return;
    const { scopes } = who;
    if (injected('spaces.create', response)) return;
    let body: { config?: Record<string, unknown> } & Record<string, unknown>;
    try {
      body = JSON.parse((await readBody(request)) || '{}');
    } catch {
      return googleError(response, 400, 'INVALID_ARGUMENT', 'Invalid JSON payload received.');
    }
    const unknown = Object.keys(body).filter((key) => key !== 'config');
    const config = body.config ?? {};
    const unknownConfig = Object.keys(config).filter((key) => !['accessType', 'entryPointAccess', 'moderation', 'moderationRestrictions', 'attendanceReportGenerationType', 'artifactConfig'].includes(key));
    if (unknown.length || unknownConfig.length) return googleError(response, 400, 'INVALID_ARGUMENT', `Invalid JSON payload received. Unknown name "${[...unknown, ...unknownConfig][0]}".`);
    if (!scopes.includes(SCOPE_CREATED)) return googleError(response, 403, 'PERMISSION_DENIED', 'Request had insufficient authentication scopes.');
    if (config.artifactConfig !== undefined && !scopes.includes(SCOPE_SETTINGS)) return googleError(response, 403, 'PERMISSION_DENIED', 'Request had insufficient authentication scopes.');
    if (config.accessType !== undefined && !['OPEN', 'TRUSTED', 'RESTRICTED'].includes(config.accessType as string)) {
      return googleError(response, 400, 'INVALID_ARGUMENT', 'Invalid value at \'space.config.access_type\'.');
    }
    const code = meetCode();
    const space = { name: `spaces/${random(9).replace(/[-_]/g, 'x')}`, meetingUri: `https://meet.google.com/${code}`, meetingCode: code, config };
    spaces.set(space.name, space);
    owners.set(space.name, who.sub);
    return json(response, 200, space);
  }

  /** AP-REBUILD-01 spaces.patch: only automatic recording, named by the update mask; the account's own spaces only. */
  async function patchSpace(name: string, url: URL, request: IncomingMessage, response: ServerResponse) {
    const who = bearer(request, response);
    if (!who) return;
    if (injected('spaces.patch', response)) return;
    const body = JSON.parse((await readBody(request)) || '{}') as { config?: { artifactConfig?: { recordingConfig?: { autoRecordingGeneration?: string } } } };
    const value = body.config?.artifactConfig?.recordingConfig?.autoRecordingGeneration;
    if (url.searchParams.get('updateMask') !== 'config.artifactConfig.recordingConfig.autoRecordingGeneration' || !['ON', 'OFF'].includes(value ?? '')) {
      return googleError(response, 400, 'INVALID_ARGUMENT', 'Invalid update mask or value.');
    }
    if (!who.scopes.includes(SCOPE_SETTINGS)) return googleError(response, 403, 'PERMISSION_DENIED', 'Request had insufficient authentication scopes.');
    const space = spaces.get(name);
    if (!space || owners.get(name) !== who.sub) return googleError(response, 404, 'NOT_FOUND', 'Space not found.');
    space.config = { ...space.config, artifactConfig: { recordingConfig: { autoRecordingGeneration: value } } };
    return json(response, 200, space);
  }

  function listConferences(url: URL, request: IncomingMessage, response: ServerResponse) {
    const who = bearer(request, response);
    if (!who) return;
    if (injected('conferenceRecords.list', response)) return;
    const filter = url.searchParams.get('filter') ?? '';
    const match = /^space\.name\s*=\s*"(spaces\/[^"]+)"$/.exec(filter.trim());
    if (filter && !match) return googleError(response, 400, 'INVALID_ARGUMENT', 'Invalid filter.');
    const pageSize = Math.min(Math.max(Number(url.searchParams.get('pageSize') ?? 25) || 25, 1), 100);
    const offset = Number(url.searchParams.get('pageToken') ?? 0) || 0;
    const all = conferences.filter((record) => (!match || record.space === match[1]) && (owners.get(record.space) ?? who.sub) === who.sub).sort((a, b) => b.startTime.localeCompare(a.startTime));
    const page = all.slice(offset, offset + pageSize).map((record) => ({ ...record }));
    return json(response, 200, { ...(page.length ? { conferenceRecords: page } : {}), ...(offset + pageSize < all.length ? { nextPageToken: String(offset + pageSize) } : {}) });
  }

  function listRecordings(parent: string, url: URL, request: IncomingMessage, response: ServerResponse) {
    const who = bearer(request, response);
    if (!who) return;
    if (injected('recordings.list', response)) return;
    if (!conferences.some((record) => record.name === parent && (owners.get(record.space) ?? who.sub) === who.sub)) return googleError(response, 404, 'NOT_FOUND', 'Requested entity was not found.');
    const pageSize = Math.min(Math.max(Number(url.searchParams.get('pageSize') ?? 10) || 10, 1), 100);
    const offset = Number(url.searchParams.get('pageToken') ?? 0) || 0;
    const all = (recordings.get(parent) ?? []).map((recording) => ({
      name: recording.name,
      state: recording.state,
      startTime: recording.startTime,
      ...(recording.endTime ? { endTime: recording.endTime } : {}),
      ...(recording.state === 'FILE_GENERATED' ? { driveDestination: { file: recording.fileId, exportUri: recording.exportUri } } : {}),
    }));
    const page = all.slice(offset, offset + pageSize);
    return json(response, 200, { ...(page.length ? { recordings: page } : {}), ...(offset + pageSize < all.length ? { nextPageToken: String(offset + pageSize) } : {}) });
  }

  async function sendEmail(request: IncomingMessage, response: ServerResponse) {
    const scopes = bearer(request, response)?.scopes;
    if (!scopes) return;
    if (injected('gmail.send', response)) return;
    if (!scopes.includes(SCOPE_GMAIL_SEND)) return googleError(response, 403, 'PERMISSION_DENIED', 'Request had insufficient authentication scopes.');
    let body: { raw?: unknown };
    try {
      body = JSON.parse((await readBody(request)) || '{}');
    } catch {
      return googleError(response, 400, 'INVALID_ARGUMENT', 'Invalid JSON payload received.');
    }
    if (typeof body.raw !== 'string' || !/^[A-Za-z0-9_-]+={0,2}$/.test(body.raw)) return googleError(response, 400, 'INVALID_ARGUMENT', "Invalid value at 'message.raw' (TYPE_BYTES), Base64 decoding failed.");
    const raw = Buffer.from(body.raw, 'base64url').toString('utf8');
    const message = readMime(raw);
    if (!message.to.length && !message.bcc.length) return googleError(response, 400, 'FAILED_PRECONDITION', 'Recipient address required.');
    emails.push({ ...message, raw });
    return json(response, 200, { id: random(12).replace(/[-_]/g, 'm'), threadId: random(12).replace(/[-_]/g, 't'), labelIds: ['SENT'] });
  }

  // ---- Control (tests and the browser suite) ----

  function addConference(space: string, times: { startTime: Date; endTime?: Date | null }): string {
    const name = `conferenceRecords/${random(12).replace(/[-_]/g, 'c')}`;
    conferences.push({
      name,
      space,
      startTime: times.startTime.toISOString(),
      ...(times.endTime ? { endTime: times.endTime.toISOString() } : {}),
      expireTime: new Date((times.endTime ?? times.startTime).getTime() + 30 * 86_400_000).toISOString(),
    });
    return name;
  }
  function addRecording(conference: string, values: { state: RecordingState; startTime: Date; endTime?: Date; exportUri?: string }): string {
    const fileId = random(24).replace(/[-_]/g, 'f');
    const recording: Recording = {
      name: `${conference}/recordings/${random(12).replace(/[-_]/g, 'r')}`,
      state: values.state,
      startTime: values.startTime.toISOString(),
      ...(values.endTime ? { endTime: values.endTime.toISOString() } : {}),
      fileId,
      exportUri: values.exportUri ?? `https://drive.google.com/file/d/${fileId}/view`,
    };
    recordings.set(conference, [...(recordings.get(conference) ?? []), recording]);
    return recording.name;
  }
  function setRecordingState(name: string, state: RecordingState) {
    for (const list of recordings.values()) for (const recording of list) if (recording.name === name) recording.state = state;
  }

  async function control(url: URL, request: IncomingMessage, response: ServerResponse) {
    // Which account signs in on the consent page from now on.
    if (url.pathname === '/__fake/consent' && request.method === 'POST') return json(response, 200, Object.assign(consent, JSON.parse(await readBody(request))));
    if (url.pathname === '/__fake/spaces' && request.method === 'GET') return json(response, 200, { spaces: [...spaces.values()] });
    if (url.pathname === '/__fake/calls' && request.method === 'GET') return json(response, 200, { calls });
    if (url.pathname === '/__fake/emails' && request.method === 'GET') return json(response, 200, { emails: emails.map(({ raw: _raw, ...email }) => email) });
    if (url.pathname === '/__fake/conference' && request.method === 'POST') {
      const body = JSON.parse(await readBody(request)) as { spaceName: string; startTime: string; endTime: string; recordings: Array<{ state: RecordingState; startTime: string }> };
      if (!spaces.has(body.spaceName)) return json(response, 404, { error: 'unknown space' });
      const name = addConference(body.spaceName, { startTime: new Date(body.startTime), endTime: new Date(body.endTime) });
      const created = body.recordings.map((recording) => addRecording(name, { state: recording.state, startTime: new Date(recording.startTime), endTime: new Date(body.endTime) }));
      return json(response, 200, { name, recordings: created });
    }
    return json(response, 404, { error: 'unknown control endpoint' });
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fake.invalid');
    const path = url.pathname;
    const method = request.method ?? 'GET';
    const recordingsMatch = /^\/v2\/(conferenceRecords\/[^/]+)\/recordings$/.exec(path);
    const endpoint: (typeof calls)[number]['endpoint'] =
      path === '/o/oauth2/v2/auth'
        ? 'authorize'
        : path === '/token'
          ? 'token'
          : path === '/revoke'
            ? 'revoke'
            : path === '/v2/spaces'
              ? 'spaces.create'
              : /^\/v2\/spaces\/[^/]+$/.test(path)
              ? 'spaces.patch'
              : path === '/v2/conferenceRecords'
                ? 'conferenceRecords.list'
                : recordingsMatch
                  ? 'recordings.list'
                  : path === '/gmail/v1/users/me/messages/send'
                    ? 'gmail.send'
                    : path.startsWith('/__fake/')
                    ? 'control'
                    : 'other';
    const entry = { method, path, query: decodeURIComponent(url.search.replaceAll('+', ' ')), endpoint };
    calls.push(entry);
    const run = async () => {
      if (endpoint === 'authorize' && method === 'GET') return authorize(url, response);
      if (endpoint === 'token' && method === 'POST') return token(request, response, entry);
      if (endpoint === 'revoke' && method === 'POST') return revoke(request, response);
      if (endpoint === 'spaces.create' && method === 'POST') return createSpace(request, response);
      if (endpoint === 'spaces.patch' && method === 'PATCH') return patchSpace(path.slice('/v2/'.length), url, request, response);
      if (endpoint === 'conferenceRecords.list' && method === 'GET') return listConferences(url, request, response);
      if (recordingsMatch && method === 'GET') return listRecordings(recordingsMatch[1]!, url, request, response);
      if (endpoint === 'gmail.send' && method === 'POST') return sendEmail(request, response);
      if (endpoint === 'control') return control(url, request, response);
      return googleError(response, 404, 'NOT_FOUND', 'Not found.');
    };
    run().catch(() => googleError(response, 500, 'INTERNAL', 'Fake server error.'));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    baseUrl,
    calls,
    consent,
    spaces,
    /** Messages Gmail accepted, oldest first. */
    emails,
    secrets,
    /** Requests made to one endpoint so far. */
    count: (endpoint: FakeEndpoint | 'authorize') => calls.filter((call) => call.endpoint === endpoint).length,
    /** conferenceRecords.list requests for one space (the recording checks of one session). */
    checksOf: (space: string) => calls.filter((call) => call.endpoint === 'conferenceRecords.list' && call.query.includes(`"${space}"`)).length,
    /** The next request to `endpoint` fails like this (queued, one per call). */
    failNext: (endpoint: FakeEndpoint, how: FakeFailure) => failures.set(endpoint, [...(failures.get(endpoint) ?? []), how]),
    /** Opens the consent page of an authorization URL and returns where "Allow" (or "Deny") sends the browser. */
    async decide(authorizationUrl: string, decision: 'allow' | 'deny' = 'allow'): Promise<URL> {
      const page = await fetch(authorizationUrl);
      const text = await page.text();
      if (page.status !== 200) throw new Error(`The fake consent page refused the request: ${text}`);
      const href = new RegExp(`id="${decision}" href="([^"]+)"`).exec(text)?.[1];
      if (!href) throw new Error('No consent link');
      return new URL(href.replaceAll('&#38;', '&'));
    },
    /** The account withdrew access (or the grant expired): every token stops working; refresh gives invalid_grant. */
    revokeAll() {
      for (const grant of refreshTokens.values()) grant.revoked = true;
      for (const entry of accessTokens.values()) entry.revoked = true;
    },
    /** Access tokens stop working (Google may reject one before its expiry); refresh tokens still work. */
    expireAccessTokens() {
      for (const entry of accessTokens.values()) entry.expiresAt = 0;
    },
    refreshTokenRevoked: (token: string) => refreshTokens.get(token)?.revoked ?? null,
    activeRefreshTokens: () => [...refreshTokens.entries()].filter(([, grant]) => !grant.revoked).map(([token]) => token),
    addConference,
    addRecording,
    setRecordingState,
    reset() {
      calls.length = 0;
      emails.length = 0;
      failures.clear();
      consent.grantedScopes = null;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export type FakeGoogle = Awaited<ReturnType<typeof startFakeGoogle>>;
