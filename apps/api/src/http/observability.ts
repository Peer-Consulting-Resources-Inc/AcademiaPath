import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyRequest } from 'fastify';
import { clientAddress } from './client-address.js';

/**
 * AP-OPS-04 operational visibility: log format for Cloud Logging and request correlation.
 *
 * Log lines stay pino JSON (`level` number and `msg` unchanged) and gain `severity`, which Cloud Logging reads as the
 * entry's severity. Every request gets an id, returned as `X-Request-Id` and bound to all of its log lines (`reqId`):
 * a well-formed incoming `X-Request-Id`, else the trace id of Cloud Run's `traceparent` / `X-Cloud-Trace-Context`,
 * else a random UUID. With a Google Cloud project configured, request log lines also carry
 * `logging.googleapis.com/trace`, so Cloud Logging groups them under the request's trace.
 */

/** Credentials, cookies and tokens are redacted even if a serializer starts logging them (defense in depth). */
export const LOG_REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  // AP-SEC-06: the web proxy's shared token, in request headers wherever a log call puts them.
  'req.headers["x-ap-proxy-token"]',
  'headers["x-ap-proxy-token"]',
  '*.headers["x-ap-proxy-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.csrfToken',
  // AP-OPS-04: the same fields at the top level of a log call (`*.x` only matches one level down).
  'password',
  'passwordHash',
  'token',
  'csrfToken',
  // AP-MEET-02: Google OAuth tokens, codes and the client secret, should one ever reach a log call.
  ...['refresh_token', 'access_token', 'id_token', 'code_verifier', 'client_secret', 'refreshToken', 'accessToken', 'idToken', 'codeVerifier', 'clientSecret'].flatMap((field) => [field, `*.${field}`]),
];

/**
 * AP-MEET-02: the Google callback's query carries the authorization code and the state; their values are never logged.
 * AP-MEET-03: the same for the Microsoft callback (which may also carry `session_state` and Microsoft's error text).
 */
const OAUTH_CALLBACKS = ['/integrations/google-meet/callback', '/integrations/microsoft-teams/callback'];
const OAUTH_SECRETS = /([?&](?:code|state|session_state|error_description)=)[^&#]*/g;
/** AP-SCORM-02: a SCORM launch token is part of the content address, and a package chooses the rest of it. */
const SCORM_CONTENT = /^([^?#]*\/scorm-content\/).*$/s;
export const loggableUrl = (url: string) =>
  OAUTH_CALLBACKS.some((path) => url.includes(path)) ? url.replace(OAUTH_SECRETS, '$1[REDACTED]') : url.replace(SCORM_CONTENT, '$1[REDACTED]');

const SEVERITY: Record<string, string> = { trace: 'DEBUG', debug: 'DEBUG', info: 'INFO', warn: 'WARNING', error: 'ERROR', fatal: 'CRITICAL' };

/** Cloud Logging severity of a pino level label. */
export function severityOf(label: string): string {
  return SEVERITY[label] ?? 'DEFAULT';
}

export type LoggerBase = { level: string; stream?: { write(message: string): void } };

/**
 * Fastify's own request serializer (the `incoming request` line), except that `remoteAddress` is the client address
 * (AP-SEC-06, http/client-address.ts) instead of the connecting peer. Headers are still never logged.
 */
function serializeRequest(request: FastifyRequest) {
  return {
    method: request.method,
    url: loggableUrl(request.url),
    version: typeof request.headers?.['accept-version'] === 'string' ? request.headers['accept-version'] : undefined,
    host: request.host,
    remoteAddress: request.server ? clientAddress(request) : request.ip,
    remotePort: request.socket ? request.socket.remotePort : undefined,
  };
}

/** Pino options for the API: the caller's level and stream, the redaction above, and `severity` on every line. */
export function loggerOptions(base: LoggerBase) {
  return {
    ...base,
    redact: { paths: LOG_REDACT_PATHS, censor: '[REDACTED]' },
    formatters: { level: (label: string, level: number) => ({ severity: severityOf(label), level }) },
    serializers: { req: serializeRequest },
  };
}

export const REQUEST_ID_HEADER = 'x-request-id';
/** Accepted incoming ids: short, printable and safe in logs and headers (no spaces, quotes or control characters). */
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TRACEPARENT = /^[0-9a-f]{2}-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const CLOUD_TRACE = /^([0-9a-fA-F]{32})(?:\/(\d{1,20}))?(?:;o=([01]))?$/;

export type TraceContext = { traceId: string; spanId: string | null; sampled: boolean | null };

const header = (headers: IncomingHttpHeaders, name: string) => {
  const value = headers[name];
  return typeof value === 'string' ? value.trim() : null;
};

/** The request's trace from the W3C `traceparent` header, else Cloud Run's `X-Cloud-Trace-Context`; null if neither is valid. */
export function traceContextOf(headers: IncomingHttpHeaders): TraceContext | null {
  const parent = header(headers, 'traceparent');
  const w3c = parent ? TRACEPARENT.exec(parent) : null;
  if (w3c && !/^0+$/.test(w3c[1]!) && !/^0+$/.test(w3c[2]!)) {
    return { traceId: w3c[1]!, spanId: w3c[2]!, sampled: (Number.parseInt(w3c[3]!, 16) & 1) === 1 };
  }
  const cloud = header(headers, 'x-cloud-trace-context');
  const legacy = cloud ? CLOUD_TRACE.exec(cloud) : null;
  if (legacy && !/^0+$/.test(legacy[1]!)) {
    const span = legacy[2] ? BigInt(legacy[2]) : null;
    return {
      traceId: legacy[1]!.toLowerCase(),
      // Cloud Logging expects the span id as 16 hexadecimal characters; this header carries it in decimal.
      spanId: span !== null && span > 0n && span < 2n ** 64n ? span.toString(16).padStart(16, '0') : null,
      sampled: legacy[3] === undefined ? null : legacy[3] === '1',
    };
  }
  return null;
}

/** The id of one request: a well-formed incoming X-Request-Id, else the trace id, else a random UUID. */
export function requestIdOf(headers: IncomingHttpHeaders): string {
  const incoming = header(headers, REQUEST_ID_HEADER);
  if (incoming && REQUEST_ID.test(incoming)) return incoming;
  return traceContextOf(headers)?.traceId ?? randomUUID();
}

/** Cloud Logging's trace fields for one request's log lines, or nothing without a project or a trace. */
export function traceLogFields(headers: IncomingHttpHeaders, projectId: string | null): Record<string, string | boolean> {
  const trace = projectId ? traceContextOf(headers) : null;
  if (!trace) return {};
  return {
    'logging.googleapis.com/trace': `projects/${projectId}/traces/${trace.traceId}`,
    ...(trace.spanId ? { 'logging.googleapis.com/spanId': trace.spanId } : {}),
    ...(trace.sampled !== null ? { 'logging.googleapis.com/trace_sampled': trace.sampled } : {}),
  };
}
