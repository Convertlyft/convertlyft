/**
 * The two GitHub hosts this service talks to, and nowhere else.
 *
 * Slimmed port of the old app's `lib/vendor-endpoints.ts` ("THE ONE CONFIG
 * FILE"): same rule — no module names a vendor host in a URL literal — but
 * only the entries the connect-server actually uses are carried over.
 * `github` is `api.github.com` (REST; the version rides the
 * `X-GitHub-Api-Version` header, so there is no path segment to declare) and
 * `github_web` is `github.com` (the install page, the OAuth code exchange,
 * and the App settings page an owner finishes a revoke on).
 */

export interface VendorEndpoint {
  base: string;
  version?: string;
  note: string;
}

export const VENDOR_ENDPOINTS = {
  github: {
    base: 'https://api.github.com',
    note: 'GitHub App — installation tokens, contents and pull requests (CVL-93).',
  },
  github_web: {
    base: 'https://github.com',
    note: 'GitHub App installation page — where the owner picks repositories (CVL-15).',
  },
  pipedream: {
    base: 'https://api.pipedream.com',
    version: 'v1',
    note: 'Connect: token mint, accounts list/delete, the proxy transport.',
  },
  gsc: {
    base: 'https://www.googleapis.com/webmasters',
    version: 'v3',
    note: 'Search Console — sites list and searchAnalytics.query.',
  },
  gbp_accounts: {
    base: 'https://mybusinessaccountmanagement.googleapis.com',
    version: 'v1',
    note: 'Business Profile — accounts.',
  },
  gbp_info: {
    base: 'https://mybusinessbusinessinformation.googleapis.com',
    version: 'v1',
    note: 'Business Profile — locations.',
  },
  gbp_performance: {
    base: 'https://businessprofileperformance.googleapis.com',
    version: 'v1',
    note: 'Business Profile — daily performance metrics (a separate Google grant).',
  },
  google_accounts: {
    base: 'https://accounts.google.com',
    note: 'Google OAuth consent screen — the dashboard sign-in redirect lands here.',
  },
  google_oauth2: {
    base: 'https://oauth2.googleapis.com',
    note: 'Google OAuth code exchange for the dashboard sign-in.',
  },
  google_openid: {
    base: 'https://openidconnect.googleapis.com',
    note: 'Google OpenID userinfo — who just signed in to the dashboard.',
  },
  /** The routed model calls behind Ask. Copied verbatim from the old app's
   *  `apps/web/lib/vendor-endpoints.ts` so one host is spelled one way: the
   *  `/api/v1` is part of the BASE, and appending `/chat/completions` is the
   *  whole URL. Getting that wrong answers 404 on a name nobody changed. */
  openrouter: {
    base: 'https://openrouter.ai/api/v1',
    note: 'Routed model calls (the CVL-85 locked roster) — Ask routes and narrates through here.',
  },
} as const satisfies Record<string, VendorEndpoint>;

export type VendorKey = keyof typeof VENDOR_ENDPOINTS;

export function vendorUrl(vendor: VendorKey, path = ''): string {
  const entry = VENDOR_ENDPOINTS[vendor] as VendorEndpoint;
  const version = entry.version ? `/${entry.version}` : '';
  // An empty path yields the base itself — no trailing slash, so a caller
  // that appends its own segment cannot produce a double slash.
  const tail = path === '' ? '' : path.startsWith('/') ? path : `/${path}`;
  return `${entry.base}${version}${tail}`;
}
