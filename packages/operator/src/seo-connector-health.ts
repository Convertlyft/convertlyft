import type { AdapterToken } from './seo-connectors';

/**
 * SEO S3 (CVL-91) — the owner-facing connector vocabulary and the health probe.
 *
 * Two honesty jobs live here:
 *  1. FAILURE COPY. A stale or failed connector says "we cannot measure this
 *     yet", never "no effect" / "no change" — that distinction is the CVL-90
 *     voice law (a missing measurement is not a measured null result). Every
 *     vault/adapter non-token state maps to one plain-words connector state.
 *  2. HEALTH PROBE incl. the CSP-blocked-beacon check. A hostile site CSP can
 *     kill CVL's own pixel and GA4's collection beacon while GSC and CrUX keep
 *     reporting from Google's side. If we did not detect that, the ledger would
 *     silently degrade to "insufficient sample" — which reads as "nothing
 *     happened", the exact confident lie the product exists to avoid.
 */

export interface ConnectorCopy {
  state: AdapterToken['status'];
  canMeasure: boolean;
  headline: string;
}

/** Plain-words copy for a connector state. The opener is fixed for every
 *  non-token state — "We cannot measure this yet" — and the tail names the one
 *  concrete thing that would fix it. Never "no effect". */
export function connectorStateCopy(
  state: AdapterToken['status'],
  providerLabel: string,
): ConnectorCopy {
  switch (state) {
    case 'token':
      return { state, canMeasure: true, headline: `${providerLabel} is connected and reporting.` };
    case 'needs_reauth':
      return {
        state,
        canMeasure: false,
        headline: `We cannot measure this yet — ${providerLabel} needs to be reconnected.`,
      };
    case 'needs_selection':
      return {
        state,
        canMeasure: false,
        headline: `We cannot measure this yet — choose which ${providerLabel} property to read.`,
      };
    case 'disconnected':
      return {
        state,
        canMeasure: false,
        headline: `We cannot measure this yet — ${providerLabel} is not connected.`,
      };
    case 'unavailable':
      return {
        state,
        canMeasure: false,
        headline: `We cannot measure this yet — ${providerLabel} is temporarily unreachable.`,
      };
  }
}

// ── Health probe ────────────────────────────────────────────────────────────

/** beacon = a client-side collector on the tenant's page (CVL's pixel, GA4's
 *  gtag), which a hostile CSP can block. pull = a server-side read from Google
 *  (GSC, CrUX, the GA4 Data API), which the tenant's CSP cannot touch. */
export type ConnectorKind = 'beacon' | 'pull';

export interface ConnectorProbeInput {
  provider: string;
  kind: ConnectorKind;
  /** Whether the connector's token/binding is usable (from adapter getToken). */
  tokenReachable: boolean;
  /** For a beacon connector: the origin the beacon posts to. */
  beaconOrigin?: string;
  /** Reason label to use when tokenReachable is false (else 'connector_down'). */
  reason?: string;
}

export interface ConnectorHealth {
  provider: string;
  reachable: boolean;
  reason: string;
}

/**
 * Whether a page's CSP permits a beacon to `beaconOrigin`. A deliberately
 * conservative parser for this slice: connect-src (falling back to
 * default-src) governs a beacon POST; absent → unrestricted → allowed; 'none' →
 * blocked; '*' → allowed. Otherwise the origin must be listed (exact, or a
 * `*.host` wildcard).
 *
 * `pageOrigin` is what makes `'self'` answerable. Without it, `'self'` blocks —
 * CVL's ingest and GA4's collector are third-party to the tenant's page, so a
 * bare `'self'` policy is exactly the block this detects. With it, a
 * first-party install (`data-endpoint="/api/ingest"`, which the tracker
 * supports) is correctly admitted. Passing it does NOT short-circuit the
 * policy: `'none'`, or a host list that omits the page's own origin, still
 * blocks a same-origin beacon, and skipping the parse for same-origin was a
 * false negative on the check whose whole job is "can the pixel report".
 */
/**
 * One matcher, asked a different question by each caller. CVL-104 needed
 * `script-src` alongside CVL-91's `connect-src`, and a second copy of the
 * source-token handling would mean a fix to one silently missing the other.
 *
 * `fallbacks` is the directive chain in CSP precedence order, most specific
 * first. Absent → unrestricted → allowed; `'none'` → blocked; `*` → allowed.
 *
 * `pageOrigin` is what makes `'self'` answerable. Without it, `'self'` blocks —
 * our tag and our ingest are third-party to the tenant's page, so a bare
 * `'self'` policy is exactly the block this detects.
 *
 * CVL-104 round 3 — every case below was a FALSE BLOCKED found by review, which
 * is the damaging direction: it tells an owner whose policy already admits us
 * to go and edit it.
 *
 *  - **Several policies.** `Headers.get` comma-joins repeated headers, and two
 *    CSP headers is an ordinary shape (framework middleware plus a CDN or
 *    security plugin). They are separate policies and ALL of them must admit
 *    us; joined into one string the comma glued onto a source token and the
 *    origin compare failed.
 *  - **First occurrence wins.** A repeated directive inside one policy is
 *    ignored by browsers after the first; `Map.set` was keeping the last.
 *  - **Scheme sources.** `script-src https:` admits every https URL. It was
 *    read as an unknown token and refused.
 *  - **Wildcard port.** `https://host:*` threw in `new URL` and refused.
 */
export interface CspDecision {
  allowed: boolean;
  /** The directive that decided it, so a fix can name the right one. */
  directive: string | null;
  /**
   * `'strict-dynamic'` makes browsers IGNORE host and scheme sources in a
   * script directive — only nonce/hash-bearing scripts load, and our tag
   * carries neither. Adding an origin to such a policy does nothing, so the
   * advice has to change even though the verdict does not.
   */
  strictDynamic: boolean;
}

function parsePolicy(policy: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const name = tokens[0]!.toLowerCase();
    // First occurrence wins, per CSP — a later duplicate is ignored.
    if (!directives.has(name)) directives.set(name, tokens.slice(1));
  }
  return directives;
}

function sourceMatches(raw: string, target: URL, pageOrigin?: string): boolean {
  // Keywords are case-insensitive too: `'SELF'` blocked where a browser allows.
  const src = /^'[^']*'$/.test(raw) ? raw.toLowerCase() : raw;
  if (src === "'self'") return pageOrigin !== undefined && pageOrigin === target.origin;
  const s = src.replace(/^['"]|['"]$/g, '');
  // Scheme-source: `https:` admits every https URL; `http:` also admits https.
  if (/^[a-z][a-z0-9+.-]*:$/i.test(s)) {
    const scheme = s.toLowerCase();
    if (scheme === target.protocol) return true;
    return scheme === 'http:' && target.protocol === 'https:';
  }
  // A wildcard port means any port on that host.
  const noPort = s.replace(/:\*$/, '');
  try {
    if (new URL(noPort).origin === target.origin) return true;
  } catch {
    /* not an absolute-origin source token — fall through to host checks */
  }
  // Hosts are case-insensitive. Without this, `script-src CONVERTLYFT.EXAMPLE` and
  // `script-src *.CONVERTLYFT.EXAMPLE` were read as blocking — a false blocked, on
  // a policy that admits us.
  const bare = noPort.replace(/^https?:\/\//i, '').toLowerCase();
  const host = target.host.toLowerCase();
  const hostname = target.hostname.toLowerCase();
  if (bare === host || bare === hostname) return true;
  if (bare.startsWith('*.')) {
    const suffix = bare.slice(1); // ".example.com"
    if (hostname.endsWith(suffix)) return true;
  }
  return false;
}

/** Decide one policy. */
function decideOne(
  policy: string,
  fallbacks: readonly string[],
  target: URL,
  pageOrigin?: string,
): CspDecision {
  const directives = parsePolicy(policy);
  let name: string | null = null;
  let sources: string[] | undefined;
  for (const candidate of fallbacks) {
    sources = directives.get(candidate);
    if (sources) {
      name = candidate;
      break;
    }
  }
  if (!sources) return { allowed: true, directive: null, strictDynamic: false };
  const strictDynamic = sources.includes("'strict-dynamic'");
  if (sources.includes("'none'")) return { allowed: false, directive: name, strictDynamic };
  // CVL-219: `'strict-dynamic'` makes browsers IGNORE every host and scheme
  // source in a script directive — only nonce- or hash-bearing scripts load,
  // and our tag carries neither. So a policy naming our origin next to
  // `'strict-dynamic'` does not admit us, and reporting `allowed` there was a
  // missed detection on Google's own recommended pattern.
  //
  // `*` is checked AFTER this for the same reason: a wildcard is a host source
  // too, and strict-dynamic ignores it as thoroughly as it ignores a name.
  if (strictDynamic && SCRIPT_DIRECTIVES.has(name ?? '')) {
    return { allowed: false, directive: name, strictDynamic };
  }
  if (sources.includes('*')) return { allowed: true, directive: name, strictDynamic };
  const allowed = sources.some((src) => sourceMatches(src, target, pageOrigin));
  return { allowed, directive: name, strictDynamic };
}

export function cspDecide(
  csp: string | null,
  fallbacks: readonly string[],
  targetOrigin: string,
  pageOrigin?: string,
): CspDecision {
  if (!csp) return { allowed: true, directive: null, strictDynamic: false };
  let target: URL;
  try {
    target = new URL(targetOrigin);
  } catch {
    return { allowed: false, directive: null, strictDynamic: false };
  }
  // Repeated headers arrive comma-joined. Each is its own policy and every one
  // of them has to admit us — the browser applies the intersection.
  const decisions = csp
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => decideOne(p, fallbacks, target, pageOrigin));
  const blocking = decisions.find((d) => !d.allowed);
  if (blocking) return blocking;
  return {
    allowed: true,
    directive: decisions.find((d) => d.directive)?.directive ?? null,
    strictDynamic: decisions.some((d) => d.strictDynamic),
  };
}

/**
 * Directives where `'strict-dynamic'` has meaning. It is a SCRIPT keyword: in
 * `connect-src` it is inert, and treating it as blocking there would refuse a
 * beacon the browser allows.
 */
const SCRIPT_DIRECTIVES = new Set(['script-src-elem', 'script-src', 'default-src']);

/** The directive chain that governs a beacon POST. */
export const CSP_CONNECT_CHAIN = ['connect-src', 'default-src'] as const;
/** The chain that governs loading a `<script src>`; elem overrides script-src. */
export const CSP_SCRIPT_CHAIN = ['script-src-elem', 'script-src', 'default-src'] as const;

/** Whether a page's CSP permits a beacon to `beaconOrigin` — "can the pixel REPORT". */
export function cspAllowsBeacon(
  csp: string | null,
  beaconOrigin: string,
  pageOrigin?: string,
): boolean {
  return cspDecide(csp, CSP_CONNECT_CHAIN, beaconOrigin, pageOrigin).allowed;
}

/**
 * Whether a page's CSP permits LOADING our tag — "can the pixel RUN AT ALL".
 * A policy that refuses `tracker.js` never gets far enough to report, so this
 * is a different failure from the beacon one with a different fix.
 */
export function cspAllowsScript(
  csp: string | null,
  scriptOrigin: string,
  pageOrigin?: string,
): boolean {
  return cspDecide(csp, CSP_SCRIPT_CHAIN, scriptOrigin, pageOrigin).allowed;
}

/**
 * Per-connector reachability. A beacon connector is unreachable when a hostile
 * CSP blocks its origin even though its token is fine — labelled
 * 'csp_blocks_beacon', never returned as a silently empty result. Pull
 * connectors ignore the CSP entirely.
 */
export function probeConnectors(
  inputs: ConnectorProbeInput[],
  csp: string | null,
): ConnectorHealth[] {
  return inputs.map((input) => {
    if (!input.tokenReachable) {
      return { provider: input.provider, reachable: false, reason: input.reason ?? 'connector_down' };
    }
    if (input.kind === 'beacon' && input.beaconOrigin && !cspAllowsBeacon(csp, input.beaconOrigin)) {
      return { provider: input.provider, reachable: false, reason: 'csp_blocks_beacon' };
    }
    return { provider: input.provider, reachable: true, reason: 'ok' };
  });
}
