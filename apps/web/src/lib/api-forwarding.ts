/**
 * AP-SEC-06: the request headers the web app sends to the API for a browser request (server-side only: `src/proxy.ts`
 * applies them to small `/api/*` requests of known length, never uploads, before the rewrite in next.config.ts forwards them). No browser code imports
 * this file, and the token it is given is never part of a response.
 *
 * - X-AP-Client-IP / X-AP-Proxy-Token sent by the browser are always removed.
 * - With API_PROXY_TOKEN set (at least 32 bytes), the web app sends its caller's address in X-AP-Client-IP, with the
 *   token in X-AP-Proxy-Token. The address is the X-Forwarded-For entry CLIENT_IP_PROXY_HOPS places from the right:
 *   1 (the default) is the right-most entry, the one Google's front end appends when the web app is reached through
 *   its run.app URL; 2 is needed behind an external Application Load Balancer (which appends the client and then its
 *   own address). Entries further left are written by the client and never used.
 * - With too few entries, or a chosen entry that is not a plain IP literal, neither header is sent and the API uses
 *   its own view of the caller (the web app).
 * - A request without any X-Forwarded-For only happens when the web app is reached directly (locally, never through
 *   Google's front end); Next.js then fills the header with the connecting address before the proxy runs, so that
 *   address is the one forwarded.
 */
import { isIP } from 'node:net';

export const CLIENT_IP_HEADER = 'x-ap-client-ip';
export const PROXY_TOKEN_HEADER = 'x-ap-proxy-token';
export const MIN_PROXY_TOKEN_BYTES = 32;
export const DEFAULT_CLIENT_IP_PROXY_HOPS = 1;

/** CLIENT_IP_PROXY_HOPS: unset or empty means 1; otherwise a whole number from 1 to 9. Throws on anything else. */
export function parseClientIpProxyHops(raw: string | undefined): number {
  const value = raw?.trim();
  if (!value) return DEFAULT_CLIENT_IP_PROXY_HOPS;
  if (!/^[1-9]$/.test(value)) {
    throw new Error('CLIENT_IP_PROXY_HOPS must be a whole number from 1 to 9 (1: the right-most X-Forwarded-For entry; 2 behind a load balancer)');
  }
  return Number(value);
}

/** The configured token (surrounding whitespace removed), or null when unset or shorter than 32 bytes. */
export function usableProxyToken(raw: string | undefined): string | null {
  const token = raw?.trim() ?? '';
  return new TextEncoder().encode(token).length >= MIN_PROXY_TOKEN_BYTES ? token : null;
}

/** A plain IPv4/IPv6 literal: no zone index, port, brackets or spaces (the API applies the same rule). */
function isIpLiteral(value: string): boolean {
  return value.length <= 45 && !value.includes('%') && isIP(value) !== 0;
}

/** The X-Forwarded-For entry `hops` places from the right (1 = right-most), if it is a plain IP literal. */
export function forwardedClientAddress(forwardedFor: string | null, hops: number): string | null {
  if (!forwardedFor) return null;
  const entries = forwardedFor.split(',').map((entry) => entry.trim());
  if (entries.length < hops) return null;
  const entry = entries[entries.length - hops]!;
  return isIpLiteral(entry) ? entry : null;
}

/** The headers to send to the API: the incoming ones without browser-supplied X-AP-*, plus the forwarded address. */
export function apiRequestHeaders(incoming: Headers, proxyToken: string | undefined, hops = DEFAULT_CLIENT_IP_PROXY_HOPS): Headers {
  const headers = new Headers(incoming);
  headers.delete(CLIENT_IP_HEADER);
  headers.delete(PROXY_TOKEN_HEADER);
  const token = usableProxyToken(proxyToken);
  if (!token) return headers;
  const client = forwardedClientAddress(incoming.get('x-forwarded-for'), hops);
  if (!client) return headers;
  headers.set(CLIENT_IP_HEADER, client);
  headers.set(PROXY_TOKEN_HEADER, token);
  return headers;
}
