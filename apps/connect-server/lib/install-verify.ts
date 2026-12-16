/**
 * PROVING THIS INSTALL WORKS — not that "some data arrived".
 *
 * §8 and `docs/DESIGN.md` §14a Bundle A ask for a nonce round-trip. This is it,
 * and the shape of it was decided by what the frozen tracker and the frozen
 * collector actually do, which is not what the obvious design assumes.
 *
 * WHY THE NONCE CANNOT RIDE A REAL PAGEVIEW, measured 2026-08-27 in
 * `packages/tracker/src/tracker.ts`:
 *   - a pageview sends `path: location.pathname` (line 1324) — no query string,
 *     so `?cvl_verify=<nonce>` is gone before the event is built;
 *   - `scrubUrl` (line 505) drops every query parameter not on `ALLOWED_PARAMS`
 *     (UTM, click ids, search terms), so it cannot be smuggled in either.
 * The tag is frozen and `/api/ingest` is untouchable, so a nonce that travels
 * out through the customer's page and back through an event is not available to
 * us. Saying so is better than shipping something that looks like a round trip
 * and is really a timestamp comparison.
 *
 * SO THE ROUND TRIP GOES TO THE COLLECTOR DIRECTLY, and it proves more than the
 * page-based one would have:
 *
 *   1. We read the owner's real homepage and find the tag, and read the key OUT
 *      OF THE PAGE. That is "this site".
 *   2. We POST one synthetic event to the REAL collector carrying THAT key and
 *      a fresh nonce as its `event_id`.
 *   3. `/api/ingest` authenticates the key BEFORE anything else
 *      (`.archive/web/app/api/ingest/route.ts:176`) — 401 for a key it does not
 *      know, 403 for a revoked one — and answers `202 {event_id}` when it does.
 *      Our nonce coming back is the collector saying "this key is live here".
 *
 * So a green verification means: the tag on this page carries this workspace's
 * key, and that key is accepted by the collector the tag posts to. A tag copied
 * from another site fails at step 1; a revoked key fails at step 3. Neither
 * failure is reachable by "some data arrived".
 *
 * AND THE PROBE STORES NOTHING. It is sent under `INSTALL_VERIFY_USER_AGENT`,
 * which contains `Bot`, which matches `packages/db/src/ua-denylist.ts` — the ONE
 * denylist shared by the tracker and the collector. Ingest's bot branch
 * (route.ts:220) answers 202 and writes NO ROW, NO SESSION and NO LEDGER ENTRY.
 * Measured against production the same day, on the Convertlyft Demo workspace:
 *
 *   status 202, body {"event_id":"f11880ac-…"}
 *   events in that workspace before: 16   after: 16
 *   rows anywhere carrying that event_id: 0
 *
 * That is §8 item 2 — "mark the verification hit as excluded" — implemented by
 * the collector rather than by our restraint, and `install-detect.test.ts`
 * fails if the agent string ever stops matching the shared list.
 *
 * THE HOMEPAGE READ CANNOT CAUSE AN EVENT EITHER. It is one HTTP GET. No
 * JavaScript is executed, so the tag on the page never runs.
 */

import { INSTALL_VERIFY_USER_AGENT, detectStack, type StackReport } from './install-detect.ts';
import { isRealTagKey } from '../../../packages/db/src/tag-key.ts';
import {
  navigationVerdict,
  type AddressLookup,
} from '../../../packages/operator/src/ssrf-guard.ts';
import { pinnedFetch } from '../../../packages/operator/src/pinned-fetch.ts';

/**
 * Where the tag posts. Overridable so a staging deployment verifies against its
 * own collector rather than production's — the tag's `data-endpoint` attribute
 * is the same escape hatch on the client side.
 */
export const DEFAULT_COLLECTOR = 'https://convertlyft.example/api/ingest';

/**
 * THE TYPED ERROR TAXONOMY (§8 item 3). Plausible names every install failure
 * and attaches a message, a recommendation and a link, enforced at compile
 * time. These are the codes; the words live in
 * `apps/web-w7/lib/install/faults.ts`, and `install-faults.test.ts` fails if
 * either side grows a case the other does not have.
 *
 * WHY THE WORDS ARE NOT HERE: this service must not hold owner-facing copy that
 * the room cannot restyle, and the room must not be able to invent a failure
 * the server cannot produce. Two lists, one test, no drift — the same
 * arrangement `install-verify-surface.test.ts` already keeps between the
 * dashboard and the MCP tool.
 */
export const INSTALL_FAULTS = [
  'no_site_url',
  'site_unreachable',
  'site_blocked',
  'site_error',
  'site_not_html',
  'tag_absent',
  'tag_wrong_key',
  'tag_key_unread',
  'collector_unknown_key',
  'collector_key_revoked',
  'collector_ingest_disabled',
  'collector_unreachable',
  'collector_nonce_mismatch',
  'site_not_public',
  'nothing_received',
  'silent_for_a_day',
] as const;

export type InstallFault = (typeof INSTALL_FAULTS)[number];

export interface SiteRead {
  readonly status: number;
  readonly finalUrl: string;
  readonly html: string;
  readonly headers: Readonly<Record<string, string>>;
}

export type SiteReadResult = { ok: true; read: SiteRead } | { ok: false; fault: InstallFault };

/* [removed when published: a note that named a real site or a private business detail]
 *  past this we are reading a download, not a page. */
const MAX_HTML_BYTES = 2_000_000;
const FETCH_TIMEOUT_MS = 15_000;

/** A redirect chain longer than this is a loop or a tarpit, not a homepage. */
const MAX_HOPS = 5;

/**
 * THE SSRF BOUNDARY, and it is two things, not one.
 *
 * FIRST: the caller may only pass the workspace's OWN recorded `site_url`,
 * never a URL from the request body. Same rule `heatmap-routes.ts` keeps.
 *
 * SECOND, AND IT IS THE ONE THAT ACTUALLY MATTERS HERE: the recorded value is
 * itself owner-supplied, so "it came from the row" proves nothing about where
 * it points. An owner who set `site_url` to `http://169.254.169.254/` — or to
 * `http://127.0.0.1:8788/` — would be asking THIS PROCESS, which holds the
 * database credentials and every tenant's keys, to go and fetch it. So every
 * hop is judged by `packages/operator/src/ssrf-guard.ts` — the same guard the
 * heatmap capture cron uses, not a second opinion — which resolves names and
 * refuses loopback, RFC1918, CGNAT, link-local and unique-local in every
 * spelling inet_aton accepts.
 *
 * REDIRECTS ARE FOLLOWED BY HAND FOR THAT REASON. `redirect: 'follow'` would
 * let a perfectly public address 302 to `127.0.0.1` with nothing in between to
 * say no — which the guard's own header names as the exact defeat of a
 * write-time check. Each hop is judged before it is requested.
 */
export async function readSite(
  url: string,
  fetchImpl: typeof fetch = pinnedFetch as typeof fetch, // SEC-03
  lookup?: AddressLookup,
): Promise<SiteReadResult> {
  let res: Response;
  let target = url;
  try {
    for (let hop = 0; ; hop += 1) {
      const verdict = await navigationVerdict(target, lookup);
      if (!verdict.allow) return { ok: false, fault: 'site_not_public' };
      if (hop >= MAX_HOPS) return { ok: false, fault: 'site_unreachable' };

      res = await fetchImpl(target, {
        redirect: 'manual',
        headers: { 'user-agent': INSTALL_VERIFY_USER_AGENT, accept: 'text/html,*/*' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (res.status < 300 || res.status > 399) break;
      const next = res.headers.get('location');
      if (next === null || next === '') break;
      target = new URL(next, target).toString();
    }
  } catch {
    return { ok: false, fault: 'site_unreachable' };
  }
  // 401/403/429 is a firewall refusing OUR reader, which is a different thing
  // to tell an owner than "your site is down" — they can allow us through.
  if (res.status === 401 || res.status === 403 || res.status === 429) {
    return { ok: false, fault: 'site_blocked' };
  }
  if (!res.ok) return { ok: false, fault: 'site_error' };

  const type = res.headers.get('content-type') ?? '';
  if (type !== '' && !/text\/html|application\/xhtml/i.test(type)) {
    return { ok: false, fault: 'site_not_html' };
  }
  let html: string;
  try {
    html = await res.text();
  } catch {
    return { ok: false, fault: 'site_unreachable' };
  }
  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key] = value;
  });
  return {
    ok: true,
    read: {
      status: res.status,
      // `redirect: 'manual'` leaves `res.url` as the last request's URL, which
      // is what we want: the hop we actually read.
      finalUrl: res.url === '' ? target : res.url,
      html: html.slice(0, MAX_HTML_BYTES),
      headers,
    },
  };
}

export interface CollectorProbe {
  /** Our nonce, and the collector's `event_id` for the synthetic event. */
  readonly nonce: string;
  readonly collector: string;
  readonly status: number | null;
  /** True only when the collector answered 202 AND echoed our nonce back. */
  readonly accepted: boolean;
  readonly fault: InstallFault | null;
  /**
   * Whether anything could have been written. Always false: the agent string
   * matches the collector's shared bot denylist, so the 202 is an
   * acknowledgement and not a row. Carried in the payload so the ROOM can say
   * it to the owner rather than the owner having to trust us.
   */
  readonly stored: false;
}

/**
 * One synthetic event to the real collector, under the excluded agent.
 *
 * `visitor_id` is a fixed sentinel rather than a random id: nothing is stored,
 * so nothing needs to be unique, and a constant makes this request identifiable
 * in a collector log by eye.
 */
export async function probeCollector(
  args: {
    readonly publicKey: string;
    readonly nonce: string;
    readonly collector?: string;
    readonly now?: Date;
  },
  fetchImpl: typeof fetch = pinnedFetch as typeof fetch, // SEC-03
): Promise<CollectorProbe> {
  const collector = args.collector ?? DEFAULT_COLLECTOR;
  const body = JSON.stringify({
    event_key: 'install_verify',
    visitor_id: 'cvl-install-verify',
    workspace_key: args.publicKey,
    occurred_at: (args.now ?? new Date()).toISOString(),
    properties: { nonce: args.nonce, producer: 'cvl_install_verify' },
    event_id: args.nonce,
  });

  let res: Response;
  try {
    res = await fetchImpl(collector, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'user-agent': INSTALL_VERIFY_USER_AGENT },
      body,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return {
      nonce: args.nonce,
      collector,
      status: null,
      accepted: false,
      fault: 'collector_unreachable',
      stored: false,
    };
  }

  const base = { nonce: args.nonce, collector, status: res.status, stored: false } as const;
  if (res.status === 401) return { ...base, accepted: false, fault: 'collector_unknown_key' };
  if (res.status === 403) return { ...base, accepted: false, fault: 'collector_key_revoked' };
  if (res.status === 410 || res.status === 409) {
    return { ...base, accepted: false, fault: 'collector_ingest_disabled' };
  }
  if (!res.ok) return { ...base, accepted: false, fault: 'collector_unreachable' };

  let echoed: string | null = null;
  try {
    const parsed: unknown = JSON.parse(await res.text());
    if (parsed !== null && typeof parsed === 'object') {
      const record = parsed as { event_id?: unknown; disabled?: unknown };
      if (record.disabled === true) {
        return { ...base, accepted: false, fault: 'collector_ingest_disabled' };
      }
      if (typeof record.event_id === 'string') echoed = record.event_id;
    }
  } catch {
    echoed = null;
  }
  // THE ROUND TRIP CLOSES HERE, and only here. A 202 alone proves the collector
  // is up; our own nonce coming back proves it answered THIS request about THIS
  // key, which is what "some data arrived" can never say.
  if (echoed !== args.nonce) {
    return { ...base, accepted: false, fault: 'collector_nonce_mismatch' };
  }
  return { ...base, accepted: true, fault: null };
}

export interface VerificationReport {
  readonly checkedAt: string;
  readonly site: StackReport | null;
  readonly probe: CollectorProbe | null;
  /** The first thing that went wrong, or null when nothing did. */
  readonly fault: InstallFault | null;
}

/**
 * The whole check, in the order that produces the most useful first failure.
 * The page is read first because "the tag is not on the page" is a better
 * answer than "the key is fine" when both are true.
 */
export async function verifyInstall(
  args: {
    readonly siteUrl: string | null;
    readonly publicKey: string;
    readonly nonce: string;
    readonly collector?: string;
    readonly now?: Date;
    readonly lookup?: AddressLookup;
  },
  fetchImpl: typeof fetch = pinnedFetch as typeof fetch, // SEC-03
): Promise<VerificationReport> {
  const checkedAt = (args.now ?? new Date()).toISOString();
  if (args.siteUrl === null || args.siteUrl.trim() === '') {
    return { checkedAt, site: null, probe: null, fault: 'no_site_url' };
  }

  const read = await readSite(args.siteUrl, fetchImpl, args.lookup);
  if (!read.ok) return { checkedAt, site: null, probe: null, fault: read.fault };

  const site = detectStack({
    url: args.siteUrl,
    finalUrl: read.read.finalUrl,
    status: read.read.status,
    html: read.read.html,
    headers: read.read.headers,
    publicKey: args.publicKey,
  });

  if (site.tag.state === 'absent') {
    return { checkedAt, site, probe: null, fault: 'tag_absent' };
  }
  // CVL-500: a tag with no REAL key on it (tag-key.ts isRealTagKey) says nothing about whose it is. findTag answers
  // "present, not ours" with key null for our own legacy `?k=` or `/k/<key>/` line, a preload link or another
  // vendor's tracker.js, and reads a malformed or cut-short key as it is; none of those is another site's key.
  if (!site.tag.matchesWorkspace && !isRealTagKey(site.tag.key)) {
    return { checkedAt, site, probe: null, fault: 'tag_key_unread' };
  }
  if (!site.tag.matchesWorkspace && site.tag.key !== args.publicKey) {
    // The hardest install failure to self-diagnose: a snippet copied from
    // somewhere else. It looks installed and reports nothing, forever.
    return { checkedAt, site, probe: null, fault: 'tag_wrong_key' };
  }

  const probe = await probeCollector(
    { publicKey: args.publicKey, nonce: args.nonce, collector: args.collector, now: args.now },
    fetchImpl,
  );
  return { checkedAt, site, probe, fault: probe.fault };
}
