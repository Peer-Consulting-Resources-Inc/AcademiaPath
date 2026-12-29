import type { NextConfig } from 'next';
import { parseClientIpProxyHops } from './src/lib/api-forwarding';

/**
 * Same-origin API proxy. The browser only ever calls `/api/*` on the web origin; Next.js forwards
 * those requests to the Fastify API, so the HttpOnly session cookie stays first-party and the
 * API's Origin/CSRF checks see the real browser origin. API_ORIGIN is server-side configuration
 * (never exposed to the browser) and defaults to the local API.
 */
function apiOrigin(): string {
  const url = new URL(process.env.API_ORIGIN ?? 'http://127.0.0.1:4000');
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('API_ORIGIN must be an http(s) URL');
  }
  return url.origin;
}

/** The API's fixed SCORM package inspection limit (AP-033B, apps/api/src/scorm/limits.ts). */
const SCORM_PACKAGE_MAX_MB = 25;

/**
 * Request bodies the proxy forwards in full. Next.js truncates larger bodies silently instead of
 * rejecting them, so this stays above the largest API upload limit — documents (DOCUMENT_MAX_UPLOAD_MB,
 * default 10) or SCORM packages (25 MB) — plus multipart overhead; the API then answers oversized
 * uploads with 413. 27 MB by default, below Cloud Run's 32 MiB HTTP/1 request limit.
 *
 * AP-SEC-06: src/proxy.ts makes Next.js hold a request's body in memory before forwarding it, so it runs only for
 * bodies below 1,000,000 bytes with a declared length (see its matcher). This limit cannot be lowered to the largest
 * JSON body (course imports, 20 MiB + 64 KiB): it applies to every forwarded body, uploads included, and a cut-off
 * upload fails with 500 (measured).
 */
function proxyBodyLimitBytes(): number {
  const uploadMb = Number(process.env.DOCUMENT_MAX_UPLOAD_MB ?? 10);
  const documentMb = Number.isInteger(uploadMb) && uploadMb > 0 && uploadMb <= 100 ? uploadMb : 10;
  return (Math.max(documentMb, SCORM_PACKAGE_MAX_MB) + 2) * 1024 * 1024;
}

/**
 * AP-SEC-05A: how long the proxy waits for the API to send anything once a request was forwarded. Next.js applies it as
 * an inactivity timeout on the connection to the API (`proxyTimeout || 30000` in its rewrite proxy, Next.js 16), then
 * answers `500` and drops that connection. It is set explicitly from `API_PROXY_TIMEOUT_SECONDS` (default 30, the
 * value Next.js used implicitly). The API answers document uploads within DOCUMENT_UPLOAD_TIMEOUT_SECONDS (default 25),
 * which must stay at least 5 s below this; raise both together (see apps/api/src/config.ts).
 */
function proxyTimeoutMs(): number {
  const raw = process.env.API_PROXY_TIMEOUT_SECONDS?.trim();
  if (!raw) return 30_000;
  const seconds = Number(raw);
  if (!Number.isInteger(seconds) || seconds < 10 || seconds > 290) throw new Error('API_PROXY_TIMEOUT_SECONDS must be an integer between 10 and 290');
  return seconds * 1000;
}

/**
 * Baseline browser protections for the web app's pages and assets: no MIME-type sniffing, no referrer to other
 * sites, and no framing by any site (clickjacking). The Content-Security-Policy carries `frame-ancestors` and, for the
 * recording player (AP-MEET-08), `media-src`: video and audio load only from SharePoint, where Microsoft serves the
 * files of an institution's OneDrive (`<tenant>-my.sharepoint.com`; the tenant depends on the account that hosts
 * the class). It does not restrict scripts, styles or connections.
 */
const SECURITY_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; media-src https://*.sharepoint.com" },
];

// AP-SEC-06: an invalid CLIENT_IP_PROXY_HOPS stops the server at start (next start loads this file), like the
// settings above, instead of silently forwarding no client address (see src/lib/api-forwarding.ts).
parseClientIpProxyHops(process.env.CLIENT_IP_PROXY_HOPS);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    proxyClientMaxBodySize: proxyBodyLimitBytes(),
    proxyTimeout: proxyTimeoutMs(),
  },
  async headers() {
    // Proxied API responses (/api/*) keep the headers the API sets, including the stricter
    // Content-Security-Policy on document downloads.
    return [{ source: '/((?!api/).*)', headers: SECURITY_HEADERS }];
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiOrigin()}/api/:path*` }];
  },
};

export default nextConfig;
