
/**
 * CVL-96 S8b seam 2 — THE LINK GAP, IN ONE CALL.
 *
 * CVL-264 ENDED THE WAIT, and it ended it the way the closing paragraph of
 * this header asked for rather than by adding an import. `0066` created
 * `seo_link_gap_pulls` and `seo_link_gaps`; `dataforseo-link-gap-run.ts` buys
 * the pull, meters it through CVL-86's existing ceiling and writes those rows;
 * `rankBatchRunner` calls it on the tenant's weekly slot. A figure an owner
 * reads now comes out of a SELECT, which is what this file refused to ship
 * without.
 *
 * `/backlinks/domain_intersection/live` takes a `targets` object rather than a
 * target, and that is the whole point of this file: the question "which sites
 * link to my competitors and not to me" is ONE request covering up to twenty
 * rivals with our site excluded (U6), not one request per rival. At $0.024 per request plus
 * $0.000036 per row (MEASURED 2026-08-16 from the account's own live price map,
 * `backlinks.domain_intersection.live.priority_normal`), twenty separate calls
 * would cost twenty times the request charge to answer the same question worse
 * — each pair in isolation, with no way to see who links to three rivals and
 * none of them.
 *
 * THE CAP IS TWENTY AND IT IS MEASURED, not read off a docs page. Against the
 * free sandbox, 20 targets answered `20000 Ok.`; 21 came back as a per-task
 * `40501 Invalid Field: 'targets'` INSIDE a 20000 envelope — manual §1's "#1
 * trap", the failure that looks like an empty result to anyone reading the
 * envelope alone. So the cap is applied here, before the request leaves, and
 * the competitors it excludes are NAMED rather than silently dropped.
 *
 * WHAT THIS FILE STILL DELIBERATELY DOES NOT DO: fetch, meter, or persist.
 * That boundary is unchanged and it is why `-run.ts` is a separate file — the
 * request shape, the cap and the reply reading are assertable against a fixture
 * with no vendor, no clock and no database. What changed is only that the
 * things it does not do now exist somewhere, so a caller no longer has to
 * choose between a sentence built from a return value and no sentence at all.
 */

export const BACKLINKS_DOMAIN_INTERSECTION_PATH = '/backlinks/domain_intersection/live';

/**
 * How many referring domains one pull asks for, and therefore what the ceiling
 * gate is quoted against. CVL-264.
 *
 * The vendor charges per request PLUS per row, so an unbounded `limit` is an
 * unbounded price and the gate below would be quoting a number it cannot
 * honour. 100 is the number the request sends and the number the quote is
 * computed from — one constant, so the two cannot disagree.
 */
export const LINK_GAP_ROW_LIMIT = 100;

interface PriceEntry {
  cost_type: string;
  cost: number;
}

export interface LinkGapQuote {
  /** The most this pull can cost: one request plus `LINK_GAP_ROW_LIMIT` rows. */
  usdMax: number;
  perRequestUsd: number;
  perResultUsd: number;
}

/**
 * The price for this endpoint, from the account's own live map — never a
 * number pinned in this file. CVL-264, and the reason is `dataforseo-backlinks.ts`'s:
 * a path missing from the map is contract drift, and spending at a rate we
 * remembered rather than one the vendor is quoting is how a ceiling stops
 * being one.
 *
 * `null` when either cost type is absent. There is no partial answer here: a
 * per-request price without a per-row price cannot bound a pull that buys rows.
 */
export function linkGapPrice(price: Record<string, unknown> | null): LinkGapQuote | null {
  const node = (
    price as {
      backlinks?: { domain_intersection?: { live?: { priority_normal?: PriceEntry[] } } };
    } | null
  )?.backlinks?.domain_intersection?.live?.priority_normal;
  if (!Array.isArray(node)) return null;
  const at = (type: string): number | null => {
    const entry = node.find((row) => row?.cost_type === type);
    return typeof entry?.cost === 'number' && Number.isFinite(entry.cost) ? entry.cost : null;
  };
  const perRequestUsd = at('per_request');
  const perResultUsd = at('per_result');
  if (perRequestUsd === null || perResultUsd === null) return null;
  return {
    usdMax: perRequestUsd + perResultUsd * LINK_GAP_ROW_LIMIT,
    perRequestUsd,
    perResultUsd,
  };
}

/**
 * MEASURED 2026-08-16: 20 targets → task `20000`; 21 targets → task `40501
 * Invalid Field: 'targets'` inside a `20000` envelope. The docs say the same:
 * up to 20 `targets`, and up to 10 `exclude_targets` (we send one).
 */
export const MAX_INTERSECTION_TARGETS = 20;

/**
 * U6 — HOW THE QUESTION WAS ASKED, stored on every pull (`asked_as`, 0217).
 *
 * Rivals in `targets`, our site in `exclude_targets`. The provider documents
 * that as "the referring domains that link to targets but don't link to
 * exclude_targets", and names this endpoint as the one for a link gap. Until
 * U6 our site went into the targets as slot 1 and the reader dropped every
 * row that linked to it; a pull stored that way (asked_as null) is never read
 * as an answer.
 */
export const LINK_GAP_ASKED_AS = 'rivals-excluding-site';

export interface LinkGapRequest {
  /** The single request body. One element: one call, by construction. */
  payload: [Record<string, unknown>];
  /** Index → rival domain, as sent. The reply is read back through this map. */
  targets: Map<number, string>;
  /**
   * Competitors that did not fit. Named because the alternative is an owner
   * being shown a link gap that quietly omits the rival they care about, with
   * nothing on the page saying so.
   */
  dropped: string[];
}

/** A domain as the provider wants it: no `www.`, no trailing dot. */
const bare = (domain: string): string => domain.trim().toLowerCase().replace(/\.$/, '').replace(/^www\./, '');

/**
 * Build the one request. Rivals fill slots 1..20 in the order given — the
 * owner's own ordering, not a ranking of ours — and our site is excluded.
 */
export function linkGapRequest(
  tenantDomain: string,
  competitors: readonly string[],
  opts?: { limit?: number },
): LinkGapRequest {
  const tenant = bare(tenantDomain);
  const seen = new Set<string>([tenant]);
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const raw of competitors) {
    const domain = bare(raw);
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    if (kept.length < MAX_INTERSECTION_TARGETS) kept.push(domain);
    else dropped.push(domain);
  }
  const targets = new Map<number, string>(kept.map((domain, index) => [index + 1, domain]));
  return {
    payload: [
      {
        targets: Object.fromEntries(targets),
        exclude_targets: [tenant],
        // Wave 4 (A): ranks on the 0–100 scale the backlink lists use. A
        // documented request field; it changes the scale, not the price.
        rank_scale: 'one_hundred',
        ...(opts?.limit === undefined ? {} : { limit: opts.limit }),
      },
    ],
    targets,
    dropped,
  };
}

/** One row of the reply. MEASURED shape: a map keyed by our own target index,
 *  plus a summary carrying how many of those targets this referring domain
 *  links to. */
export interface LinkGapItem {
  domain_intersection?: Record<string, { target?: string; rank?: number; backlinks_spam_score?: number } | undefined>;
  summary?: { intersections_count?: number };
}

/** One task result, as the client hands it back. The rows are its `items`
 *  (the documented reply); the result itself is never a row. */
export interface LinkGapResult {
  targets?: Record<string, string>;
  total_count?: number;
  items_count?: number;
  items?: LinkGapItem[] | null;
}

export interface LinkGapRow {
  /** The site doing the linking. */
  referringDomain: string;
  /** Which of our targets it links to, by domain. */
  linksTo: string[];
  /** Competitors it links to that we are missing — the gap itself. Every
   *  target is a rival and the provider left out what links to us, so this is
   *  every rival it links to. */
  missingFrom: string[];
  /** Wave 4 (A): the data source's spam score for this site, 0–100, the
   *  highest across the rivals it links to; null when the reply had none. */
  spam: number | null;
  /** Its rank, 0–100; null when the reply had none. */
  rank: number | null;
}

/**
 * THE QUALITY OF ONE LINKING SITE, from the reply we already bought. Each
 * per-rival entry carries `backlinks_spam_score` and `rank` (documented
 * fields of domain_intersection items). We keep the HIGHEST spam score across
 * a site's entries — the worst reading, so a site never looks cleaner than
 * one of its own entries says — and the highest rank. No number, no score:
 * null, never 0. The room's copy is seo-link-gap-quality.mjs; both are pinned
 * by tests/seo-w4-link-gap-spam.test.ts.
 */
export function linkGapQuality(entries: ReadonlyArray<{ rank?: unknown; backlinks_spam_score?: unknown } | undefined>): {
  spam: number | null;
  rank: number | null;
} {
  const most = (key: 'rank' | 'backlinks_spam_score'): number | null => {
    const nums = entries
      .map((e) => e?.[key])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    return nums.length === 0 ? null : Math.max(...nums);
  };
  return { spam: most('backlinks_spam_score'), rank: most('rank') };
}

/**
 * Read the reply into "who links to a rival and not to us". Every row the
 * provider returns is kept, with two exceptions, both fail-closed:
 *
 * THE NAME. The referring domain is not a field of the row; it is
 * `domain_intersection[i].target`, repeated inside each per-target entry. A
 * row whose entries carry no name, or two different ones, is DROPPED — we
 * cannot say which site the link came from.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * owner's site in his own link gap (CVL-264's harm). Without our domain the
 * question cannot be checked, and nothing is reported.
 */
export function readLinkGap(
  results: readonly LinkGapResult[],
  targets: ReadonlyMap<number, string>,
  tenantDomain: string,
): LinkGapRow[] {
  const tenant = bare(tenantDomain ?? '');
  if (tenant === '') return [];
  const rows: LinkGapRow[] = [];
  for (const item of results.flatMap((result) => (Array.isArray(result?.items) ? result.items : []))) {
    const entries = Object.entries(item?.domain_intersection ?? {});
    const names = new Set(
      entries
        .map(([, entry]) => (typeof entry?.target === 'string' ? entry.target.toLowerCase() : null))
        .filter((name): name is string => name !== null),
    );
    if (names.size !== 1) continue;
    const referringDomain = [...names][0]!;
    if (bare(referringDomain) === tenant) continue;
    const linksTo = entries
      .map(([key]) => targets.get(Number(key)))
      .filter((domain): domain is string => domain !== undefined);
    if (linksTo.length === 0) continue;
    rows.push({ referringDomain, linksTo, missingFrom: [...linksTo], ...linkGapQuality(entries.map(([, e]) => e)) });
  }
  return rows;
}
