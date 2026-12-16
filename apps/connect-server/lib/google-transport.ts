/**
 * The vendor-neutral transport a Google API call rides — ported from the old
 * app's `lib/google-transport.ts` with the `directTransport` fallback
 * amputated: this service's ONLY Google read path is the Pipedream Connect
 * Proxy (lib/pipedream.ts), which injects the tenant's OAuth credentials
 * server-side, so no bearer token ever exists in this process to hand a
 * direct transport.
 *
 * The thin GSC/GBP clients build a `GoogleApiRequest` (method + upstream URL
 * + JSON body) and hand it to a `GoogleTransport`; nothing here or in them
 * holds a credential.
 */

import { VENDOR_ENDPOINTS } from './vendor-endpoints.ts';

/** One Google API call, expressed so any transport can carry it. `data` is the
 *  JSON body for a POST (searchanalytics.query, the GBP performance read). A
 *  PUT without `data` (Search Console sitemaps.submit) is sent with no body.
 *  `headers` are per-request UPSTREAM headers — the proxy transport forwards
 *  them with Pipedream's x-pd-proxy- prefix; they can never override a
 *  transport's own auth headers. */
export interface GoogleApiRequest {
  method: 'GET' | 'POST' | 'PUT';
  url: string;
  data?: unknown;
  headers?: Record<string, string>;
  /** CVL-462 row 22: the caller's abort (a retry's per-attempt timer); absent, the proxy bounds it at 30 s. */
  signal?: AbortSignal;
}

/** Reaches Google carrying tenant auth, returns the parsed JSON body. Throws
 *  a `ProxyUpstreamError` on a non-2xx upstream — status + the vendor's error
 *  NAME, never a credential value or a message body. */
export interface GoogleTransport {
  send<T = unknown>(req: GoogleApiRequest): Promise<T>;
}

/** S14 — the same transport under the name a non-Google lane can say. The
 *  GitHub repository list rides it; an alias, not a rename, so the Google
 *  clients keep the name they were written against. */
export type ProxyTransport = GoogleTransport;

/**
 * A non-2xx from the upstream Google API, classified at the transport seam.
 * Explicit field assignment rather than constructor parameter properties:
 * this service runs on Node's type stripping, which erases nothing it cannot
 * see as plain JavaScript. `token` is the vendor's UPPER_SNAKE error name
 * (vendorErrorToken) or '' — what the route classifiers branch on.
 */
export class ProxyUpstreamError extends Error {
  status: number;
  token: string;
  constructor(status: number, token: string) {
    super(`Google API via proxy responded ${status}${token ? ` (${token})` : ''}`);
    this.name = 'ProxyUpstreamError';
    this.status = status;
    this.token = token;
  }
}

/**
 * A property reference (a GSC siteUrl, a GBP account/location name) that does
 * not match the provider's shape. The thin clients throw this from their
 * request builders so a caller catches a TYPED error at the seam instead of
 * an opaque Google 400 three hops downstream.
 */
export class InvalidPropertyRefError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPropertyRefError';
  }
}

/** URL-safe base64 without padding — what the Pipedream proxy path expects. */
export function base64UrlEncode(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

/**
 * The vendor's error NAME from a non-2xx body — a short UPPER_SNAKE token
 * only, never a message or value.
 */
export function vendorErrorToken(bodyText: string): string {
  try {
    const status = (JSON.parse(bodyText) as { error?: { status?: unknown } }).error?.status;
    if (typeof status === 'string' && /^[A-Z_]{3,40}$/.test(status)) return status;
  } catch {
    // Not JSON — an HTML error page names nothing.
  }
  return '';
}

/**
 * The Google API hosts the Connect Proxy may forward to. The proxy injects the
 * TENANT'S OAuth credentials into the upstream request server-side, so an
 * unchecked host would be an SSRF that hands those credentials to an arbitrary
 * server. Everything this service needs is on *.googleapis.com. Nothing else
 * is forwardable.
 */
export function isAllowedGoogleHost(hostname: string): boolean {
  return /(^|\.)googleapis\.com$/.test(hostname);
}

/**
 * S14 — WHICH VENDOR A PROXY CALLER IS ALLOWED TO REACH. The proxy injects the
 * credentials of whatever app the bound account belongs to, so a lane names its
 * upstream and is held to that lane's hosts and no other: a Google account's
 * transport can never be pointed at GitHub, nor the reverse.
 *
 * `github` is ONE host, compared whole — not a suffix rule. Pipedream's own
 * [removed when published: a note that named a real site or a private business detail]
 * it, so it is not admitted. The host is read from lib/vendor-endpoints so it
 * is spelled in one place.
 */
export type ProxyUpstream = 'google' | 'github';

const GITHUB_API_HOST = new URL(VENDOR_ENDPOINTS.github.base).hostname;

const PROXY_UPSTREAM_HOSTS: Record<ProxyUpstream, (hostname: string) => boolean> = {
  google: isAllowedGoogleHost,
  github: (hostname) => hostname === GITHUB_API_HOST,
};

/** THE single choke point: every proxy caller reaches its vendor only by
 *  encoding the upstream URL here, so guarding it once covers them all. Throws
 *  on a host outside the lane's list — before any base64url encoding or a
 *  network call — rather than letting the proxy forward tenant creds elsewhere. */
function assertForwardableUrl(upstreamUrl: string, upstream: ProxyUpstream): void {
  let hostname: string;
  try {
    hostname = new URL(upstreamUrl).hostname;
  } catch {
    throw new Error('proxy upstream is not a valid URL');
  }
  if (!PROXY_UPSTREAM_HOSTS[upstream](hostname)) {
    throw new Error(`proxy upstream host not allowed: ${hostname}`);
  }
}

/** The Connect Proxy path segment (after `/v1/`): the upstream URL is
 *  base64url-encoded into the path, and Pipedream decodes + forwards it with
 *  the tenant's credentials injected. external_user_id/account_id ride as
 *  query params the transport appends. The host allowlist is enforced HERE so
 *  every proxy caller inherits it at the one point they all pass through.
 *  `upstream` defaults to `google` — every caller that predates S14 is one. */
export function buildProxyPath(
  projectId: string,
  upstreamUrl: string,
  upstream: ProxyUpstream = 'google',
): string {
  assertForwardableUrl(upstreamUrl, upstream);
  return `connect/${projectId}/proxy/${base64UrlEncode(upstreamUrl)}`;
}
