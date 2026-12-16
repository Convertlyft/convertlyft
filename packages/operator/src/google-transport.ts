/**
 * SEO S3 (CVL-91) — the vendor-neutral transport a Google API call rides.
 *
 * The thin GSC/GA4 clients build a `GoogleApiRequest` (method + upstream URL +
 * JSON body) and hand it to a `GoogleTransport`. Two transports implement it:
 *
 *   proxy  (PRIMARY, lib/pipedream `pipedreamProxyTransport`) — the request
 *          goes through the Pipedream Connect Proxy, which injects the tenant's
 *          OAuth credentials server-side. It needs NO BYO OAuth client and does
 *          NOT use include_credentials, so it works live today (owner amendment
 *          2026-08-12, CVL-110 spike). This is the swap point: a Pipedream exit
 *          replaces ONLY the transport under the four-op adapter seam.
 *   direct (FALLBACK, below) — a plain bearer call to Google with an access
 *          token the direct/include_credentials path resolved. Documented for
 *          the exit; not the live read path (the built-in client cannot serve
 *          credentials until the CVL-114 BYO client lands — see CVL-124).
 *
 * Keeping this module pure of secrets (the proxy transport that holds the
 * platform bearer lives in lib/pipedream) is deliberate: these types and the
 * base64url path builder are imported widely, including by the clients.
 */

/** One Google API call, expressed so any transport can carry it. `data` is the
 *  JSON body for a POST (searchanalytics.query, runReport, or a future write).
 *  `headers` are per-request UPSTREAM headers (CVL-125: Google Ads'
 *  developer-token) — the direct transport passes them as-is; the proxy
 *  transport forwards them with Pipedream's x-pd-proxy- prefix. They can
 *  never override a transport's own auth headers. */
export interface GoogleApiRequest {
  method: 'GET' | 'POST';
  url: string;
  data?: unknown;
  headers?: Record<string, string>;
  /** CVL-462 row 22: the caller's abort (a retry's per-attempt timer). Absent, the call is bounded at 30 s. */
  signal?: AbortSignal;
}

/** Reaches Google carrying tenant auth, returns the parsed JSON body. Throws on
 *  a non-2xx upstream (status only — never a credential value). */
export interface GoogleTransport {
  send<T = unknown>(req: GoogleApiRequest): Promise<T>;
}

/**
 * A property reference (a GSC siteUrl or a GA4 property id) that does not match
 * the provider's shape. The thin clients throw this from their request builders
 * so a caller catches a TYPED error at the seam instead of an opaque Google 400
 * three hops downstream.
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
 * only, never a message or value (the PipedreamRetrievalError discipline).
 * UNSUPPORTED_VERSION is looked for FIRST because Google Ads buries it in
 * error.details while error.status says only INVALID_ARGUMENT (measured
 * 2026-08-12) — and it is the one token the mutate envelope's
 * contract_drift classification exists for.
 */
export function vendorErrorToken(bodyText: string): string {
  if (bodyText.includes('UNSUPPORTED_VERSION')) return 'UNSUPPORTED_VERSION';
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
 * server. Everything this spine — and CVL-94's Ads/GBP writes, which ride this
 * same seam — needs is on *.googleapis.com; googleads.googleapis.com is named
 * explicitly too. Nothing else is forwardable.
 */
export function isAllowedGoogleHost(hostname: string): boolean {
  return /(^|\.)googleapis\.com$/.test(hostname) || hostname === 'googleads.googleapis.com';
}

/** THE single choke point: every proxy caller (current and future) reaches
 *  Google only by encoding the upstream URL here, so guarding it once covers
 *  them all. Throws on a non-Google host — before any base64url encoding or a
 *  network call — rather than letting the proxy forward tenant creds off-Google. */
function assertForwardableGoogleUrl(upstreamUrl: string): void {
  let hostname: string;
  try {
    hostname = new URL(upstreamUrl).hostname;
  } catch {
    throw new Error('proxy upstream is not a valid URL');
  }
  if (!isAllowedGoogleHost(hostname)) {
    throw new Error(`proxy upstream host not allowed: ${hostname}`);
  }
}

/** The Connect Proxy path segment (after `/v1/`): the upstream URL is
 *  base64url-encoded into the path, and Pipedream decodes + forwards it with
 *  the tenant's credentials injected. external_user_id/account_id ride as query
 *  params the transport appends. The host allowlist is enforced HERE so every
 *  proxy caller inherits it at the one point they all pass through. */
export function buildProxyPath(projectId: string, upstreamUrl: string): string {
  assertForwardableGoogleUrl(upstreamUrl);
  return `connect/${projectId}/proxy/${base64UrlEncode(upstreamUrl)}`;
}

/**
 * The FALLBACK transport: a direct bearer call to Google. Used only when a
 * Pipedream exit swaps the proxy out; the live read path is the proxy. The
 * access token comes from the direct/include_credentials path (lib/connect-vault
 * → adapter getToken transport:'direct'), which the built-in OAuth client
 * cannot serve today.
 */
export function directTransport(accessToken: string): GoogleTransport {
  return {
    async send<T>(req: GoogleApiRequest): Promise<T> {
      const res = await fetch(req.url, {
        method: req.method,
        signal: req.signal ?? AbortSignal.timeout(30_000),
        headers: {
          ...(req.headers ?? {}),
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: req.method === 'GET' ? undefined : JSON.stringify(req.data ?? {}),
      });
      if (!res.ok) {
        // Status + the vendor's error NAME (a bare token, never a value) —
        // what the mutate envelope's classifier reads.
        const token = vendorErrorToken(await res.text().catch(() => ''));
        throw new Error(`Google API responded ${res.status}${token ? ` (${token})` : ''}`);
      }
      return (await res.json()) as T;
    },
  };
}
