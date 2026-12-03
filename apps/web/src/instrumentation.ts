/**
 * AP-SEC-06: says once, at server start, whether the web app forwards its callers' addresses to the API (and from
 * which X-Forwarded-For position). Never the token itself.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { parseClientIpProxyHops, usableProxyToken } = await import('./lib/api-forwarding');
  const hops = parseClientIpProxyHops(process.env.CLIENT_IP_PROXY_HOPS);
  const configured = process.env.API_PROXY_TOKEN?.trim();
  if (usableProxyToken(configured)) {
    console.log(`Client addresses: forwarded to the API (API_PROXY_TOKEN is set; CLIENT_IP_PROXY_HOPS=${hops})`);
  } else if (configured) {
    console.warn('Client addresses: not forwarded to the API (API_PROXY_TOKEN is shorter than 32 bytes)');
  } else {
    console.log('Client addresses: not forwarded to the API (API_PROXY_TOKEN is not set)');
  }
}
