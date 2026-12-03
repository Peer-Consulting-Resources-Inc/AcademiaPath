import { NextResponse, type NextRequest } from 'next/server';
import { apiRequestHeaders, parseClientIpProxyHops } from './lib/api-forwarding';

/**
 * AP-SEC-06: runs on the server for `/api/*` requests before the rewrite in next.config.ts forwards them to the API.
 * It only changes request headers (see lib/api-forwarding.ts): browser-supplied X-AP-* headers are removed and, with
 * API_PROXY_TOKEN set, the caller's address is forwarded with the token. It never reads a body, never answers a
 * request itself and never changes a response. Authentication and authorization stay in the API.
 *
 * Only for small requests of known length (see `config`): when this function runs for a request, Next.js holds the
 * whole request body in memory (up to experimental.proxyClientMaxBodySize, 27 MiB) before forwarding it, and nothing
 * here requires a session. It is skipped for multipart uploads, for a Content-Length of 1,000,000 bytes or more and
 * for any Transfer-Encoding (a chunked body declares no length), so it holds less than 1 MB per request. Skipped
 * requests stream to the API exactly as without this file (an unauthorized or oversized one is refused before it is
 * sent): their audit records keep the web app's shared address, and X-AP-* headers a browser adds to them reach the
 * API, which ignores them without the token. That includes uploads and large course-import previews (up to 20 MiB).
 */
export function proxy(request: NextRequest) {
  let hops: number | null;
  try {
    hops = parseClientIpProxyHops(process.env.CLIENT_IP_PROXY_HOPS);
  } catch {
    // Refused at startup (next.config.ts); should it change later, no address is forwarded rather than a wrong one.
    hops = null;
  }
  const headers = apiRequestHeaders(request.headers, hops === null ? undefined : process.env.API_PROXY_TOKEN, hops ?? undefined);
  return NextResponse.next({ request: { headers } });
}

// Next.js anchors each `value` (^...$): seven or more digits is 1,000,000 bytes or more.
export const config = {
  matcher: [
    {
      source: '/api/:path*',
      missing: [
        { type: 'header', key: 'content-type', value: 'multipart/form-data.*' },
        { type: 'header', key: 'content-length', value: '[0-9]{7,}' },
        { type: 'header', key: 'transfer-encoding' },
      ],
    },
  ],
};
