/**
 * AP-OPS-04: operational visibility. Liveness (/health) never touches the database; readiness (/ready) runs a cached,
 * time-limited SELECT 1 and reports the build SHA without exposing any error detail. Every response carries an
 * X-Request-Id (accepted, derived from Cloud Run's trace headers, or generated) that is also on every request log line;
 * log lines carry Cloud Logging's `severity`, keep the existing redaction, and link to traces when a project is set.
 * Crash handlers log at CRITICAL and exit non-zero (checked in a child process).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { createDatabase } from '../../src/db/client.js';
import { LOG_REDACT_PATHS, requestIdOf, severityOf, traceContextOf } from '../../src/http/observability.js';
import { testServerUrl } from '../helpers/database.js';

const ORIGIN = 'http://localhost:3000';
const SHA = 'a'.repeat(8) + '0123456789abcdef0123456789abcdef';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN = '00f067aa0ba902b7';
type LogLine = Record<string, unknown> & { level: number; severity?: string; msg?: string; reqId?: string };

/** A database pool that can never connect (nothing listens on port 1): every query fails. */
const unreachable = () => createDatabase('postgresql://readiness@127.0.0.1:1/none');

function makeApp(options: {
  env?: Record<string, string>;
  database?: ReturnType<typeof createDatabase>;
  readiness?: Parameters<typeof buildApp>[0]['readiness'];
  clock?: () => Date;
  lines?: LogLine[];
}) {
  const database = options.database ?? unreachable();
  const app = buildApp({
    config: loadConfig({ NODE_ENV: 'test', APP_ORIGINS: ORIGIN, ...options.env }),
    database: database.db,
    ...(options.readiness ? { readiness: options.readiness } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.lines ? { logger: { level: 'info', stream: { write: (line: string) => void options.lines!.push(JSON.parse(line) as LogLine) } } } : {}),
  });
  return { app, close: async () => (await app.close(), await database.pool.end()) };
}

describe('observability helpers (unit)', () => {
  it('maps every pino level to the Cloud Logging severity', () => {
    const expected = { trace: 'DEBUG', debug: 'DEBUG', info: 'INFO', warn: 'WARNING', error: 'ERROR', fatal: 'CRITICAL' };
    for (const [label, severity] of Object.entries(expected)) assert.equal(severityOf(label), severity, label);
    assert.equal(severityOf('unknown-level'), 'DEFAULT');
  });

  it('reads the W3C traceparent and the Cloud Run X-Cloud-Trace-Context, preferring traceparent', () => {
    assert.deepEqual(traceContextOf({ traceparent: `00-${TRACE}-${SPAN}-01` }), { traceId: TRACE, spanId: SPAN, sampled: true });
    assert.deepEqual(traceContextOf({ traceparent: `00-${TRACE}-${SPAN}-00` }), { traceId: TRACE, spanId: SPAN, sampled: false });
    // Cloud Run's legacy header: decimal span id (converted to the 16-hex form Cloud Logging expects), o=1 = sampled.
    assert.deepEqual(traceContextOf({ 'x-cloud-trace-context': `${TRACE}/123;o=1` }), { traceId: TRACE, spanId: '000000000000007b', sampled: true });
    assert.deepEqual(traceContextOf({ 'x-cloud-trace-context': TRACE }), { traceId: TRACE, spanId: null, sampled: null });
    assert.equal(traceContextOf({ traceparent: `00-${TRACE}-${SPAN}-01`, 'x-cloud-trace-context': `${'1'.repeat(32)}/1;o=0` })!.traceId, TRACE);
    for (const bad of ['garbage', `00-${'0'.repeat(32)}-${SPAN}-01`, `00-${TRACE}-${'0'.repeat(16)}-01`, `00-${TRACE.toUpperCase()}x-${SPAN}-01`]) {
      assert.equal(traceContextOf({ traceparent: bad }), null, bad);
    }
    assert.equal(traceContextOf({ 'x-cloud-trace-context': 'not-a-trace/1;o=1' }), null);
    assert.equal(traceContextOf({}), null);
  });

  it('accepts a well-formed X-Request-Id, otherwise derives one from the trace, otherwise generates one', () => {
    assert.equal(requestIdOf({ 'x-request-id': 'client-1.req:42_A' }), 'client-1.req:42_A');
    for (const bad of ['', ' ', 'has space', 'line\nbreak', 'x'.repeat(129), 'ñandú', '<script>']) {
      assert.notEqual(requestIdOf({ 'x-request-id': bad }), bad, JSON.stringify(bad));
    }
    assert.equal(requestIdOf({ 'x-request-id': 'bad id', traceparent: `00-${TRACE}-${SPAN}-01` }), TRACE);
    assert.equal(requestIdOf({ 'x-cloud-trace-context': `${TRACE}/7;o=1` }), TRACE);
    const generated = [requestIdOf({}), requestIdOf({})];
    for (const id of generated) assert.match(id, UUID);
    assert.notEqual(generated[0], generated[1]);
  });

  it('validates the build SHA and the Cloud project id from the environment', () => {
    assert.equal(loadConfig({ NODE_ENV: 'test' }).observability.buildSha, null);
    assert.equal(loadConfig({ NODE_ENV: 'test', APP_BUILD_SHA: '' }).observability.buildSha, null);
    assert.equal(loadConfig({ NODE_ENV: 'test', APP_BUILD_SHA: SHA }).observability.buildSha, SHA);
    for (const bad of ['main', 'ABCDEF1', `${SHA}0`, 'abc12', 'abc1234 ']) {
      assert.throws(() => loadConfig({ NODE_ENV: 'test', APP_BUILD_SHA: bad }), /APP_BUILD_SHA/, bad);
    }
    assert.equal(loadConfig({ NODE_ENV: 'test' }).observability.gcpProjectId, null);
    assert.equal(loadConfig({ NODE_ENV: 'test', GOOGLE_CLOUD_PROJECT: 'elearning-514315' }).observability.gcpProjectId, 'elearning-514315');
    for (const bad of ['Elearning', 'a', 'projects/x', 'bad_project_id']) {
      assert.throws(() => loadConfig({ NODE_ENV: 'test', GOOGLE_CLOUD_PROJECT: bad }), /GOOGLE_CLOUD_PROJECT/, bad);
    }
  });
});

describe('liveness and readiness', () => {
  const closers: Array<() => Promise<unknown>> = [];
  after(async () => {
    for (const close of closers) await close();
  });

  it('readiness answers 503 without any error detail when the database cannot be reached; liveness stays 200', async () => {
    const { app, close } = makeApp({ env: { APP_BUILD_SHA: SHA } });
    closers.push(close);
    const res = await app.inject({ method: 'GET', url: '/api/v1/ready' });
    assert.equal(res.statusCode, 503, res.body);
    assert.match(String(res.headers['content-type']), /^application\/json/);
    assert.equal(res.headers['cache-control'], 'no-store');
    const body = res.json();
    assert.deepEqual(Object.keys(body).sort(), ['buildSha', 'checks', 'service', 'status', 'timestamp']);
    assert.deepEqual([body.status, body.service, body.buildSha, body.checks], ['unavailable', 'academiapath-api', SHA, { database: 'unavailable' }]);
    assert.doesNotMatch(res.body, /ECONNREFUSED|127\.0\.0\.1|readiness@|password|error|stack|connect/i, 'no error detail leaks');
    const live = await app.inject({ method: 'GET', url: '/api/v1/health' });
    assert.equal(live.statusCode, 200, 'liveness never depends on the database');
    assert.equal(live.json().status, 'ok');
  });

  it('a database check that hangs is cut off by the timeout (503)', async () => {
    const { app, close } = makeApp({ readiness: { probe: () => new Promise(() => {}), timeoutMs: 50 } });
    closers.push(close);
    const started = Date.now();
    const res = await app.inject({ method: 'GET', url: '/api/v1/ready' });
    assert.equal(res.statusCode, 503);
    assert.ok(Date.now() - started < 2000, 'answered well before any client timeout');
  });

  it('caches the database result for at most 5 seconds (successes and failures) and shares a check in flight', async () => {
    let now = Date.parse('2026-12-02T10:00:00Z');
    let probes = 0;
    let failing = false;
    const { app, close } = makeApp({
      clock: () => new Date(now),
      readiness: {
        probe: async () => {
          probes += 1;
          if (failing) throw new Error('database is down: secret-detail');
        },
      },
    });
    closers.push(close);
    const ready = async () => (await app.inject({ method: 'GET', url: '/api/v1/ready' })).statusCode;
    assert.deepEqual(await Promise.all([ready(), ready(), ready(), ready()]), [200, 200, 200, 200]);
    assert.equal(probes, 1, 'concurrent requests share one check');
    now += 4_999;
    failing = true;
    assert.equal(await ready(), 200, 'still within 5 s: the cached success answers');
    assert.equal(probes, 1);
    now += 1;
    const failed = await app.inject({ method: 'GET', url: '/api/v1/ready' });
    assert.equal(failed.statusCode, 503, 'after 5 s the database is checked again');
    assert.doesNotMatch(failed.body, /secret-detail|database is down/);
    assert.equal(probes, 2);
    failing = false;
    now += 4_999;
    assert.equal(await ready(), 503, 'a failure is cached too, for at most 5 s');
    now += 1;
    assert.equal(await ready(), 200);
    assert.equal(probes, 3);
  });

  it('reports ready with a working database (SELECT 1), with the build SHA', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, async () => {
    const { app, close } = makeApp({ database: createDatabase(testServerUrl), env: { APP_BUILD_SHA: SHA } });
    closers.push(close);
    const res = await app.inject({ method: 'GET', url: '/api/v1/ready' });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual([res.json().status, res.json().checks, res.json().buildSha], ['ready', { database: 'ok' }, SHA]);
    assert.ok(!Number.isNaN(Date.parse(res.json().timestamp)));
  });

  it('reports a null build SHA when the image carries none', async () => {
    const { app, close } = makeApp({ readiness: { probe: async () => {} } });
    closers.push(close);
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/ready' })).json().buildSha, null);
  });

  it('logs the build SHA at startup', async () => {
    const lines: LogLine[] = [];
    const { app, close } = makeApp({ env: { APP_BUILD_SHA: SHA }, lines, readiness: { probe: async () => {} } });
    closers.push(close);
    await app.ready();
    const startup = lines.find((line) => line.buildSha === SHA);
    assert.ok(startup, `no startup line with the build SHA: ${JSON.stringify(lines)}`);
    assert.equal(startup.severity, 'INFO');
  });
});

describe('request correlation and log format', () => {
  const closers: Array<() => Promise<unknown>> = [];
  after(async () => {
    for (const close of closers) await close();
  });

  /** An app with a captured log and two test-only routes: one that logs sensitive fields, one that fails. */
  const logged = async (env: Record<string, string> = {}) => {
    const lines: LogLine[] = [];
    const made = makeApp({ env, lines, readiness: { probe: async () => {} } });
    made.app.get('/api/v1/__test/log', async (request) => {
      request.log.info({ password: 'p4ss', token: 't0k', nested: { passwordHash: 'h4sh', csrfToken: 'c5rf' } }, 'sensitive fields');
      // AP-SEC-06: the web proxy's shared token, wherever request headers end up in a log call.
      request.log.info({ headers: { 'x-ap-proxy-token': 'pr0xy-top' }, upstream: { headers: { 'x-ap-proxy-token': 'pr0xy-nested', 'x-ap-client-ip': '203.0.113.5' } } }, 'proxy headers');
      return { ok: true };
    });
    made.app.get('/api/v1/__test/fail', async () => {
      throw new Error('test failure');
    });
    await made.app.ready();
    closers.push(made.close);
    return { app: made.app, lines, forRequest: (id: string) => lines.filter((line) => line.reqId === id) };
  };

  it('accepts a well-formed X-Request-Id, returns it and puts it on every log line of the request', async () => {
    const { app, forRequest } = await logged();
    const res = await app.inject({ method: 'GET', url: '/api/v1/health', headers: { 'x-request-id': 'client-abc-123' } });
    assert.equal(res.headers['x-request-id'], 'client-abc-123');
    const lines = forRequest('client-abc-123');
    assert.ok(lines.length >= 2, 'incoming request and request completed');
    assert.ok(lines.some((line) => line.msg === 'request completed'));
  });

  it('replaces a malformed X-Request-Id instead of echoing it', async () => {
    const { app } = await logged();
    const res = await app.inject({ method: 'GET', url: '/api/v1/health', headers: { 'x-request-id': 'bad id\twith spaces' } });
    assert.match(String(res.headers['x-request-id']), UUID);
  });

  it('derives the id from traceparent or X-Cloud-Trace-Context, and links log lines to the trace when a project is set', async () => {
    const { app, forRequest } = await logged({ GOOGLE_CLOUD_PROJECT: 'elearning-514315' });
    const res = await app.inject({ method: 'GET', url: '/api/v1/health', headers: { traceparent: `00-${TRACE}-${SPAN}-01` } });
    assert.equal(res.headers['x-request-id'], TRACE);
    const lines = forRequest(TRACE);
    assert.ok(lines.length >= 2);
    for (const line of lines) {
      assert.equal(line['logging.googleapis.com/trace'], `projects/elearning-514315/traces/${TRACE}`);
      assert.equal(line['logging.googleapis.com/spanId'], SPAN);
      assert.equal(line['logging.googleapis.com/trace_sampled'], true);
    }
    const legacy = await app.inject({ method: 'GET', url: '/api/v1/health', headers: { 'x-cloud-trace-context': `${'c'.repeat(32)}/255;o=0`, 'x-request-id': 'kept-id' } });
    assert.equal(legacy.headers['x-request-id'], 'kept-id', 'an incoming X-Request-Id wins over the trace id');
    for (const line of forRequest('kept-id')) {
      assert.equal(line['logging.googleapis.com/trace'], `projects/elearning-514315/traces/${'c'.repeat(32)}`);
      assert.equal(line['logging.googleapis.com/spanId'], '00000000000000ff');
      assert.equal(line['logging.googleapis.com/trace_sampled'], false);
    }
  });

  it('adds no trace field when no project is configured', async () => {
    const { app, forRequest } = await logged();
    await app.inject({ method: 'GET', url: '/api/v1/health', headers: { traceparent: `00-${TRACE}-${SPAN}-01` } });
    const lines = forRequest(TRACE);
    assert.ok(lines.length >= 2);
    for (const line of lines) assert.ok(!('logging.googleapis.com/trace' in line));
  });

  it('generates a unique id when none is given, on every kind of response', async () => {
    const { app, forRequest } = await logged();
    const responses = [
      await app.inject({ method: 'GET', url: '/api/v1/health' }),
      await app.inject({ method: 'GET', url: '/api/v1/health' }),
      await app.inject({ method: 'GET', url: '/api/v1/no-such-route' }),
      await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { origin: 'https://evil.example' } }),
      await app.inject({ method: 'GET', url: '/api/v1/__test/fail' }),
      await app.inject({ method: 'GET', url: '/api/v1/ready' }),
    ];
    assert.deepEqual(responses.map((res) => res.statusCode), [200, 200, 404, 403, 500, 200]);
    const ids = responses.map((res) => String(res.headers['x-request-id']));
    for (const id of ids) assert.match(id, UUID);
    assert.equal(new Set(ids).size, ids.length, 'unique per request');
    assert.ok(forRequest(ids[4]!).some((line) => line.msg === 'Unhandled request error'), 'the error log line carries the request id');
  });

  it('maps levels to severity on every line, keeping msg and the numeric level', async () => {
    const { app, lines } = await logged();
    await app.inject({ method: 'GET', url: '/api/v1/health' });
    await app.inject({ method: 'GET', url: '/api/v1/__test/fail' });
    assert.ok(lines.length > 0);
    for (const line of lines) assert.equal(line.severity, severityOf({ 10: 'trace', 20: 'debug', 30: 'info', 40: 'warn', 50: 'error', 60: 'fatal' }[line.level] ?? ''));
    const info = lines.find((line) => line.msg === 'request completed')!;
    assert.deepEqual([info.level, info.severity], [30, 'INFO']);
    const error = lines.find((line) => line.msg === 'Unhandled request error')!;
    assert.deepEqual([error.level, error.severity], [50, 'ERROR']);
  });

  it('still redacts credentials, cookies and tokens', async () => {
    const { app, lines } = await logged();
    await app.inject({ method: 'GET', url: '/api/v1/__test/log', headers: { cookie: 'ap_session=secret-cookie', authorization: 'Bearer secret-bearer' } });
    const line = lines.find((entry) => entry.msg === 'sensitive fields');
    assert.ok(line);
    assert.equal(line.password, '[REDACTED]');
    assert.equal(line.token, '[REDACTED]');
    assert.deepEqual(line.nested, { passwordHash: '[REDACTED]', csrfToken: '[REDACTED]' });
    const proxy = lines.find((entry) => entry.msg === 'proxy headers') as LogLine & { headers: Record<string, string>; upstream: { headers: Record<string, string> } };
    assert.equal(proxy.headers['x-ap-proxy-token'], '[REDACTED]');
    assert.deepEqual(proxy.upstream.headers, { 'x-ap-proxy-token': '[REDACTED]', 'x-ap-client-ip': '203.0.113.5' }, 'the client address itself is not secret');
    const all = JSON.stringify(lines);
    for (const secret of ['p4ss', 't0k', 'h4sh', 'c5rf', 'secret-cookie', 'secret-bearer', 'pr0xy-top', 'pr0xy-nested']) assert.ok(!all.includes(secret), secret);
  });

  it('AP-SEC-06: the redaction list names the proxy token in request headers', () => {
    assert.ok(LOG_REDACT_PATHS.includes('req.headers["x-ap-proxy-token"]'));
  });
});

describe('crash handlers (child process)', () => {
  const child = fileURLToPath(new URL('../helpers/crash-child.ts', import.meta.url));
  const run = (kind: 'rejection' | 'exception') => spawnSync(process.execPath, ['--import', 'tsx', child, kind], { encoding: 'utf8', timeout: 30_000, cwd: fileURLToPath(new URL('../..', import.meta.url)) });

  for (const [kind, message] of [['rejection', 'boom-rejection'], ['exception', 'boom-exception']] as const) {
    it(`an ${kind === 'rejection' ? 'unhandled rejection' : 'uncaught exception'} is logged at CRITICAL and the process exits non-zero`, () => {
      const result = run(kind);
      assert.equal(result.error, undefined, String(result.error));
      assert.notEqual(result.status, 0, `exit status ${result.status}; stdout ${result.stdout}; stderr ${result.stderr}`);
      assert.equal(result.status, 1);
      const lines = result.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line) as LogLine & { err?: { message?: string; stack?: string } });
      const crash = lines.find((line) => line.err?.message === message);
      assert.ok(crash, `no log line for ${message}: ${result.stdout}`);
      assert.deepEqual([crash.severity, crash.level], ['CRITICAL', 60]);
      assert.match(String(crash.err!.stack), new RegExp(message), 'the stack is kept');
    });
  }
});

