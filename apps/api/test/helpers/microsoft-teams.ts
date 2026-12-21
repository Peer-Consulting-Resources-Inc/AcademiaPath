/**
 * AP-MEET-03: a test world (test/helpers/authz.ts) whose API is configured for both Google Meet (fake-google.ts) and
 * Microsoft Teams (fake-microsoft.ts), with one controllable clock shared by all three, and the API's log lines
 * captured. Synthetic settings only: the client ids, secrets, tenant and token key are random per run.
 */
import { randomUUID } from 'node:crypto';
import { COOKIE, createWorld, WEB_ORIGIN, type Person, type World } from './authz.js';
import { startFakeGoogle, type FakeGoogle } from './fake-google.js';
import { startFakeMicrosoft, type FakeMicrosoft } from './fake-microsoft.js';
import { CLIENT_ID as GOOGLE_CLIENT_ID, newClientSecret, newTokenKey, REDIRECT_URI as GOOGLE_REDIRECT_URI } from './google-meet.js';

export const TEAMS_CALLBACK = '/api/v1/integrations/microsoft-teams/callback';
export const TEAMS_REDIRECT_URI = `${WEB_ORIGIN}${TEAMS_CALLBACK}`;
const MINUTE = 60_000;

export type TeamsWorld = World & {
  google: FakeGoogle;
  ms: FakeMicrosoft;
  clientId: string;
  tenantId: string;
  clock: { now: () => Date; advance: (ms: number) => void; set: (at: Date) => void };
  logs: string[];
  stop: () => Promise<void>;
};

export async function teamsWorld(options: { env?: Record<string, string> } = {}): Promise<TeamsWorld> {
  let current = new Date(Math.floor(Date.now() / MINUTE) * MINUTE);
  const clock = { now: () => current, advance: (ms: number) => void (current = new Date(current.getTime() + ms)), set: (at: Date) => void (current = at) };
  const googleSecret = newClientSecret();
  const msSecret = `Fk8Q~${randomUUID().replaceAll('-', '')}.x_y`;
  const clientId = randomUUID();
  const tenantId = randomUUID();
  const google = await startFakeGoogle({ clientId: GOOGLE_CLIENT_ID, clientSecret: googleSecret, redirectUris: [GOOGLE_REDIRECT_URI], now: clock.now });
  const ms = await startFakeMicrosoft({ clientId, clientSecret: msSecret, tenantId, redirectUris: [TEAMS_REDIRECT_URI], now: clock.now });
  const logs: string[] = [];
  const world = await createWorld({
    clock: clock.now,
    env: {
      GOOGLE_OAUTH_CLIENT_ID: GOOGLE_CLIENT_ID,
      GOOGLE_OAUTH_CLIENT_SECRET: googleSecret,
      MEET_TOKEN_KEY: newTokenKey(),
      GOOGLE_FAKE_BASE_URL: google.baseUrl,
      MICROSOFT_OAUTH_CLIENT_ID: clientId,
      MICROSOFT_OAUTH_CLIENT_SECRET: msSecret,
      MICROSOFT_TENANT_ID: tenantId,
      MICROSOFT_FAKE_BASE_URL: ms.baseUrl,
      ...options.env,
    },
    configure: (config) => {
      if (config.googleMeet) config.googleMeet.timeoutMs = 400;
      if (config.microsoftTeams) config.microsoftTeams.timeoutMs = 400;
    },
    logger: { level: 'info', stream: { write: (line: string) => void logs.push(line) } },
  });
  ms.secrets.add(msSecret);
  return {
    ...world,
    google,
    ms,
    clientId,
    tenantId,
    clock,
    logs,
    stop: async () => {
      await world.close();
      await google.close();
      await ms.close();
    },
  };
}

/** GET of an absolute or path URL on the API as `who` (the browser following a redirect). */
export function visitAs(world: World, who: Person | null, url: URL | string) {
  const target = typeof url === 'string' ? new URL(url, WEB_ORIGIN) : url;
  return world.app.inject({ method: 'GET', url: `${target.pathname}${target.search}`, cookies: who ? { [COOKIE]: world.sessionOf(who).token } : {} });
}

/** Where the Teams callback sent the browser: the result shown on the Integrations page. */
export function teamsResult(res: { statusCode: number; headers: Record<string, unknown> }): string {
  if (res.statusCode !== 302) throw new Error(`The callback answered ${res.statusCode}`);
  const location = new URL(String(res.headers.location), WEB_ORIGIN);
  if (location.pathname !== '/admin/integrations') throw new Error(`Unexpected redirect ${location.pathname}`);
  return location.searchParams.get('microsoftTeams') ?? '';
}

/** The whole Teams connection: start, accept on the fake consent page, return to the callback. */
export async function connectTeams(world: TeamsWorld, who: Person = 'admin'): Promise<string> {
  const { authorizationUrl } = await world.ok<{ authorizationUrl: string }>(who, 'POST', '/integrations/microsoft-teams/connect', 200);
  return teamsResult(await visitAs(world, who, await world.ms.decide(authorizationUrl, 'allow')));
}

/** The whole Google connection (fake Google consent), as in google-meet.ts. */
export async function connectGoogle(world: TeamsWorld, who: Person = 'admin'): Promise<string> {
  const { authorizationUrl } = await world.ok<{ authorizationUrl: string }>(who, 'POST', '/integrations/google-meet/connect', 200);
  const res = await visitAs(world, who, await world.google.decide(authorizationUrl, 'allow'));
  return new URL(String(res.headers.location), WEB_ORIGIN).searchParams.get('googleMeet') ?? '';
}

/** A live online teaching session of course A, `startsInMinutes` from now, lasting `minutes`. */
export async function liveClass(world: TeamsWorld, options: { number: number; startsInMinutes?: number; minutes?: number; status?: 'published' | 'hidden'; joinUrl?: string | null; title?: string }) {
  const start = new Date(world.clock.now().getTime() + (options.startsInMinutes ?? 60) * MINUTE);
  const end = new Date(start.getTime() + (options.minutes ?? 90) * MINUTE);
  return world.ok<{ id: string; title: string; startsAt: string; endsAt: string; session: { joinUrl: string | null; googleMeet: boolean; teamsMeeting: boolean; platform: string | null } }>(
    'instructor',
    'POST',
    `/courses/${world.courses.A.id}/calendar/events`,
    201,
    {
      payload: {
        title: options.title ?? `Clase ${options.number}`,
        allDay: false,
        startsAt: start.toISOString(),
        endsAt: end.toISOString(),
        status: options.status ?? 'published',
        session: { number: options.number, deliveryMode: 'live_online', joinUrl: options.joinUrl ?? null },
      },
    },
  );
}
