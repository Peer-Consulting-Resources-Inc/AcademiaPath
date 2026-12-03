import { NextResponse, type NextRequest } from 'next/server';
import { apiRequestHeaders, parseClientIpProxyHops } from './lib/api-forwarding';

/**
 * AP-SEC-06: runs on the server for every `/api/*` request, before the rewrite in next.config.ts forwards it to the
 * API. It only changes request headers (see lib/api-forwarding.ts): browser-supplied X-AP-* headers are removed and,
 * with API_PROXY_TOKEN set, the caller's address is forwarded with the token. It never reads a body, never answers a
 * request itself and never changes a response. Authentication and authorization stay in the API.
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

export const config = { matcher: '/api/:path*' };
