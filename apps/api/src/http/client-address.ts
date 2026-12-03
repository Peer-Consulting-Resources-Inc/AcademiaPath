/**
 * AP-SEC-06: the address of the client a request is made for, used for rate-limit keys, audit records and request
 * log lines.
 *
 * Browsers reach the API through the web app's `/api/*` proxy, so the API's own view of the caller (`request.ip`) is
 * the web app. The web app forwards its caller's address (the right-most X-Forwarded-For entry it received, the one
 * Google's front end appends) in X-AP-Client-IP, with the shared secret API_PROXY_TOKEN in X-AP-Proxy-Token. That
 * address is used only when the token matches (compared in constant time) and the address is a plain IPv4/IPv6
 * literal; otherwise both headers are ignored and `request.ip` is used: the connecting peer (TRUST_PROXY stays unset in
 * the deployment), so a client calling the API's own URL can never choose its address, and all such callers share one
 * address. Without a token of at least 32 bytes the headers are always ignored.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';

export const CLIENT_IP_HEADER = 'x-ap-client-ip';
export const PROXY_TOKEN_HEADER = 'x-ap-proxy-token';

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/** A header sent exactly once (a repeated header is refused, never guessed). */
const single = (value: string | string[] | undefined): string | null => (typeof value === 'string' ? value : null);

/** A plain IPv4/IPv6 literal, as the web app forwards it: no zone index, port, brackets or surrounding spaces. */
export function isClientIpLiteral(value: string): boolean {
  return value.length <= 45 && !value.includes('%') && isIP(value) !== 0;
}

/** Whether `presented` is the configured token; same-length digests, compared in constant time. */
function tokenMatches(presented: string, configured: string): boolean {
  return timingSafeEqual(digest(presented), digest(configured));
}

/** The client address for rate limits, audit records and logs (see the module comment). */
export function clientAddress(request: FastifyRequest): string {
  const configured = request.server.config.proxyToken;
  if (!configured) return request.ip;
  const token = single(request.headers[PROXY_TOKEN_HEADER]);
  const forwarded = single(request.headers[CLIENT_IP_HEADER]);
  if (token === null || forwarded === null || !tokenMatches(token, configured) || !isClientIpLiteral(forwarded)) return request.ip;
  return forwarded;
}
