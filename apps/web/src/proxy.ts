import { NextResponse, type NextRequest } from 'next/server';
import { apiRequestHeaders, parseClientIpProxyHops } from './lib/api-forwarding';

/**
 * AP-SEC-06: runs on the server for `/api/*` requests before the rewrite in next.config.ts forwards them to the API.
 * It only changes request headers (see lib/api-forwarding.ts): browser-supplied X-AP-* headers are removed and, with
 * API_PROXY_TOKEN set, the caller's address is forwarded with the token. It never reads a body, never answers a
 * request itself and never changes a response. Authentication and authorization stay in the API.
 *
 * Never for multipart uploads (see `config`): when this function runs for a request, Next.js holds the whole request
 * body in memory (up to experimental.proxyClientMaxBodySize, 27 MB) before forwarding it. An unauthenticated client
 * could then make the web app hold that much per request, and the API could no longer refuse an unauthorized upload
 * before it arrives (AP-SEC-05A). Uploads therefore stream to the API exactly as without this file; their audit
 * records carry the web app's shared address, and X-AP-* headers a browser adds to them reach the API, which ignores
 * them without the token. Other request bodies (JSON) are still held in memory before forwarding; replacing the
 * rewrite and this file with a streaming route handler is the follow-up that removes that.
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

export const config = {
  matcher: [{ source: '/api/:path*', missing: [{ type: 'header', key: 'content-type', value: 'multipart/form-data.*' }] }],
};
