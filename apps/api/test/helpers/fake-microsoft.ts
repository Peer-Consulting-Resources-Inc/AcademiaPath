/**
 * AP-MEET-03: a fake Microsoft for tests and the browser suite. No real Microsoft endpoint is ever called. It implements
 * the parts AcademiaPath uses, with the shapes of Microsoft's documentation:
 *
 * - Microsoft identity platform v2.0, per tenant (`/{tenant}/oauth2/v2.0/authorize` and `/token`): a consent page with
 *   Allow and Deny; authorization codes (single use, PKCE S256 checked, redirect URI must match a registered one); a
 *   refresh token only with `offline_access`, rotated on refresh; an unsigned JWT-shaped ID token with the claims
 *   Microsoft gives for the granted scopes: `oid`, `preferred_username` and `name` only with `profile`, `email` only
 *   with `email` and for an account that has a mailbox (AP-MEET-05). Granted scopes are reported with Graph's prefix.
 * - Microsoft Graph v1.0 as the signed-in account: GET /me (User.Read); onlineMeetings create, update, delete; the meeting's recordings
 *   (list, get, content: 200 with the video's bytes as documented; a redirect only when a test asks for it); the
 *   account's OneDrive (AP-MEET-08): Teams saves each recording there as "<title>-<UTC start>-Meeting Recording.mp4" in a
 *   recordings folder whose name depends on the account's language (`drive.folder`), reached as the special folder
 *   `recordings`, by its name, or by a search of the drive; a file's content is a redirect to a pre-authenticated
 *   SharePoint address. Calls need a valid bearer token with the scope. The addresses are never fetched by the API; the
 *   browser suite has them answered by GET /__fake/media, which serves a made-up video with byte ranges, as a download,
 *   while its link is valid (POST /__fake/expire-links ends them).
 *   Meetings keep `lobbyBypassSettings.scope`, `allowedPresenters` (AP-MEET-06) and `recordAutomatically` (AP-REBUILD-01); a value Graph does not know is 400.
 * - Graph sendMail (AP-MAIL-02): needs Mail.Send (403 ErrorAccessDenied otherwise), sends as the signed-in account and
 *   answers 202 with no body. Nothing is delivered: the message is recorded for tests (`emails`, GET /__fake/emails).
 *
 * Tests drive it in process (`startFakeMicrosoft`); e2e/run.sh runs it as a server (fake-microsoft-server.ts) and the
 * browser suite uses its /__fake/* control endpoints. Everything it issues is random and synthetic.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

const GRAPH = 'https://graph.microsoft.com/';
export const MS_SCOPES = { meetings: 'OnlineMeetings.ReadWrite', recordings: 'OnlineMeetingRecording.Read.All', files: 'Files.Read', user: 'User.Read', mail: 'Mail.Send' } as const;
/** Where the fake's pre-authenticated links point (never fetched by AcademiaPath, never a real tenant). */
export const MEDIA_ORIGIN = 'https://ap-fake-tenant-my.sharepoint.com';
/** 60 made-up seconds of a test pattern (WebM: the tests' Chromium has no MP4 codecs). */
const VIDEO = readFileSync(new URL('./fake-recording.webm', import.meta.url));

export type FakeMsEndpoint =
  | 'token'
  | 'refresh'
  | 'me'
  | 'meetings.create'
  | 'meetings.update'
  | 'meetings.delete'
  | 'recordings.list'
  | 'recordings.get'
  | 'recordings.content'
  | 'drive.special'
  | 'drive.list'
  | 'drive.search'
  | 'drive.content'
  | 'mail.send';
/** A message sendMail accepted, as the fake recorded it (never delivered). */
export type FakeMsEmail = { from: string; to: string[]; bcc: string[]; cc: string[]; subject: string; contentType: string; content: string; saveToSentItems: unknown };
export type FakeMsFailure = { status: number; body?: unknown } | 'hang';
type Grant = { redirectUri: string; challenge: string; requested: string[]; scopes: string[]; email: string; mailbox: boolean; oid: string; tid: string; used: boolean };
type Meeting = { id: string; owner: string; subject: string; startDateTime: string; endDateTime: string; joinWebUrl: string; deleted: boolean; lobbyScope: string; allowedPresenters: string; recordAutomatically: boolean };
type Recording = { id: string; meetingId: string; createdDateTime: string; endDateTime: string; content: 'redirect' | 'elsewhere' | 'bytes' };
type DriveFile = { id: string; owner: string; name: string; createdDateTime: string; mimeType: string; durationMs: number | null; inFolder: boolean };

export type FakeMicrosoftOptions = {
  clientId: string;
  clientSecret: string;
  tenantId: string;
  redirectUris: string[];
  now?: () => Date;
  accessTokenSeconds?: number;
  port?: number;
};

const LOBBY_SCOPES = ['organizer', 'organization', 'organizationAndFederated', 'everyone', 'invited', 'organizationExcludingGuests'];
const ALLOWED_PRESENTERS = ['everyone', 'organization', 'roleIsPresenter', 'organizer'];

const b64url = (value: Buffer | string) => Buffer.from(value).toString('base64url');
const random = (bytes = 24) => randomBytes(bytes).toString('base64url');
const html = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function startFakeMicrosoft(options: FakeMicrosoftOptions) {
  const now = options.now ?? (() => new Date());
  const lifetime = options.accessTokenSeconds ?? 3599;
  const grants = new Map<string, Grant>();
  const refreshTokens = new Map<string, { requested: string[]; scopes: string[]; oid: string; revoked: boolean }>();
  const accessTokens = new Map<string, { scopes: string[]; oid: string; expiresAt: number; revoked: boolean }>();
  const meetings = new Map<string, Meeting>();
  /** Every accepted update: the meeting and the fields it sent. */
  const updates: Array<{ id: string; fields: string[] }> = [];
  const recordings: Recording[] = [];
  const files: DriveFile[] = [];
  /** The recordings folder's name, and whether OneDrive knows it as the special folder. */
  const drive = { folder: 'Recordings', special: true, hidden: false };
  /** The pre-authenticated links given out, and whether they still work. */
  const links = new Map<string, { fileId: string; valid: boolean }>();
  const emails: FakeMsEmail[] = [];
  /** Each signed-in account's sign-in name, by object id (sendMail sends as it), and whether it has a mailbox. */
  const accounts = new Map<string, string>();
  const mailboxes = new Set<string>();
  const failures = new Map<FakeMsEndpoint, FakeMsFailure[]>();
  const calls: Array<{ method: string; path: string; endpoint: FakeMsEndpoint | 'authorize' | 'control' | 'other' }> = [];
  const secrets = new Set<string>();
  /**
   * What the consent page grants; tests change it (another account, another tenant, unticked scopes, an account without
   * a mailbox: no `email` claim, no `mail` in Graph).
   */
  const consent: { email: string; mailbox: boolean; oid: string; tenantId: string; grantedScopes: string[] | null } = {
    email: 'teams.organizer@academiapath.example',
    mailbox: true,
    oid: randomUUID(),
    tenantId: options.tenantId,
    grantedScopes: null,
  };

  const json = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
  };
  const graphError = (response: ServerResponse, status: number, code: string, message: string) => json(response, status, { error: { code, message, innerError: { 'request-id': randomUUID() } } });
  const injected = (endpoint: FakeMsEndpoint, response: ServerResponse) => {
    const next = failures.get(endpoint)?.shift();
    if (!next) return false;
    if (next === 'hang') return true;
    json(response, next.status, next.body ?? { error: { code: 'generalException', message: 'Injected failure with a secret detail' } });
    return true;
  };
  /** The token's account and scopes, or null after answering 401. */
  const bearer = (request: IncomingMessage, response: ServerResponse) => {
    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const found = accessTokens.get(token);
    if (!found || found.revoked || found.expiresAt <= now().getTime()) {
      graphError(response, 401, 'InvalidAuthenticationToken', 'Access token has expired or is not yet valid.');
      return null;
    }
    return found;
  };
  const requireScope = (scopes: string[], wanted: string, response: ServerResponse) => {
    if (scopes.some((scope) => scope.toLowerCase() === wanted.toLowerCase())) return true;
    graphError(response, 403, 'Forbidden', 'Insufficient privileges to complete the operation.');
    return false;
  };
  const issueAccess = (oid: string, scopes: string[]) => {
    const token = `eyJ0eXAiOiJKV1QifQ.fake-${random(40)}.sig`;
    secrets.add(token);
    accessTokens.set(token, { oid, scopes, expiresAt: now().getTime() + lifetime * 1000, revoked: false });
    return token;
  };
  const issueRefresh = (oid: string, requested: string[], scopes: string[]) => {
    const token = `0.fake-refresh-${random(48)}`;
    secrets.add(token);
    refreshTokens.set(token, { oid, requested, scopes, revoked: false });
    return token;
  };
  /** The token endpoint gives only what the consent page asked for: anything else was never consented to. */
  const consented = (form: URLSearchParams, requested: string[]) => (form.get('scope') ?? '').split(' ').every((scope) => !scope || requested.includes(scope));
  const NOT_CONSENTED = { error: 'invalid_grant', error_description: 'AADSTS65001: The user or administrator has not consented to use the application.' };
  const idToken = (grant: Pick<Grant, 'email' | 'mailbox' | 'oid' | 'scopes' | 'tid'>) => {
    const iat = Math.floor(now().getTime() / 1000);
    const payload = {
      aud: options.clientId,
      iss: `https://login.microsoftonline.com/${grant.tid}/v2.0`,
      iat,
      nbf: iat,
      exp: iat + 3600,
      sub: createHash('sha256').update(`${options.clientId}:${grant.oid}`).digest('base64url'),
      tid: grant.tid,
      ver: '2.0',
      ...(grant.scopes.includes('email') && grant.mailbox ? { email: grant.email } : {}),
      ...(grant.scopes.includes('profile') ? { oid: grant.oid, preferred_username: grant.email, name: 'Teams Organizer' } : {}),
    };
    const token = `${b64url(JSON.stringify({ alg: 'RS256', kid: 'fake', typ: 'JWT' }))}.${b64url(JSON.stringify(payload))}.${b64url('fake-signature')}`;
    secrets.add(token);
    return token;
  };
  /** Granted scopes as Microsoft reports them: Graph permissions with the resource prefix, OIDC scopes as they are. */
  const reported = (scopes: string[]) => scopes.filter((scope) => scope !== 'offline_access').map((scope) => (['openid', 'email', 'profile'].includes(scope) ? scope : `${GRAPH}${scope}`)).join(' ');

  function authorize(tenant: string, url: URL, response: ServerResponse) {
    const q = url.searchParams;
    const problem = (text: string) => {
      response.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><title>Error</title><h1>${html(text)}</h1>`);
    };
    if (tenant !== options.tenantId) return problem('AADSTS90002: Tenant not found.');
    if (q.get('client_id') !== options.clientId) return problem('AADSTS700016: Application not found in the directory.');
    const redirectUri = q.get('redirect_uri') ?? '';
    if (!options.redirectUris.includes(redirectUri)) return problem('AADSTS50011: The redirect URI does not match.');
    if (q.get('response_type') !== 'code') return problem('AADSTS900144: response_type is required.');
    const challenge = q.get('code_challenge') ?? '';
    if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return problem('AADSTS501491: PKCE S256 required by this fake.');
    const requested = (q.get('scope') ?? '').split(' ').filter(Boolean);
    if (!requested.includes('openid')) return problem('AADSTS900144: openid is required by this fake.');
    const state = q.get('state') ?? '';
    const code = `0.fake-code-${random(30)}`;
    secrets.add(code);
    const scopes = consent.grantedScopes ?? requested;
    grants.set(code, { redirectUri, challenge, requested, scopes, email: consent.email, mailbox: consent.mailbox, oid: consent.oid, tid: consent.tenantId, used: false });
    accounts.set(consent.oid, consent.email);
    if (consent.mailbox) mailboxes.add(consent.oid);
    else mailboxes.delete(consent.oid);
    const allow = new URL(redirectUri);
    allow.searchParams.set('code', code);
    allow.searchParams.set('state', state);
    allow.searchParams.set('session_state', randomUUID());
    const deny = new URL(redirectUri);
    deny.searchParams.set('error', 'access_denied');
    deny.searchParams.set('error_description', 'AADSTS65004: User declined to consent.');
    deny.searchParams.set('state', state);
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fake Microsoft sign-in</title></head><body>` +
        `<h1>Fake Microsoft</h1><p>Signed in as <strong>${html(consent.email)}</strong>.</p><p>AcademiaPath wants to:</p>` +
        `<ul>${requested.map((scope) => `<li>${html(scope)}</li>`).join('')}</ul>` +
        `<p><a id="allow" href="${html(allow.toString())}">Accept</a> <a id="deny" href="${html(deny.toString())}">Cancel</a></p></body></html>`,
    );
  }

  async function token(tenant: string, request: IncomingMessage, response: ServerResponse, entry: (typeof calls)[number]) {
    const form = new URLSearchParams(await readBody(request));
    const grantType = form.get('grant_type');
    if (grantType === 'refresh_token') entry.endpoint = 'refresh';
    if (injected(grantType === 'refresh_token' ? 'refresh' : 'token', response)) return;
    if (tenant !== options.tenantId) return json(response, 400, { error: 'invalid_request', error_description: 'AADSTS90002: Tenant not found.' });
    const secret = form.get('client_secret');
    if (secret) secrets.add(secret);
    if (form.get('client_id') !== options.clientId || secret !== options.clientSecret) return json(response, 401, { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.' });
    if (grantType === 'authorization_code') {
      const code = form.get('code') ?? '';
      const verifier = form.get('code_verifier') ?? '';
      if (verifier) secrets.add(verifier);
      const grant = grants.get(code);
      if (!grant || grant.used) return json(response, 400, { error: 'invalid_grant', error_description: 'AADSTS70008: The provided authorization code has expired or was already used.' });
      grant.used = true;
      if (form.get('redirect_uri') !== grant.redirectUri) return json(response, 400, { error: 'invalid_grant', error_description: 'AADSTS50011: redirect_uri mismatch.' });
      if (createHash('sha256').update(verifier).digest('base64url') !== grant.challenge) return json(response, 400, { error: 'invalid_grant', error_description: 'AADSTS501481: The code verifier does not match.' });
      if (!consented(form, grant.requested)) return json(response, 400, NOT_CONSENTED);
      const refreshToken = grant.scopes.includes('offline_access') ? issueRefresh(grant.oid, grant.requested, grant.scopes) : null;
      return json(response, 200, {
        token_type: 'Bearer',
        scope: reported(grant.scopes),
        expires_in: lifetime,
        ext_expires_in: lifetime,
        access_token: issueAccess(grant.oid, grant.scopes),
        ...(refreshToken ? { refresh_token: refreshToken } : {}),
        id_token: idToken(grant),
      });
    }
    if (grantType === 'refresh_token') {
      const old = form.get('refresh_token') ?? '';
      const found = refreshTokens.get(old);
      if (!found || found.revoked) return json(response, 400, { error: 'invalid_grant', error_description: 'AADSTS700082: The refresh token has expired or been revoked.' });
      if (!consented(form, found.requested)) return json(response, 400, NOT_CONSENTED);
      return json(response, 200, { token_type: 'Bearer', scope: reported(found.scopes), expires_in: lifetime, access_token: issueAccess(found.oid, found.scopes), refresh_token: issueRefresh(found.oid, found.requested, found.scopes) });
    }
    return json(response, 400, { error: 'unsupported_grant_type' });
  }

  const meetingView = (meeting: Meeting) => ({
    id: meeting.id,
    subject: meeting.subject,
    startDateTime: meeting.startDateTime,
    endDateTime: meeting.endDateTime,
    joinWebUrl: meeting.joinWebUrl,
    lobbyBypassSettings: { scope: meeting.lobbyScope, isDialInBypassEnabled: false },
    allowedPresenters: meeting.allowedPresenters,
    recordAutomatically: meeting.recordAutomatically,
    creationDateTime: now().toISOString(),
    participants: { organizer: { identity: { user: { id: meeting.owner } } } },
  });
  /** The meeting options of a create or update body that are given; null when a value is not one of Graph's. */
  const optionsOf = (body: Record<string, unknown>): Partial<Pick<Meeting, 'lobbyScope' | 'allowedPresenters' | 'recordAutomatically'>> | null => {
    const scope = (body.lobbyBypassSettings as { scope?: unknown } | undefined)?.scope;
    const presenters = body.allowedPresenters;
    if (scope !== undefined && !LOBBY_SCOPES.includes(scope as string)) return null;
    if (presenters !== undefined && !ALLOWED_PRESENTERS.includes(presenters as string)) return null;
    const record = body.recordAutomatically;
    if (record !== undefined && typeof record !== 'boolean') return null;
    return { ...(scope !== undefined ? { lobbyScope: scope as string } : {}), ...(presenters !== undefined ? { allowedPresenters: presenters as string } : {}), ...(record !== undefined ? { recordAutomatically: record } : {}) };
  };
  const ownMeeting = (id: string, oid: string) => {
    const meeting = meetings.get(id);
    return meeting && !meeting.deleted && meeting.owner === oid ? meeting : null;
  };
  /** A short-lived pre-authenticated download address, as SharePoint gives them. */
  const media = (fileId: string) => {
    const token = random(32);
    links.set(token, { fileId, valid: true });
    secrets.add(token);
    return `${MEDIA_ORIGIN}/personal/teams_organizer/_layouts/15/download.aspx?UniqueId=${encodeURIComponent(fileId)}&Translate=false&tempauth=${token}`;
  };
  const expireLinks = () => {
    const valid = [...links.values()].filter((link) => link.valid);
    for (const link of valid) link.valid = false;
    return valid.length;
  };

  async function graph(method: string, segments: string[], url: URL, request: IncomingMessage, response: ServerResponse, entry: (typeof calls)[number]) {
    const who = bearer(request, response);
    if (!who) return;
    if (segments.length === 1 && segments[0] === 'me' && method === 'GET') {
      entry.endpoint = 'me';
      if (injected('me', response)) return;
      if (!requireScope(who.scopes, MS_SCOPES.user, response)) return;
      const userPrincipalName = accounts.get(who.oid) ?? null;
      const user: Record<string, unknown> = { id: who.oid, displayName: 'Teams Organizer', mail: mailboxes.has(who.oid) ? userPrincipalName : null, userPrincipalName };
      const select = url.searchParams.get('$select')?.split(',') ?? Object.keys(user);
      return json(response, 200, { '@odata.context': `${GRAPH}v1.0/$metadata#users/$entity`, ...Object.fromEntries(select.map((name) => [name, user[name] ?? null])) });
    }
    // /me/onlineMeetings[/{id}[/recordings[/{rid}[/content]]]]
    if (segments[0] === 'me' && segments[1] === 'onlineMeetings') {
      const id = segments[2] ? decodeURIComponent(segments[2]) : null;
      if (!id && method === 'POST') {
        entry.endpoint = 'meetings.create';
        if (injected('meetings.create', response)) return;
        if (!requireScope(who.scopes, MS_SCOPES.meetings, response)) return;
        const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
        if (typeof body.startDateTime !== 'string' || typeof body.endDateTime !== 'string') return graphError(response, 400, 'BadRequest', 'Missing times.');
        const given = optionsOf(body);
        if (!given) return graphError(response, 400, 'BadRequest', 'Unknown meeting option.');
        const meetingId = `MSo${random(60)}`;
        const meeting: Meeting = {
          id: meetingId,
          owner: who.oid,
          subject: String(body.subject ?? ''),
          startDateTime: body.startDateTime,
          endDateTime: body.endDateTime,
          joinWebUrl: `https://teams.microsoft.com/l/meetup-join/19%3ameeting_${random(24)}%40thread.v2/0?context=%7b%22Tid%22%3a%22${options.tenantId}%22%7d`,
          deleted: false,
          // What a tenant's usual policy gives a meeting created without options.
          lobbyScope: 'organization',
          allowedPresenters: 'everyone',
          recordAutomatically: false,
          ...given,
        };
        meetings.set(meetingId, meeting);
        return json(response, 201, meetingView(meeting));
      }
      if (id && segments.length === 3 && (method === 'PATCH' || method === 'DELETE')) {
        entry.endpoint = method === 'PATCH' ? 'meetings.update' : 'meetings.delete';
        if (injected(entry.endpoint, response)) return;
        if (!requireScope(who.scopes, MS_SCOPES.meetings, response)) return;
        const meeting = ownMeeting(id, who.oid);
        if (!meeting) return graphError(response, 404, 'NotFound', 'The meeting was not found.');
        if (method === 'DELETE') {
          meeting.deleted = true;
          response.writeHead(204);
          return response.end();
        }
        const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
        const given = optionsOf(body);
        if (!given) return graphError(response, 400, 'BadRequest', 'Unknown meeting option.');
        updates.push({ id, fields: Object.keys(body).sort() });
        Object.assign(meeting, given);
        if (typeof body.subject === 'string') meeting.subject = body.subject;
        if (typeof body.startDateTime === 'string') meeting.startDateTime = body.startDateTime;
        if (typeof body.endDateTime === 'string') meeting.endDateTime = body.endDateTime;
        return json(response, 200, meetingView(meeting));
      }
      if (id && segments[3] === 'recordings' && method === 'GET') {
        const recordingId = segments[4] ? decodeURIComponent(segments[4]) : null;
        entry.endpoint = !recordingId ? 'recordings.list' : segments[5] === 'content' ? 'recordings.content' : 'recordings.get';
        if (injected(entry.endpoint, response)) return;
        if (!requireScope(who.scopes, MS_SCOPES.recordings, response)) return;
        const meeting = ownMeeting(id, who.oid) ?? (meetings.get(id)?.owner === who.oid ? meetings.get(id)! : null);
        if (!meeting) return graphError(response, 404, 'NotFound', 'The meeting was not found.');
        const own = recordings.filter((recording) => recording.meetingId === id);
        const view = (recording: Recording) => ({
          id: recording.id,
          meetingId: recording.meetingId,
          createdDateTime: recording.createdDateTime,
          endDateTime: recording.endDateTime,
          recordingContentUrl: `${GRAPH}v1.0/me/onlineMeetings/${encodeURIComponent(id)}/recordings/${encodeURIComponent(recording.id)}/content`,
          meetingOrganizer: { user: { id: meeting.owner } },
        });
        if (!recordingId) return json(response, 200, { '@odata.context': 'fake', value: own.map(view) });
        const recording = own.find((item) => item.id === recordingId);
        if (!recording) return graphError(response, 404, 'NotFound', 'The recording was not found.');
        if (entry.endpoint === 'recordings.get') return json(response, 200, view(recording));
        if (recording.content !== 'bytes') {
          response.writeHead(302, { location: recording.content === 'elsewhere' ? 'https://files.example/recording.mp4' : media(recording.id) });
          return response.end();
        }
        response.writeHead(200, { 'content-type': 'video/mp4' });
        return response.end(randomBytes(4096));
      }
    }
    // /me/sendMail
    if (segments[0] === 'me' && segments[1] === 'sendMail' && segments.length === 2 && method === 'POST') {
      entry.endpoint = 'mail.send';
      if (injected('mail.send', response)) return;
      if (!who.scopes.some((scope) => scope.toLowerCase() === MS_SCOPES.mail.toLowerCase())) return graphError(response, 403, 'ErrorAccessDenied', 'Access is denied. Check credentials and try again.');
      let body: Record<string, any>;
      try {
        body = JSON.parse(await readBody(request)) as Record<string, any>;
      } catch {
        return graphError(response, 400, 'ErrorInvalidRequest', 'Cannot read the request body.');
      }
      const message = body.message as Record<string, any> | undefined;
      const addresses = (list: unknown) => (Array.isArray(list) ? list.map((item) => item?.emailAddress?.address) : []);
      const to = addresses(message?.toRecipients);
      const bcc = addresses(message?.bccRecipients);
      const cc = addresses(message?.ccRecipients);
      const all = [...to, ...bcc, ...cc];
      if (!message || typeof message.subject !== 'string' || !['HTML', 'Text'].includes(message.body?.contentType) || typeof message.body?.content !== 'string') {
        return graphError(response, 400, 'ErrorInvalidRequest', 'The message is not valid.');
      }
      if (!all.length || all.some((address) => typeof address !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(address))) return graphError(response, 400, 'ErrorInvalidRecipients', 'At least one recipient is not valid.');
      if (all.length > 500) return graphError(response, 400, 'ErrorTooManyRecipients', 'Too many recipients.');
      emails.push({ from: accounts.get(who.oid) ?? '', to, bcc, cc, subject: message.subject, contentType: message.body.contentType, content: message.body.content, saveToSentItems: body.saveToSentItems });
      response.writeHead(202);
      return response.end();
    }
    // /me/drive/special/recordings/children, /me/drive/root:/{folder}:/children, /me/drive/root/search(q='…'), /me/drive/items/{id}/content
    if (segments[0] === 'me' && segments[1] === 'drive' && method === 'GET') {
      const own = drive.hidden ? [] : files.filter((file) => file.owner === who.oid);
      const listing = (found: DriveFile[]) =>
        json(response, 200, {
          value: found.map((file) => ({ id: file.id, name: file.name, createdDateTime: file.createdDateTime, file: { mimeType: file.mimeType }, ...(file.durationMs === null ? {} : { video: { duration: file.durationMs } }) })),
        });
      const special = segments[2] === 'special' && segments[3] === 'recordings' && segments[4] === 'children';
      const byName = segments[2] === 'root:' && segments[4] === 'children' ? decodeURIComponent(segments[3]!).replace(/:$/, '') : null;
      const search = segments[2] === 'root' ? /^search\(q='(.*)'\)$/.exec(decodeURIComponent(segments[3] ?? ''))?.[1] : undefined;
      if (special || byName !== null || search !== undefined) {
        entry.endpoint = special ? 'drive.special' : byName !== null ? 'drive.list' : 'drive.search';
        if (injected(entry.endpoint, response)) return;
        if (!requireScope(who.scopes, MS_SCOPES.files, response)) return;
        if (search !== undefined) return listing(own.filter((file) => file.name.toLowerCase().includes(search.toLowerCase())));
        // The folder exists once Teams saved something in it.
        const exists = own.some((file) => file.inFolder) && (special ? drive.special : byName === drive.folder);
        return exists ? listing(own.filter((file) => file.inFolder)) : graphError(response, 404, 'itemNotFound', 'The resource could not be found.');
      }
      if (segments[2] === 'items' && segments[3] && segments[4] === 'content') {
        entry.endpoint = 'drive.content';
        if (injected('drive.content', response)) return;
        if (!requireScope(who.scopes, MS_SCOPES.files, response)) return;
        const file = own.find((item) => item.id === decodeURIComponent(segments[3]!));
        if (!file) return graphError(response, 404, 'itemNotFound', 'The resource could not be found.');
        response.writeHead(302, { location: media(file.id) });
        return response.end();
      }
    }
    void url;
    return graphError(response, 404, 'NotFound', 'Unknown fake Graph path.');
  }

  // ---- Control (tests and the browser suite) ----

  /**
   * A recording of a meeting and, as Teams does, its file in the organizer's OneDrive (`file: null`: not there; its values
   * replace what Teams would give, for example a renamed file).
   */
  function addRecording(meetingId: string, values: { createdAt: Date; endAt: Date; content?: 'redirect' | 'elsewhere' | 'bytes'; file?: Partial<NewFile> | null }): string {
    const id = `VjEj${random(48)}`;
    recordings.push({ id, meetingId, createdDateTime: values.createdAt.toISOString(), endDateTime: values.endAt.toISOString(), content: values.content ?? 'bytes' });
    const meeting = meetings.get(meetingId);
    if (values.file !== null) {
      // As seen in a real OneDrive: named with the start in the account's own time zone (here UTC-5), made as it starts.
      const stamp = new Date(values.createdAt.getTime() - 5 * 60 * 60_000).toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
      addFile({
        name: `${meeting?.subject ?? ''}-${stamp}-Meeting Recording.mp4`,
        createdAt: new Date(values.createdAt.getTime() + 5_000),
        durationMs: values.endAt.getTime() - values.createdAt.getTime() - 4_000,
        owner: meeting?.owner,
        ...values.file,
      });
    }
    return id;
  }
  type NewFile = { name: string; createdAt: Date; owner?: string; mimeType?: string; durationMs?: number | null; inFolder?: boolean };
  function addFile(values: NewFile): string {
    const id = `01${random(18)}`;
    files.push({ id, owner: values.owner ?? consent.oid, name: values.name, createdDateTime: values.createdAt.toISOString(), mimeType: values.mimeType ?? 'video/mp4', durationMs: values.durationMs ?? null, inFolder: values.inFolder ?? true });
    return id;
  }

  /** What SharePoint does with a pre-authenticated link: the file, in full or the asked range, marked as a download. */
  function serveMedia(url: URL, request: IncomingMessage, response: ServerResponse) {
    const link = links.get(url.searchParams.get('tempauth') ?? '');
    if (!link?.valid) return json(response, 401, { error: { code: 'unauthenticated', message: 'The link has expired.' } });
    const headers = { 'content-type': 'video/webm', 'content-disposition': 'attachment; filename="recording.mp4"', 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=0' };
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    if (!range) {
      response.writeHead(200, { ...headers, 'content-length': VIDEO.length });
      return response.end(VIDEO);
    }
    const from = Number(range[1]);
    const to = Math.min(range[2] ? Number(range[2]) : VIDEO.length - 1, VIDEO.length - 1);
    if (from > to) {
      response.writeHead(416, { 'content-range': `bytes */${VIDEO.length}` });
      return response.end();
    }
    response.writeHead(206, { ...headers, 'content-length': to - from + 1, 'content-range': `bytes ${from}-${to}/${VIDEO.length}` });
    return response.end(VIDEO.subarray(from, to + 1));
  }

  async function control(url: URL, request: IncomingMessage, response: ServerResponse) {
    // Which account signs in on the consent page from now on.
    if (url.pathname === '/__fake/consent' && request.method === 'POST') return json(response, 200, Object.assign(consent, JSON.parse(await readBody(request))));
    // The next request to that endpoint fails with that status (the browser suite's "Teams is not working" case).
    if (url.pathname === '/__fake/fail' && request.method === 'POST') {
      const { endpoint, status } = JSON.parse(await readBody(request)) as { endpoint: FakeMsEndpoint; status: number };
      failures.set(endpoint, [...(failures.get(endpoint) ?? []), { status }]);
      return json(response, 200, { endpoint, status });
    }
    if (url.pathname === '/__fake/meetings' && request.method === 'GET') return json(response, 200, { meetings: [...meetings.values()] });
    if (url.pathname === '/__fake/calls' && request.method === 'GET') return json(response, 200, { calls });
    if (url.pathname === '/__fake/emails' && request.method === 'GET') return json(response, 200, { emails: emails.map(({ content: _content, ...email }) => email) });
    if (url.pathname === '/__fake/recording' && request.method === 'POST') {
      const body = JSON.parse(await readBody(request)) as { meetingId: string; createdAt: string; endAt: string; withoutFile?: boolean };
      if (!meetings.has(body.meetingId)) return json(response, 404, { error: 'unknown meeting' });
      return json(response, 200, { id: addRecording(body.meetingId, { createdAt: new Date(body.createdAt), endAt: new Date(body.endAt), ...(body.withoutFile ? { file: null } : {}) }) });
    }
    if (url.pathname === '/__fake/drive' && request.method === 'POST') return json(response, 200, Object.assign(drive, JSON.parse(await readBody(request))));
    if (url.pathname === '/__fake/hide-files' && request.method === 'POST') {
      drive.hidden = (JSON.parse(await readBody(request)) as { hidden: boolean }).hidden;
      return json(response, 200, { hidden: drive.hidden ? files.length : 0 });
    }
    if (url.pathname === '/__fake/media' && request.method === 'GET') return serveMedia(url, request, response);
    if (url.pathname === '/__fake/expire-links' && request.method === 'POST') return json(response, 200, { expired: expireLinks() });
    return json(response, 404, { error: 'unknown control endpoint' });
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fake.invalid');
    const method = request.method ?? 'GET';
    const segments = url.pathname.split('/').filter(Boolean);
    const login = segments.length === 4 && segments[1] === 'oauth2' && segments[2] === 'v2.0' ? segments[3] : null;
    const entry: (typeof calls)[number] = { method, path: url.pathname, endpoint: login === 'authorize' ? 'authorize' : login === 'token' ? 'token' : url.pathname.startsWith('/__fake/') ? 'control' : 'other' };
    calls.push(entry);
    const run = async () => {
      if (login === 'authorize' && method === 'GET') return authorize(segments[0]!, url, response);
      if (login === 'token' && method === 'POST') return token(segments[0]!, request, response, entry);
      if (segments[0] === 'v1.0') return graph(method, segments.slice(1), url, request, response, entry);
      if (entry.endpoint === 'control') return control(url, request, response);
      return json(response, 404, { error: 'not found' });
    };
    run().catch(() => json(response, 500, { error: { code: 'generalException', message: 'Fake server error.' } }));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    baseUrl,
    calls,
    consent,
    meetings,
    updates,
    recordings,
    files,
    drive,
    links,
    addFile,
    emails,
    secrets,
    count: (endpoint: FakeMsEndpoint | 'authorize') => calls.filter((call) => call.endpoint === endpoint).length,
    failNext: (endpoint: FakeMsEndpoint, how: FakeMsFailure) => failures.set(endpoint, [...(failures.get(endpoint) ?? []), how]),
    /** Opens the consent page of an authorization URL and returns where "Accept" (or "Cancel") sends the browser. */
    async decide(authorizationUrl: string, decision: 'allow' | 'deny' = 'allow'): Promise<URL> {
      const page = await fetch(authorizationUrl);
      const text = await page.text();
      if (page.status !== 200) throw new Error(`The fake consent page refused the request: ${text}`);
      const href = new RegExp(`id="${decision}" href="([^"]+)"`).exec(text)?.[1];
      if (!href) throw new Error('No consent link');
      return new URL(href.replaceAll('&#38;', '&'));
    },
    /** The account withdrew consent: every token stops working; refresh gives invalid_grant. */
    revokeAll() {
      for (const grant of refreshTokens.values()) grant.revoked = true;
      for (const entry of accessTokens.values()) entry.revoked = true;
    },
    expireAccessTokens() {
      for (const entry of accessTokens.values()) entry.expiresAt = 0;
    },
    addRecording,
    reset() {
      calls.length = 0;
      emails.length = 0;
      failures.clear();
      consent.grantedScopes = null;
      consent.tenantId = options.tenantId;
      consent.mailbox = true;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export type FakeMicrosoft = Awaited<ReturnType<typeof startFakeMicrosoft>>;
