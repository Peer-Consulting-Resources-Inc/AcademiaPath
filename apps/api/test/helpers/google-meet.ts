/**
 * AP-MEET-02: a test world (test/helpers/authz.ts) whose API is configured for Google Meet against the fake Google
 * (fake-google.ts), with a controllable clock shared by both, and the API's log lines captured. Synthetic settings
 * only: the client id, secret and token key are random per run.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { AppConfig } from '../../src/config.js';
import { COOKIE, createWorld, WEB_ORIGIN, type Person, type World } from './authz.js';
import { startFakeGoogle, type FakeGoogle } from './fake-google.js';

export const CALLBACK_PATH = '/api/v1/integrations/google-meet/callback';
export const REDIRECT_URI = `${WEB_ORIGIN}${CALLBACK_PATH}`;
export const CLIENT_ID = '123456789012-fakeclient0meet02test.apps.googleusercontent.com';
export const newClientSecret = () => `GOCSPX-${randomBytes(21).toString('base64url')}`;
export const newTokenKey = () => randomBytes(32).toString('hex');
const MINUTE = 60_000;

export type MeetWorld = World & {
  fake: FakeGoogle;
  /** The shared clock: set or advance it. */
  clock: { now: () => Date; advance: (ms: number) => void; set: (at: Date) => void };
  /** Every API log line so far (raw JSON text). */
  logs: string[];
  tokenKey: string;
  stop: () => Promise<void>;
};

export async function meetWorld(options: { env?: Record<string, string>; configure?: (config: AppConfig) => void; accessTokenSeconds?: number } = {}): Promise<MeetWorld> {
  let current = new Date(Math.floor(Date.now() / MINUTE) * MINUTE);
  const clock = { now: () => current, advance: (ms: number) => void (current = new Date(current.getTime() + ms)), set: (at: Date) => void (current = at) };
  const clientSecret = newClientSecret();
  const tokenKey = newTokenKey();
  const fake = await startFakeGoogle({ clientId: CLIENT_ID, clientSecret, redirectUris: [REDIRECT_URI], now: clock.now, ...(options.accessTokenSeconds ? { accessTokenSeconds: options.accessTokenSeconds } : {}) });
  const logs: string[] = [];
  const world = await createWorld({
    clock: clock.now,
    env: { GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET: clientSecret, MEET_TOKEN_KEY: tokenKey, GOOGLE_FAKE_BASE_URL: fake.baseUrl, ...options.env },
    configure: (config) => {
      // Short timeouts keep the "Google does not answer" tests fast.
      if (config.googleMeet) config.googleMeet.timeoutMs = 400;
      options.configure?.(config);
    },
    logger: { level: 'info', stream: { write: (line: string) => void logs.push(line) } },
  });
  return {
    ...world,
    fake,
    clock,
    logs,
    tokenKey,
    stop: async () => {
      await world.close();
      await fake.close();
    },
  };
}

/** GET of an absolute or path URL on the API as `who` (the browser following a redirect). */
export function visit(world: World, who: Person | null, url: URL | string) {
  const target = typeof url === 'string' ? new URL(url, WEB_ORIGIN) : url;
  return world.app.inject({ method: 'GET', url: `${target.pathname}${target.search}`, cookies: who ? { [COOKIE]: world.sessionOf(who).token } : {} });
}

/** Where the callback sent the browser: the result shown on the Integrations page. */
export function callbackResult(res: { statusCode: number; headers: Record<string, unknown> }): string {
  assert.equal(res.statusCode, 302, 'the callback always redirects to the Integrations page');
  const location = new URL(String(res.headers.location), WEB_ORIGIN);
  assert.equal(location.origin + location.pathname, `${WEB_ORIGIN}/admin/integrations`);
  return location.searchParams.get('googleMeet') ?? '';
}

/** The administrator starts the connection and returns the authorization URL. */
export async function startConnect(world: World, who: Person = 'admin'): Promise<string> {
  const body = await world.ok<{ authorizationUrl: string }>(who, 'POST', '/integrations/google-meet/connect', 200);
  return body.authorizationUrl;
}

/** The whole connection: start, allow on the fake consent page, return to the callback. Returns the callback result. */
export async function connect(world: MeetWorld, who: Person = 'admin'): Promise<string> {
  const decided = await world.fake.decide(await startConnect(world, who), 'allow');
  return callbackResult(await visit(world, who, decided));
}

/** A live online teaching session of course A that `startsInMinutes` from the clock's now and lasts `minutes`. */
export async function liveSession(world: MeetWorld, options: { number?: number; startsInMinutes?: number; minutes?: number; status?: 'published' | 'hidden'; joinUrl?: string | null; mode?: 'live_online' | 'presentation' | 'asynchronous' } = {}) {
  const start = new Date(world.clock.now().getTime() + (options.startsInMinutes ?? 60) * MINUTE);
  const end = new Date(start.getTime() + (options.minutes ?? 90) * MINUTE);
  return world.ok<{ id: string; session: { joinUrl: string | null; googleMeet: boolean } }>('instructor', 'POST', `/courses/${world.courses.A.id}/calendar/events`, 201, {
    payload: {
      title: `Clase ${options.number ?? 1}`,
      allDay: false,
      startsAt: start.toISOString(),
      endsAt: end.toISOString(),
      status: options.status ?? 'published',
      session: { number: options.number ?? 1, deliveryMode: options.mode ?? 'live_online', joinUrl: options.joinUrl ?? null },
    },
  });
}

/** Every secret the fake issued or received must be absent from `text`. */
export function assertNoSecrets(fake: FakeGoogle, text: string, where: string) {
  for (const secret of fake.secrets) assert.ok(!text.includes(secret), `${where} contains a Google secret (${secret.slice(0, 6)}…)`);
}
