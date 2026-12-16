/**
 * CVL-87 — THE ONE CONFIG FILE. Every vendor base URL and API version the
 * product touches lives here and nowhere else.
 *
 * The owner directive is explicit: skills are long-lasting and never
 * hardcode a vendor or a version; the adapter owns the pin and the canary
 * asserts it. A version bump must be a one-line edit here, not a hunt
 * through seven modules — and the canary probes exactly these entries, so
 * an endpoint that drifts pages within a day instead of silently
 * corrupting a report.
 *
 * A test walks apps/web/lib and fails if any module names a vendor host in
 * a URL literal that is not declared below.
 */

export interface VendorEndpoint {
  base: string;
  /** Path-segment version, when the vendor puts one in the URL. */
  version?: string;
  /** What the vendor is for, in one line — read by whoever bumps it. */
  note: string;
  aiBots?: never;
}

export const VENDOR_ENDPOINTS = {
  google_ads: {
    base: 'https://googleads.googleapis.com',
    // Majors sunset ~1 year after release; UNSUPPORTED_VERSION from Google
    // means bump this line (measured: v21 died 2026-08-05).
    version: 'v25',
    note: 'Google Ads API — GAQL reads and the mutate write path.',
  },
  gsc: {
    base: 'https://www.googleapis.com/webmasters',
    version: 'v3',
    note: 'Search Console — sites list and searchAnalytics.query.',
  },
  ga4_data: {
    base: 'https://analyticsdata.googleapis.com',
    version: 'v1beta',
    note: 'GA4 Data API — runReport.',
  },
  ga4_admin: {
    base: 'https://analyticsadmin.googleapis.com',
    version: 'v1beta',
    note: 'GA4 Admin API — accountSummaries (the property picker).',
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
  pipedream: {
    base: 'https://api.pipedream.com',
    version: 'v1',
    note: 'Connect: token mint, accounts list/delete, the proxy transport.',
  },
  dataforseo: {
    base: 'https://api.dataforseo.com',
    // The version segment the whole API hangs off. CVL-87 exists because a
    // v3 → v4 move here is the drift that would silently corrupt a report.
    version: 'v3',
    note: 'DataForSEO — SERP ranks, Labs competitors/intent, backlinks.',
  },
  openrouter: {
    base: 'https://openrouter.ai/api/v1',
    note: 'Routed model calls (the locked roster) and the models list.',
  },
  /** The WEB app, not the API — the page a person lands on to install our
   *  GitHub App and choose which repositories it may touch (CVL-15). Separate
   *  entry because it is a separate host with a separate contract: `github`
   *  below is `api.github.com`, and one entry cannot describe both. */
  github_web: {
    base: 'https://github.com',
    note: 'GitHub App installation page — where the owner picks repositories (CVL-15).',
  },
  /**
   * The Meta Ads MCP (CVL-195). Meta's own MCP server, which is the point of
   * the transport the owner chose: riding it means WE are not the reviewed
   * Marketing API app. Probed 2026-08-18 — live, JSON-RPC over POST only, and
   * it answers an unauthenticated call with a proper RFC 9728 challenge.
   *
   * Its authorization server is Facebook's own and is DISCOVERED from the
   * resource document rather than declared here. A vendor that publishes its
   * own endpoints is one we should not be hardcoding — and Meta's sit at
   * `www.facebook.com` and `graph.facebook.com`, so declaring them would put
   * three hosts in this file for one integration and let two of them drift.
   */
  microsoft_ads_mcp: {
    base: 'https://partner.api.bingads.microsoft.com',
    // The path segment Microsoft's own setup guide names
    // (learn.microsoft.com/en-us/advertising/guides/mcp-setup, 2026-07-22).
    // `?toolSetNames=OpenBeta` selects the beta tool set and is a query, not a
    // version, so it belongs at the call site rather than here.
    version: 'ext/mcp/vnext',
    note: 'Microsoft Advertising MCP — tenant-authenticated via Entra, endpoints discovered via RFC 9728 (CVL-196).',
  },
  meta_mcp: {
    base: 'https://mcp.facebook.com',
    note: 'Meta Ads MCP — tenant-authenticated, endpoints discovered via RFC 9728/8414 (CVL-195).',
  },
  github: {
    base: 'https://api.github.com',
    // GitHub pins the contract in a header, not the path — the client sends
    // X-GitHub-Api-Version, so there is no version segment to declare here.
    note: 'GitHub App — installation tokens, contents and pull requests (CVL-93).',
  },
  gitlab: {
    base: 'https://gitlab.com',
    // GitLab puts the major in the PATH, unlike GitHub's header pin — so
    // `/api/v4` is declared here and never typed at a call site. A v5 would
    // be this one line.
    version: 'api/v4',
    note: 'GitLab — repository files, branches and merge requests (CVL-17).',
  },
  resend: {
    base: 'https://api.resend.com',
    note: 'Transactional email — the digest and auth mails.',
  },
} as const satisfies Record<string, VendorEndpoint>;

export type VendorKey = keyof typeof VENDOR_ENDPOINTS;

/** Build a vendor URL from the pin — the version segment is never typed
 *  at a call site. A vendor with no version segment omits it rather than
 *  inventing one. */
/**
 * CVL-254 — MCP servers that answer a REFUSED CREDENTIAL with HTTP 200.
 *
 * The MCP authorization spec puts a credential refusal on a 401 with an RFC
 * 9728 challenge, and `mcp-client.ts` classifies from the status accordingly.
 * Microsoft's Advertising server does that only when the `Authorization`
 * header is ABSENT. With a header carrying a token it will not accept it
 * answers **200**, and puts the refusal in the JSON-RPC error body — measured
 * live 2026-08-19, `content-type: text/event-stream`, `error.code = -32603`
 * (the generic INTERNAL_ERROR), `error.message` a JSON document carrying the
 * vendor's own typed `ErrorCode`.
 *
 * Without this table that lands in `unavailable`, which is the word for an
 * outage — so an owner whose credential was revoked is told the vendor is
 * down, and the Reconnect button that would fix it is the one control not
 * shown.
 *
 * IT LIVES HERE, WITH THE OTHER VENDOR FACTS, for the reason this file's own
 * header gives: `mcp-client.ts` is a seam and "nothing below names a vendor".
 * It is keyed by HOST so the identification stays per-server — an MCP server we
 * have not measured does not get its error strings trusted because they
 * resemble one we have.
 *
 * ONLY CODES A RECONNECT ACTUALLY FIXES. Microsoft's own list also carries
 * `UserIsNotAuthorized` (106) and `UserLoginAccessDenied` (120); both are
 * deliberately absent, because they mean the account lacks permission and
 * reconnecting changes nothing. Offering Reconnect for them would be a
 * confident wrong instruction, which is worse than the honest `unavailable`.
 * Source for the code names: learn.microsoft.com operation-error-codes.
 */
export const MCP_CREDENTIAL_REFUSAL: ReadonlyArray<{ host: string; codes: readonly string[] }> = [
  {
    host: 'partner.api.bingads.microsoft.com',
    codes: ['InvalidCredentials', 'AuthenticationTokenExpired'],
  },
];

/**
 * CVL-254 — what an MCP resource's RFC 9728 document must still say.
 *
 * A scope identifier and an issuer are VENDOR FACTS, and two of them here are
 * spelled as URLs even though nothing ever fetches them: Microsoft's scope is
 * literally `https://ads.microsoft.com/msads.manage`, and Entra's issuer has a
 * host of its own. This file is the one place a vendor host may be written
 * down — `94-contract-canary` scans every other module in `lib/` for exactly
 * that and is right to — so they live here rather than inside the probe that
 * checks them.
 *
 * Each entry is measured against the live document, not read out of a spec.
 */
export const MCP_RESOURCE_EXPECTATIONS: Readonly<
  Record<string, { scopes: readonly string[]; issuerPrefix: string }>
> = {
  // Measured 2026-08-19 at partner.api.bingads.microsoft.com. `offline_access`
  // is what makes an unattended read possible at all — without a refresh token
  // this lane needs a human every hour. `authorization_servers` leads with
  // Entra and carries accounts.google.com second; `discoverMcpAuth` takes the
  // FIRST, so the order is load-bearing rather than incidental.
  microsoft_ads_mcp: {
    scopes: ['https://ads.microsoft.com/msads.manage', 'offline_access'],
    issuerPrefix: 'https://login.microsoftonline.com/',
  },
};

export function vendorUrl(vendor: VendorKey, path = ''): string {
  const entry = VENDOR_ENDPOINTS[vendor] as VendorEndpoint;
  const version = entry.version ? `/${entry.version}` : '';
  // An empty path yields the base itself — no trailing slash, so a caller
  // that appends its own segment cannot produce a double slash.
  const tail = path === '' ? '' : path.startsWith('/') ? path : `/${path}`;
  return `${entry.base}${version}${tail}`;
}

/**
 * CVL-126 — the PROVIDER SLUG CATALOG, resolved against the live Pipedream
 * app catalog on 2026-08-13 (each probed directly at GET /v1/apps/{slug}).
 *
 * A slug is a vendor-owned identifier that can be renamed on the vendor's
 * schedule: the canary asserts every entry here on each run, so a rename
 * breaks loudly instead of 404ing a customer's connect link at 3am.
 *
 * Meta note: `facebook_marketing` and `facebook_ads` DO NOT EXIST (both
 * 404) — the research line that named them was wrong on both. Meta DATA
 * rides the Meta Ads MCP per the owner amendment, so no Meta slug is on
 * the data path at all; `facebook_graph_api` is listed because it is what
 * exists if Pipedream ever holds a Meta connection for status only.
 */
export const PIPEDREAM_APP_SLUGS = {
  connectable: [
    'google_search_console',
    'google_ads',
    'google_analytics',
    'google_my_business',
  ],
  /** Present in the catalog, NOT on any live lane (Meta data = MCP). */
  meta_reference: ['facebook_graph_api', 'facebook_pages', 'instagram_business'],
} as const;

/**
 * The AI crawler user-agents (GEO surface). Declared HERE with the
 * endpoints because they are the same class of fact: a vendor-owned
 * identifier that changes on the vendor's schedule, not ours.
 */
export const AI_BOT_USER_AGENTS = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-User',
  // CVL-92 — named in the AI-crawler row of reference/facts.md §5 but absent
  // here, so the robots audit and this registry disagreed on what to look for.
  'Claude-SearchBot',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Extended',
  'Bingbot',
  'CCBot',
  // CVL-97 — the tokens the GEO surface audit needs and this registry did not
  // carry. Appended, never reordered: the python matcher mirrors this list and
  // 250-robots-matcher.test.ts fails if the two disagree.
  'Meta-WebIndexer',
  'Applebot-Extended',
  'OAI-AdsBot',
  'Google-CloudVertexBot',
  'Amazonbot',
  'Meta-ExternalAgent',
  'Bytespider',
  'Meta-ExternalFetcher',
  'FacebookExternalHit',
] as const;

/**
 * CVL-97 — what BLOCKING each token actually costs. They are not
 * interchangeable, and an audit that reports them as one class tells an owner
 * the wrong thing about what they traded away.
 *
 *   answers         blocking removes the site from that product's answers
 *   training        blocking costs training access and NOTHING in search
 *   user-initiated  the vendor documents these as possibly ignoring
 *                   robots.txt, so a rule naming them proves nothing
 *   unclassified    audited and reported, no consequence asserted
 *
 * `unclassified` is not a gap to fill in by guessing. `ClaudeBot`,
 * `Claude-SearchBot` and `Claude-User` are in this registry from CVL-92 and
 * CVL-97's scope does not place them; inferring a consequence from a token's
 * NAME is how an owner gets told they left an assistant's answers when they
 * did not. They move out of this bucket when a vendor doc says so and
 * facts.md carries the row.
 */
export type AiBotConsequence = 'answers' | 'training' | 'user-initiated' | 'unclassified';

export const AI_BOT_CONSEQUENCE: Record<string, AiBotConsequence> = {
  'OAI-SearchBot': 'answers',
  PerplexityBot: 'answers',
  'Meta-WebIndexer': 'answers',
  Bingbot: 'answers',
  GPTBot: 'training',
  'Google-Extended': 'training',
  'Applebot-Extended': 'training',
  CCBot: 'training',
  'ChatGPT-User': 'user-initiated',
  'Perplexity-User': 'user-initiated',
  'Meta-ExternalFetcher': 'user-initiated',
  FacebookExternalHit: 'user-initiated',
  ClaudeBot: 'unclassified',
  'Claude-User': 'unclassified',
  'Claude-SearchBot': 'unclassified',
  'OAI-AdsBot': 'unclassified',
  'Google-CloudVertexBot': 'unclassified',
  Amazonbot: 'unclassified',
  'Meta-ExternalAgent': 'unclassified',
  Bytespider: 'unclassified',
};

/**
 * CVL-97 — tokens their vendors have withdrawn. A robots.txt rule naming one
 * of these protects nothing while looking protective, which is worse than no
 * rule at all: the owner believes a decision is in force that is not.
 */
export const RETIRED_AI_BOT_TOKENS = ['anthropic-ai', 'Claude-Web', 'FacebookBot'] as const;
