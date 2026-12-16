import 'server-only';
import { OPERATOR_MODEL_ROUTING } from '@convertlyft/db';
import { pipedreamEnvironment, pipedreamPlatformAuth } from './pipedream';
import { MCP_RESOURCE_EXPECTATIONS, PIPEDREAM_APP_SLUGS, VENDOR_ENDPOINTS, vendorUrl } from './vendor-endpoints';

/**
 * CVL-87 — the external-contract canary (pre-mortem Tier-2 #5).
 *
 * "If DataForSEO goes v3→v4, or an endpoint changes shape, we would never
 * find out." This is the finding-out: a scheduled probe of each critical
 * endpoint with a fixed input, asserting the things whose silent change
 * corrupts a report — the status, the required keys, and any deprecation
 * the vendor was polite enough to announce.
 *
 * IT IS DELIBERATELY DUMB. It does not parse a whole response or diff a
 * golden file; it asserts the handful of facts the clients actually depend
 * on. A canary that is expensive to maintain gets muted, and a muted
 * canary is worse than none.
 *
 * Every probe runs even after one fails: the point of a sweep is the full
 * picture, and a vendor having a bad morning must not hide a second
 * vendor's version bump.
 *
 * ponytail: two of CVL-87's four bullets are NOT here — the golden-response
 * snapshot diff and the DataForSEO/Search-Central changelog watch. Neither
 * is needed for "a version bump pages us within a day" (this sweep plus its
 * cron cover that), both need machinery this does not (a stored sanitized
 * reference per endpoint; a feed reader), and DataForSEO has no client in
 * the repo yet to snapshot. Recorded as deferred on the ticket rather than
 * quietly dropped — add them when the DataForSEO adapter lands (CVL-96).
 */

export interface CanaryProbe {
  name: string;
  url: string;
  method: 'GET' | 'POST';
  /** Top-level keys the clients read. Their absence IS the drift. */
  requiredKeys?: string[];
  /** Keys whose EMPTINESS is drift: a list-shaped endpoint that answers
   *  `[]` has the right shape and no content, which is how a silently
   *  broken pull looks. */
  nonEmptyKeys?: string[];
  headers?: Record<string, string>;
  body?: unknown;
  /** A vendor-specific assertion over the parsed body: return a reason to
   *  fail, or null to pass. Keeps a probe a plain HTTP fact while letting
   *  one vendor check something only it can express. */
  check?: (body: unknown) => string | null;
  /**
   * Statuses that mean HEALTHY for this probe. An UNAUTHENTICATED probe of
   * an authed endpoint answering 401/403 has told us exactly what we asked:
   * it still exists, at this version, and still demands auth. Treating that
   * as drift would page every night and the canary would be muted within a
   * week. 404 is never healthy — that is the version bump we exist to catch.
   *
   * A probe that DOES carry a credential tolerates neither: a 401 there
   * means our own credential broke, which is worth the page.
   */
  healthyStatuses?: number[];
  /**
   * A verdict reached before any HTTP call. `skip` — a credential this
   * probe needs is absent, so it is reported as unasserted rather than
   * silently healthy; a sweep that says "no drift" about a question it
   * never asked is lying. `fail` — the credential exists but could not be
   * used, which is drift in our own plumbing.
   */
  preflight?: { outcome: 'skip' | 'fail'; reason: string; remedy?: string };
}

export interface CanaryFailure {
  probe: string;
  reason: string;
}

export interface CanarySkip {
  probe: string;
  reason: string;
  /** The one concrete thing that would let this probe assert something. It
   *  belongs to the ROOT CAUSE, not the runner: an absent credential and a
   *  rejected one need different sentences. lib/canary-runner reads it. */
  remedy?: string;
}

export interface CanaryResult {
  ok: boolean;
  failures: CanaryFailure[];
  /** Probes actually asserted. Skipped ones are NOT counted, so "9 checked,
   *  9 skipped, 0 failures" can never be read as "18 checked". */
  checked: number;
  skipped: CanarySkip[];
}

const TIMEOUT_MS = 20_000;

async function probeOne(probe: CanaryProbe): Promise<CanaryFailure | null> {
  let res: Response;
  try {
    res = await fetch(probe.url, {
      method: probe.method,
      headers: { 'content-type': 'application/json', ...(probe.headers ?? {}) },
      body: probe.method === 'POST' ? JSON.stringify(probe.body ?? {}) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    // An endpoint that vanished answers nothing at all — that is drift,
    // not silence to be shrugged off.
    return {
      probe: probe.name,
      reason: error instanceof Error ? error.message : String(error),
    };
  }

  // A vendor that announces its own sunset is the cheapest warning we will
  // ever get; treat it as a failure even on a 200 so it reaches a human.
  const deprecation = res.headers.get('deprecation');
  const sunset = res.headers.get('sunset');
  if (deprecation) {
    return {
      probe: probe.name,
      reason: `deprecation announced${sunset ? ` — sunset ${sunset}` : ''}`,
    };
  }

  // A tolerated NON-2xx (401/403/400) means "still there, still wants
  // auth". Usually there is no body worth asserting on — but sometimes
  // there is: DataForSEO answers an unauthenticated call with its normal
  // ENVELOPE, and its v4 (already live) uses an incompatible envelope
  // shape. So a `check` still runs here, on whatever body arrived; only
  // requiredKeys/nonEmptyKeys are skipped, because those describe a
  // success payload that a 401 was never going to carry.
  //
  // A 2xx must NEVER short-circuit: its body is exactly what the shape
  // and `check` assertions exist to read.
  const healthy = probe.healthyStatuses ?? [];
  if (!res.ok && healthy.includes(res.status)) {
    if (!probe.check) return null;
    const body = (await res.json().catch(() => null)) as unknown;
    const complaint = probe.check(body);
    return complaint ? { probe: probe.name, reason: complaint } : null;
  }
  if (!res.ok) {
    // A probe carrying OUR OWN credential never echoes the vendor's body.
    // scripts/contract-canary prints every reason straight to a CI log, and
    // whatever Pipedream chooses to say about a bearer it rejected would be
    // printed verbatim. lib/pipedream's rule — "errors carry HTTP status codes
    // only" — applied at the far end of the same wire. The status and the
    // probe's own name are the whole diagnosis anyway.
    if (probe.headers?.authorization) return { probe: probe.name, reason: `HTTP ${res.status}` };
    const body = (await res.text().catch(() => '')).slice(0, 200).replace(/\s+/g, ' ');
    return { probe: probe.name, reason: `HTTP ${res.status}${body ? `: ${body}` : ''}` };
  }

  // Parsed once for every 200, so a `check` without `requiredKeys` still
  // runs (nesting it under requiredKeys made such a probe silently inert).
  const parsed = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (probe.requiredKeys?.length || probe.nonEmptyKeys?.length || probe.check) {
    if (!parsed || typeof parsed !== 'object') {
      return { probe: probe.name, reason: 'response was not a JSON object' };
    }
  }
  const missing = (probe.requiredKeys ?? []).filter((key) => !(key in (parsed ?? {})));
  if (missing.length > 0) {
    return { probe: probe.name, reason: `missing key(s): ${missing.join(', ')}` };
  }
  const empty = (probe.nonEmptyKeys ?? []).filter((key) => {
    const value = (parsed ?? {})[key];
    return Array.isArray(value) ? value.length === 0 : value == null;
  });
  if (empty.length > 0) {
    return { probe: probe.name, reason: `empty where content is expected: ${empty.join(', ')}` };
  }
  const complaint = probe.check?.(parsed);
  if (complaint) return { probe: probe.name, reason: complaint };
  return null;
}

export async function runCanary(probes: readonly CanaryProbe[]): Promise<CanaryResult> {
  const failures: CanaryFailure[] = [];
  const skipped: CanarySkip[] = [];
  for (const probe of probes) {
    if (probe.preflight) {
      const { outcome, reason, remedy } = probe.preflight;
      // Only a skip carries a remedy — only a skip leaves a question unasked.
      if (outcome === 'skip') skipped.push({ probe: probe.name, reason, remedy });
      else failures.push({ probe: probe.name, reason });
      continue;
    }
    const failure = await probeOne(probe);
    if (failure) failures.push(failure);
  }
  return {
    ok: failures.length === 0,
    failures,
    checked: probes.length - skipped.length,
    skipped,
  };
}

/**
 * The critical endpoints, built from the ONE config so a version bump
 * moves the probe with the client. It carries no TENANT credential — it
 * asserts the CONTRACT (does the endpoint exist, at this version, with
 * this shape), not a tenant's data — and for Google and DataForSEO an
 * endpoint that moved answers 404 to an unauthenticated probe just as
 * loudly as to an authorised one.
 *
 * Pipedream is the exception, and it is measured, not assumed: see
 * pipedreamProbes. Those probes carry our own PLATFORM credential, which
 * is why this builder is async.
 *
 * ponytail: golden-response snapshots and the DataForSEO/Search-Central
 * changelog watch are NOT in this slice — recorded on CVL-87 as deferred,
 * not silently dropped. They need a stored reference per endpoint and a
 * feed reader, and neither is needed for "a version bump pages us".
 */
export async function criticalProbes(): Promise<CanaryProbe[]> {
  return [
    {
      name: 'ads.listAccessibleCustomers',
      url: vendorUrl('google_ads', '/customers:listAccessibleCustomers'),
      method: 'GET',
      healthyStatuses: [200, 401, 403],
    },
    {
      // The amendment's fixture: googleAds:search is POST-only — a GET
      // 404s (measured 2026-08-11), so a 404 here means the VERB moved.
      name: 'ads.googleAdsSearch',
      url: vendorUrl('google_ads', '/customers/0000000000/googleAds:search'),
      method: 'POST',
      // 400 is healthy here too: an unauthenticated POST that reaches the
      // handler is answered by Google's own argument validation, which
      // proves the verb and the version. A 404 means the verb moved.
      healthyStatuses: [200, 400, 401, 403],
      body: { query: 'SELECT campaign.id FROM campaign LIMIT 1' },
    },
    { name: 'gsc.sites', url: vendorUrl('gsc', '/sites'), method: 'GET', healthyStatuses: [200, 401, 403] },
    {
      name: 'ga4.accountSummaries',
      url: vendorUrl('ga4_admin', '/accountSummaries'),
      method: 'GET',
      healthyStatuses: [200, 401, 403],
    },
    {
      name: 'gbp.accounts',
      url: vendorUrl('gbp_accounts', '/accounts'),
      method: 'GET',
      healthyStatuses: [200, 401, 403],
    },
    ...(await pipedreamProbes()),
    ...dataForSeoProbes(),
    modelRosterProbe(),
    githubInstallPageProbe(),
    {
      /**
       * CVL-195 — the Meta Ads MCP, and the one thing about it we can check
       * with no credential at all.
       *
       * NOT a probe of the MCP endpoint itself: that is POST-only and answers
       * 401, which proves it exists but says nothing about its contract. The
       * RFC 9728 resource document is public, and it carries the two facts a
       * client is built against — which authorization server to go to, and
       * which scopes this resource wants. Meta renaming a scope or moving the
       * document is exactly the vendor-schedule drift this canary exists for,
       * and it would otherwise surface as every tenant's authorization
       * silently asking for the wrong thing.
       *
       * Measured 2026-08-18: 200, and `authorization_servers` +
       * `scopes_supported` both present and non-empty. `nonEmptyKeys` because
       * a document that answers `[]` has the right shape and no content, which
       * is what a half-migrated endpoint looks like.
       */
      name: 'meta.mcpResourceMetadata',
      url: vendorUrl('meta_mcp', '/.well-known/oauth-protected-resource/ads'),
      method: 'GET',
      requiredKeys: ['resource', 'authorization_servers', 'scopes_supported'],
      // NO `healthyStatuses`, like openrouter's public `/models`: this
      // document is unauthenticated by design, so a 401 on it would BE the
      // drift, not a tolerated answer. Declaring a tolerance that includes 401
      // — which every authed probe here must — would make this probe unable to
      // see the one failure it exists for.
      check: (body) => {
        const scopes = (body as { scopes_supported?: unknown }).scopes_supported;
        if (!Array.isArray(scopes)) return 'scopes_supported is not a list';
        // The two the read lane is built on. A rename of either is a silent
        // authorization failure for every tenant, so it is named here rather
        // than left to be discovered one consent screen at a time.
        for (const scope of ['ads_read', 'ads_management']) {
          if (!scopes.includes(scope)) return `scope ${scope} is no longer offered`;
        }
        return null;
      },
    },
    {
      /**
       * CVL-254 / CVL-196 — Microsoft Advertising's MCP resource document.
       *
       * The sibling of the Meta probe above, for the same reason and with the
       * same shape: the MCP endpoint itself is POST-only and answers 401,
       * which proves it exists and says nothing about its contract. The RFC
       * 9728 document is public and carries the two facts a client is built
       * against — which authorization server to go to, and which scopes this
       * resource wants.
       *
       * Measured 2026-08-19: 200, `resource` echoing the endpoint,
       * `authorization_servers` naming Entra FIRST (and, unusually,
       * `accounts.google.com` second), and `scopes_supported` carrying
       * `https://ads.microsoft.com/msads.manage` and `offline_access` — which
       * is exactly what Microsoft's own setup guide tells a client to ask for.
       *
       * THE SCOPE CHECK IS THE POINT, not the 200. A rename of `msads.manage`
       * is a silent authorization failure for every tenant on this lane, and
       * the consent screen is where it would otherwise be discovered, one
       * customer at a time.
       */
      name: 'microsoftAds.mcpResourceMetadata',
      url: vendorUrl('microsoft_ads_mcp', '/.well-known/oauth-protected-resource'),
      method: 'GET',
      requiredKeys: ['resource', 'authorization_servers', 'scopes_supported'],
      // No `healthyStatuses`, same as Meta's: this document is unauthenticated
      // by design, so a 401 on it would BE the drift rather than a tolerated
      // answer.
      // The two facts are read from `MCP_RESOURCE_EXPECTATIONS`, not typed
      // here: a scope identifier and an issuer are vendor strings, and
      // `94-contract-canary` scans every module in `lib/` except
      // `vendor-endpoints.ts` for exactly those. Keeping them in the one
      // config file is the rule, not a way around the test.
      check: (body) => {
        const want = MCP_RESOURCE_EXPECTATIONS.microsoft_ads_mcp!;
        const scopes = (body as { scopes_supported?: unknown }).scopes_supported;
        if (!Array.isArray(scopes)) return 'scopes_supported is not a list';
        for (const scope of want.scopes) {
          if (!scopes.includes(scope)) return `scope ${scope} is no longer offered`;
        }
        const servers = (body as { authorization_servers?: unknown }).authorization_servers;
        if (!Array.isArray(servers) || servers.length === 0) return 'authorization_servers is empty';
        // `discoverMcpAuth` takes the FIRST. This resource advertises two, so
        // the order is load-bearing rather than incidental: a day when the
        // other issuer leads is a day every Microsoft consent goes to the
        // wrong authorization server.
        if (!String(servers[0]).startsWith(want.issuerPrefix)) {
          return `authorization_servers no longer leads with Entra: ${String(servers[0])}`;
        }
        return null;
      },
    },
    // CVL-230 — four vendors were declared here and probed by nothing, and a
    // vendor with no probe raises NEITHER count, so no reading of them could
    // show it. `316` matches the two registries against each other.
    //
    // Every status AND every control below is measured against the live
    // vendor, 2026-08-18: "404 means the path moved" is worth nothing until a
    // bogus path is shown to actually 404.
    {
      // Load-bearing since CVL-93's App client and CVL-151's CRO fix-PR
      // rules, which open customer pull requests through it. The root is the
      // API's own index of the URL templates the client builds from.
      // Control: root -> 200, `/nope-not-a-path` -> 404.
      //
      // The `check` is the point, and it runs on a tolerated non-2xx as well
      // as on a 200: a shared Actions runner gets 403s (60 unauthenticated
      // req/hour per IP), so without a body assertion this probe would be
      // counted in `checked` while asserting only "not 404" — and a 403 saying
      // "Requires authentication" would read identically to a rate limit. The
      // rate-limit wording is GitHub's documented envelope rather than one
      // reproduced here, so a red on that string is a loud daily false alarm
      // at worst, which is the side to err on.
      //
      // NOT asserted, because the obvious guess is wrong: the
      // `X-GitHub-Api-Version` pin. GitHub ignores an unknown version —
      // `1999-01-01` returned 200 on the root AND on
      // `/repos/octocat/Hello-World` — so no unauthenticated probe can page us
      // when it is retired. That needs GitHub's changelog.
      name: 'github.root',
      url: vendorUrl('github'),
      method: 'GET',
      healthyStatuses: [200, 401, 403],
      requiredKeys: ['current_user_url', 'repository_url'],
      check: (body) => {
        const b = body as Record<string, unknown> | null;
        if (b && typeof b.repository_url === 'string') return null; // the 200 index
        const message = typeof b?.message === 'string' ? b.message : '';
        if (/rate limit/i.test(message)) return null; // the tolerated 403
        return `refused with something other than a rate limit: ${message.slice(0, 80) || 'no message'}`;
      },
    },
    {
      // CVL-17 — GitLab, load-bearing the moment a customer connects one: the
      // snippet-install merge request is built against `/api/v4`.
      //
      // GitLab pins its major in the PATH, so unlike GitHub this IS probeable
      // without a credential and a retirement WOULD page us. Measured
      // 2026-08-18: `/api/v4/version` -> 401 `{"message":"401 Unauthorized"}`;
      // control `/api/v4/nope-not-a-path` -> 404. So a 404 here means the
      // version segment moved, which is the whole assertion.
      //
      // `/version` rather than `/projects`, which the client actually calls:
      // `/projects` answers 200 `[]` unauthenticated (the public project
      // list), and a 200 with an empty body is indistinguishable from a
      // landing page. A 401 is a handler saying it exists.
      name: 'gitlab.version',
      url: vendorUrl('gitlab', '/version'),
      method: 'GET',
      healthyStatuses: [200, 401],
    },
    {
      // Same fixture shape as `ads.googleAdsSearch`: an unauthenticated call
      // that REACHES the handler proves the path, the verb and the version.
      // Measured 401; control `/properties/0:noSuchMethod` -> 404, so a 404
      // here really does mean `v1beta` or `:runReport` moved. Property `0`
      // cannot resolve to a real property.
      name: 'ga4.runReport',
      url: vendorUrl('ga4_data', '/properties/0:runReport'),
      method: 'POST',
      healthyStatuses: [200, 400, 401, 403],
      body: {},
    },
    {
      // Measured 401; control `/accounts/0/nope` -> 404. Same reading as ga4.
      name: 'gbp.locations',
      url: vendorUrl('gbp_info', '/accounts/0/locations'),
      method: 'GET',
      healthyStatuses: [200, 401, 403],
    },
    {
      // GET, never POST: a POST here sends real mail to real subscribed
      // members.
      //
      // THE CONTROL FAILED and the probe is narrowed to what survived it.
      // Resend authenticates BEFORE routing — `/emails`, `/domains`,
      // `/api-keys` and `/zzz` all answer the identical 401, only `/` answers
      // 200 — so this probe CANNOT see a moved path and does not claim to.
      // What it asserts is the refusal ENVELOPE, which is a real contract: the
      // client reads `statusCode` and `name`, so a reshape breaks that reader
      // silently and this is what says so. Said out loud because a liveness
      // ping wearing a contract probe's name is what 316 was written about.
      name: 'resend.emails',
      url: vendorUrl('resend', '/emails'),
      method: 'GET',
      healthyStatuses: [200, 401, 403],
      check: (body) => {
        const b = body as Record<string, unknown> | null;
        if (!b || typeof b !== 'object') return 'refusal was not a JSON object';
        if (b.statusCode === undefined && b.name === undefined) return null; // a 200 body, shape unknown
        return typeof b.statusCode === 'number' && typeof b.name === 'string'
          ? null
          : 'the refusal envelope no longer carries statusCode + name, which the client reads';
      },
    },
  ];
}

/**
 * CVL-96 — DataForSEO, the vendor CVL-87 was written about ("if DataForSEO
 * goes v3→v4 we would never find out").
 *
 * MEASURED 2026-08-13: **v4 already exists**, and it answers with a
 * different envelope — `{status, error:{code, message}}` where v3 answers
 * `{status_code, status_message}`. Our client reads the v3 shape, and
 * DataForSEO returns a normal envelope even on an unauthenticated 401. So
 * the probe asserts the SHAPE, not merely that the path resolves: the day
 * v3 starts answering in v4's shape, every reader in the repo breaks
 * silently, and this is what says so.
 *
 * This is the "golden-response snapshot diff" CVL-87 deferred to this
 * ticket, in the form that survives contact with maintenance — the handful
 * of keys the client actually reads, rather than a stored file that goes
 * stale and gets muted.
 *
 * ponytail: manual §6 probe B also lists `/serp/google/locations` — "location
 * codes can be withdrawn (Russia and Belarus were), re-validate every
 * tenant's code" — and that probe is NOT here. It cannot be: this sweep holds
 * no tenant credential (the paragraph above says why) and no database handle,
 * so it can neither read the location list, which needs auth, nor the tenant
 * codes to check against it. A probe asserting only the envelope shape of
 * that path would repeat what `dataforseo.serp.taskPost` already asserts.
 *
 * What a withdrawn code actually produces is a PER-TASK 404xx refusal inside
 * an otherwise-OK `task_post` envelope, and the rank batch now reads those
 * (dataforseo-rank-batch's `unstampRefused`): the keyword is reported
 * unmeasured with the provider named as the refuser, and nothing is charged.
 * The upgrade — a per-tenant re-validation that names the withdrawn market
 * BEFORE the night's POST — belongs in the batch's own pre-flight, where the
 * credential and the tenant both exist, not in this sweep.
 */
/**
 * CVL-15 — the GitHub App INSTALLATION PAGE, which is a different host and a
 * different contract from `api.github.com`.
 *
 * The page an owner is actually sent to is `/apps/<slug>/installations/new`,
 * and the slug is `CONVERTLYFT_GITHUB_APP_SLUG`. With no App configured there
 * is no slug, and the one thing this probe must not do is point at a guess:
 * `github.com/apps/convertlyft` either 404s or belongs to someone else, and a
 * canary that goes green against a stranger's page is worse than no canary.
 *
 * So it SKIPS, with the remedy naming the variable — which is exactly what
 * CVL-230's skip arm is for, and the skip is counted, never silently absent.
 * The day the App exists this probe starts asserting the real page with no
 * further change here.
 */
export function githubInstallPageProbe(): CanaryProbe {
  const slug = process.env.CONVERTLYFT_GITHUB_APP_SLUG;
  const probe: CanaryProbe = {
    name: 'github.appInstallPage',
    url: vendorUrl('github_web', `/apps/${slug ?? ''}/installations/new`),
    method: 'GET',
    // GitHub answers the installation page with a redirect to a login when
    // nobody is signed in — which is the page existing, told a different way.
    // A 404 is the slug being wrong, and that is the drift worth catching.
    healthyStatuses: [200, 302, 401],
  };
  if (slug) return probe;
  return {
    ...probe,
    url: vendorUrl('github_web'),
    preflight: {
      outcome: 'skip',
      reason: 'no GitHub App slug configured, so there is no installation page to probe',
      remedy: 'set CONVERTLYFT_GITHUB_APP_SLUG (CVL-15, owner-gated) and this probe asserts the real page',
    },
  };
}

export function dataForSeoProbes(): CanaryProbe[] {
  const envelopeShape = (body: unknown): string | null => {
    const envelope = body as Record<string, unknown> | null;
    if (!envelope || typeof envelope !== 'object') {
      return 'response was not a JSON object';
    }
    if (typeof envelope.status_code !== 'number') {
      // The exact signature of the v4 envelope arriving on a v3 path.
      const v4 = 'error' in envelope && 'status' in envelope ? ' (looks like the v4 envelope)' : '';
      return `envelope has no numeric status_code${v4} — the client reads the v3 shape`;
    }
    if (typeof envelope.status_message !== 'string') {
      return 'envelope has no status_message — the client reads the v3 shape';
    }
    return null;
  };

  return [
    {
      name: 'dataforseo.serp.taskPost',
      url: vendorUrl('dataforseo', '/serp/google/organic/task_post'),
      method: 'POST',
      body: [],
      // Unauthenticated by design (the sweep holds no tenant credentials):
      // 401 proves the path exists at this version AND carries the envelope
      // we assert on. A 404 is the version move we exist to catch.
      healthyStatuses: [200, 401],
      check: envelopeShape,
    },
    {
      name: 'dataforseo.labs.searchIntent',
      url: vendorUrl('dataforseo', '/dataforseo_labs/google/search_intent/live'),
      method: 'POST',
      body: [],
      healthyStatuses: [200, 401],
      check: envelopeShape,
    },
    {
      name: 'dataforseo.backlinks.summary',
      url: vendorUrl('dataforseo', '/backlinks/summary/live'),
      method: 'POST',
      body: [],
      healthyStatuses: [200, 401],
      check: envelopeShape,
    },
  ];
}

/** What the sweep says when it holds no Pipedream credentials. It names the
 *  variables and the measurement, because "skipped" without a reason is the
 *  same silence this probe exists to break. */
const PIPEDREAM_UNCONFIGURED =
  'PIPEDREAM_CLIENT_ID/SECRET/PROJECT_ID absent — unauthenticated the catalog answers 404 to every slug, real or invented (measured 2026-08-15), so these assert nothing.';

/** The two remediations, which are NOT interchangeable. An absent credential
 *  is fixed by setting it; a rejected one is already set, and sending the
 *  owner to set it again is a wrong instruction on the only night they read
 *  the alert. Which one a skip carries is decided by the root cause below. */
const PIPEDREAM_SECRETS_ABSENT =
  'Set the secrets on Convertlyft/convertlyft (gh secret set PIPEDREAM_CLIENT_ID / PIPEDREAM_CLIENT_SECRET / PIPEDREAM_PROJECT_ID) or remove this step.';
const PIPEDREAM_MINT_REFUSED =
  'The credentials ARE present and the mint was refused — pipedream.auth carries the status; that credential is the fix, not the secrets.';

/**
 * The slug probe's actual assertion. "HTTP 200" alone is not one: vendors
 * retire an identifier gracefully, by keeping the old one resolving, so a
 * renamed app served behind its old slug would answer 200 and this canary
 * would stay quiet through exactly the drift it exists to catch. The
 * measurement this recalibration rests on recorded the answer, not just the
 * status — all seven slugs came back with `name_slug` equal to the slug asked
 * for (2026-08-15) — which turns the probe from "the route answers" into "the
 * route answers about the thing we asked for".
 *
 * MEASURED 2026-08-15, and it is why this reads two levels down: a 200 is
 * `{data: {name_slug, ...}}` and a 404 is `{error}`. So this assertion is also
 * the envelope check for `/v1/apps` — the day Pipedream flattens or renames
 * that wrapper, every slug probe says so on the same run.
 *
 * The served value is quoted back only if it looks like a slug: a reason is
 * printed to a log, and vendor prose does not belong there (google-transport's
 * vendorErrorToken discipline).
 */
function servesSlug(slug: string): (body: unknown) => string | null {
  return (body) => {
    const served = (body as { data?: { name_slug?: unknown } } | null)?.data?.name_slug;
    if (served === slug) return null;
    const named = typeof served === 'string' && /^[a-z0-9_]{1,60}$/.test(served) ? served : '(none)';
    return `200 but data.name_slug is ${named}, not ${slug} — the app was renamed and the old slug still resolves, or the envelope moved`;
  };
}

/**
 * CVL-126 — one probe per provider slug we depend on, the Connect transport,
 * and the Connect API version pin. AUTHENTICATED, recalibrated under CVL-87.
 *
 * A slug rename is invisible until a customer clicks Connect and gets a
 * 404 — a support ticket, at night, from the person who just decided to
 * trust us. These probes were unauthenticated, on the assumption that the
 * catalog is public. MEASURED 2026-08-15 against the live API, it is not:
 * unauthenticated, `GET /v1/apps/{slug}` answers 404 to every slug —
 * `google_search_console` and an invented `definitely_not_a_real_slug_xyz`
 * alike — so the probes carried zero signal, and the sweep's first real run
 * reported six known-false drifts (CVL-87, 2026-08-13). With the platform
 * bearer all seven slugs answer 200 and an invented slug still answers 404,
 * which is what a 404 here now means.
 *
 * The transport probe hit `/connect/probe/accounts` — "probe" being a
 * made-up project id, which is why it answered 404 "route not found". With
 * the real project id it answers 401 unauthenticated and 200 authenticated.
 *
 * Because these carry OUR platform credential, 401/403 is not tolerated
 * here: it would mean that credential broke, which is worth the page. The
 * Google and DataForSEO probes stay unauthenticated and keep tolerating it.
 */
export async function pipedreamProbes(): Promise<CanaryProbe[]> {
  let auth: { token: string; projectId: string } | null = null;
  let rootCause: CanaryProbe['preflight'];
  try {
    auth = await pipedreamPlatformAuth();
    if (!auth) {
      rootCause = {
        outcome: 'skip',
        reason: PIPEDREAM_UNCONFIGURED,
        remedy: PIPEDREAM_SECRETS_ABSENT,
      };
    }
  } catch (error) {
    // Credentials present, mint refused: our own platform credential broke.
    // The message carries a status code and no value — lib/pipedream's rule,
    // now honoured on EVERY throw from the mint, a malformed 200 included.
    rootCause = {
      outcome: 'fail',
      reason: `platform token mint failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  // ONE root cause, ONE line. Stamping the same verdict onto every probe below
  // printed nine identical lines from a single failed mint — and this module's
  // header names that exact risk ("a canary that is expensive to maintain gets
  // muted"), with CVL-87's 2026-08-13 comment as the case study in six
  // repeated lines being enough. So the mint becomes its own probe, and the
  // rest report as unasserted-because-upstream, pointing at it.
  const downstream: CanaryProbe['preflight'] = rootCause
    ? {
        outcome: 'skip',
        reason: 'pipedream.auth yielded no platform token — see that probe',
        // Inherited, so the CI verdict names the fix for what actually happened.
        remedy: rootCause.outcome === 'fail' ? PIPEDREAM_MINT_REFUSED : PIPEDREAM_SECRETS_ABSENT,
      }
    : undefined;
  // No healthyStatuses: authenticated, only a 2xx is health. The environment
  // pin rides along exactly as lib/pipedream's connectFetch sends it — the
  // Connect route answers 400 "Environment missing" without it (measured
  // 2026-08-15), and a probe that does not send what production sends is not
  // probing production.
  const base = {
    method: 'GET' as const,
    headers: auth
      ? { authorization: `Bearer ${auth.token}`, 'x-pd-environment': pipedreamEnvironment() }
      : undefined,
    preflight: downstream,
  };
  return [
    // Present only when there is something to say: with a token in hand the
    // mint has already proved itself, and a probe that re-POSTs the credential
    // endpoint to say so would be traffic for nothing.
    ...(rootCause
      ? [
          {
            name: 'pipedream.auth',
            url: vendorUrl('pipedream', '/oauth/token'),
            method: 'POST' as const,
            preflight: rootCause,
          },
        ]
      : []),
    {
      ...base,
      // Transport availability: the Connect route this deployment actually
      // uses. The project id is never invented — with no config there is no
      // id, and the probe is skipped rather than pointed at a guess.
      name: 'pipedream.transport',
      url: vendorUrl('pipedream', auth ? `/connect/${auth.projectId}/accounts` : '/connect'),
    },
    ...[...PIPEDREAM_APP_SLUGS.connectable, ...PIPEDREAM_APP_SLUGS.meta_reference].map((slug) => ({
      ...base,
      name: `pipedream.slug.${slug}`,
      url: vendorUrl('pipedream', `/apps/${slug}`),
      check: servesSlug(slug),
    })),
    {
      // The Connect API version pin (the PRD's vendor-pin exception): the
      // base carries /v1, so a Pipedream major would move this path.
      ...base,
      name: 'pipedream.connectApiVersion',
      url: vendorUrl('pipedream', '/apps'),
      check: () =>
        VENDOR_ENDPOINTS.pipedream.version === 'v1'
          ? null
          : `Connect API pin moved to ${String(VENDOR_ENDPOINTS.pipedream.version)} — re-verify the transport paths`,
    },
  ];
}

/**
 * The roster check: every model the routing registry can select must still
 * exist at the vendor. A model quietly retired is a 3am run failing on a
 * name nobody changed — this is where that surfaces.
 *
 * Expressed as a `check` on the probe rather than a synthetic key, so the
 * failure reads as what it is ("models missing from the vendor list") and
 * the probe stays a plain HTTP fact.
 */
export function modelRosterProbe(): CanaryProbe {
  const wanted = [...new Set(Object.values(OPERATOR_MODEL_ROUTING).map((c) => c.model))];
  return {
    name: 'openrouter.roster',
    url: vendorUrl('openrouter', '/models'),
    method: 'GET',
    requiredKeys: ['data'],
    check: (body) => {
      const available = new Set(
        ((body as { data?: Array<{ id?: string }> })?.data ?? []).map((m) => m.id),
      );
      const missing = wanted.filter((model) => !available.has(model));
      return missing.length > 0 ? `models missing from the vendor list: ${missing.join(', ')}` : null;
    },
  };
}
