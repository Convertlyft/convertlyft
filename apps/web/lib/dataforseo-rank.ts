
/**
 * CVL-96 — what a SERP response is allowed to say about a tenant, and what
 * a depth setting costs before the owner confirms it.
 *
 * Nothing here calls the vendor. It is pure so that the honesty rules —
 * which are the actual product — can be tested exhaustively without paying
 * for a SERP.
 */

import { siteFields } from '../seo-serp-site.mjs';

/** One page of results. Since 2025-09-19 the vendor bills per page. */
export const SERP_PAGE_SIZE = 10;

/**
 * The PINNED SNAPSHOT - a fallback, not the source of truth.
 *
 * MEASURED 2026-08-13 by three `task_post` calls against the live account,
 * one keyword, varying only depth:
 *
 *   depth=10  (1 page)   envelope cost 0.0006
 *   depth=20  (2 pages)  envelope cost 0.0012
 *   depth=100 (10 pages) envelope cost 0.0060
 *
 * That settles the conflict the ticket flagged between two vendor sources
 * on additional-page pricing: PURELY LINEAR at this tier - no first-page
 * premium, no bulk discount on later pages. The account's own live price
 * map agreed exactly (`price.serp.task_post.priority_normal`).
 *
 * A quote should be built from the LIVE map (free, one pre-flight call),
 * because this line goes stale the moment the vendor reprices - as it did
 * by ~20% on 2026-07-01. When the live map is unavailable the quote still
 * works, but it says out loud that it is quoting a pinned number it has
 * not re-checked today.
 *
 * Neither number ever meters spend. The ledger is written only from the
 * envelope's own `cost`.
 */
export const SERP_TASK_POST_USD_PER_PAGE_PINNED = 0.0006;
export const SERP_PRICE_PINNED_AT = '2026-08-13';

/** The manual's repricing ladder: within +/-2% proceed and re-pin; beyond
 *  it, halt this tenant's paid pulls and escalate rather than quietly
 *  spending more of their money than we quoted. */
export const REPRICE_TOLERANCE = 0.02;

export type RepriceVerdict =
  | { action: 'proceed'; drift: number }
  | { action: 'halt_tenant'; drift: number; reason: string }
  | { action: 'page_contract_drift'; reason: string };

/** Compare the live map against the pin. `livePerPage` is null when the
 *  path is missing from the map, which is contract drift, not a price. */
export function checkSerpReprice(livePerPage: number | null): RepriceVerdict {
  if (livePerPage === null || !Number.isFinite(livePerPage) || livePerPage <= 0) {
    return {
      action: 'page_contract_drift',
      reason: 'the SERP task_post price is missing from the vendor price map',
    };
  }
  const drift =
    (livePerPage - SERP_TASK_POST_USD_PER_PAGE_PINNED) / SERP_TASK_POST_USD_PER_PAGE_PINNED;
  if (Math.abs(drift) <= REPRICE_TOLERANCE) return { action: 'proceed', drift };
  return {
    action: 'halt_tenant',
    drift,
    reason: `the provider's price moved ${(drift * 100).toFixed(1)}% from what we quoted`,
  };
}

/**
 * The vendor's own ceiling on a task-mode SERP (manual §4: depth ≤700 task,
 * ≤200 live). Above it the request is refused, and a refusal arrives as a
 * failed task that reads to an owner like their site could not be measured —
 * so the bound is applied here, at the boundary, where it can still be
 * explained as a configuration limit.
 */
export const MAX_SERP_TASK_DEPTH = 700;

/**
 * The Google domain every task is bought against, sent EXPLICITLY rather
 * than left to the vendor's default.
 *
 * `se_domain` is the fourth field of manual §5(b)'s tuple — a valid one we
 * did not ask for returns a genuinely different SERP and nothing errors —
 * and it is the only one of the four with nothing else standing behind it:
 * location, language and device are all pinned by the request. Naming it in
 * the request is what makes the reply checkable against something.
 *
 * ponytail: one domain for the whole platform, so it lives here rather than
 * on `seo_rank_targets`. Sending it changes nothing today (google.com is the
 * vendor's own default for this endpoint) — it makes the check possible. The
 * upgrade path, the day a tenant is tracked on google.ae, is a column beside
 * `location_code` and this constant becoming its default.
 */
export const SERP_SE_DOMAIN = 'google.com';

/** Depth must land on a page boundary — the vendor sells pages, and a
 *  request for 35 is billed and returned as 40. Rounding UP is the honest
 *  direction: the owner is quoted what they will actually be charged. */
export function pagesForDepth(depth: number): number {
  if (!Number.isFinite(depth) || depth <= 0) return 1;
  return Math.min(Math.ceil(depth / SERP_PAGE_SIZE), MAX_SERP_TASK_DEPTH / SERP_PAGE_SIZE);
}

export function normaliseDepth(depth: number): number {
  return pagesForDepth(depth) * SERP_PAGE_SIZE;
}

export interface SerpQuote {
  /** What the owner asked for, snapped to what they will be billed for. */
  depth: number;
  pages: number;
  keywords: number;
  runsPerMonth: number;
  usdPerRun: number;
  usdPerMonth: number;
  /** True when the rate came from the vendor's live map, not the pin. */
  live: boolean;
  /** Shown WITH the number: a quote whose basis is invisible is a promise. */
  basis: string;
}

/**
 * The quote an owner sees BEFORE confirming a depth change — the ticket's
 * one hard requirement on this surface. Depth is the largest cost lever in
 * the integration and it also decides whether the product works at all: at
 * the vendor default of 10, a site ranking 40th reports "not in the top 10"
 * forever.
 */
export function quoteSerpBatch(input: {
  keywords: number;
  depth: number;
  runsPerMonth: number;
  /** From the account's live price map. Omit ONLY when that free pre-flight
   *  call failed - the quote then says it is using a pinned number. */
  usdPerPage?: number | null;
}): SerpQuote {
  const pages = pagesForDepth(input.depth);
  const count = (value: number): number =>
    Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  const keywords = count(input.keywords);
  const runsPerMonth = count(input.runsPerMonth);
  const live =
    typeof input.usdPerPage === 'number' &&
    Number.isFinite(input.usdPerPage) &&
    input.usdPerPage > 0
      ? input.usdPerPage
      : null;
  const rate = live ?? SERP_TASK_POST_USD_PER_PAGE_PINNED;
  const usdPerRun = keywords * pages * rate;
  return {
    depth: pages * SERP_PAGE_SIZE,
    pages,
    keywords,
    runsPerMonth,
    usdPerRun,
    usdPerMonth: usdPerRun * runsPerMonth,
    live: live !== null,
    basis: live
      ? `the provider's price today: $${rate} per keyword per page of ` +
        `${SERP_PAGE_SIZE} results, standard queue`
      : `pinned ${SERP_PRICE_PINNED_AT}, not re-checked today: $${rate} per keyword ` +
        `per page of ${SERP_PAGE_SIZE} results, standard queue`,
  };
}

// ── What a SERP is allowed to say ──────────────────────────────────────────

/**
 * The two rank fields are NOT interchangeable, and picking the wrong one
 * makes the product lie. MEASURED against a live response, 2026-08-13:
 *
 *   rank_group    per-BLOCK-TYPE position. For organic items it is the
 *                 organic position — a clean 1,2,3,…,96.
 *   rank_absolute the global slot across every block on the page, so local
 *                 packs and "people also ask" consume numbers: the same 96
 *                 organic results carried absolutes 4,5,6,7,9,10,…,112.
 *
 * At depth=20 a real response held organic positions 1–19 at absolute
 * ranks 4–24. Bounding on `rank_absolute <= 20` would have dropped organic
 * positions 17, 18 and 19 — reporting "not seen in the top 20" about a site
 * sitting at organic 18. Everything below therefore bounds and reports on
 * `rank_group`, which is also what an owner means by "where do I rank".
 */
export interface SerpItem {
  type: string;
  /** A block's own rows — the questions inside a "people also ask", for
   *  instance. Absent on the blocks that have none. */
  items?: Array<{ title?: string }>;
  /** Position within this block type. For organic, the organic rank. */
  rank_group?: number;
  /** Position across ALL blocks. Not a rank an owner would recognise. */
  rank_absolute?: number;
  domain?: string;
  url?: string;
  /** Organic results: the result's own title and snippet, as Google showed them. */
  title?: string;
  description?: string;
}

/**
 * A rank observation. There is no "not ranking" variant, and that is the
 * point: we bought N results, so the only honest thing to say about a
 * domain we did not find is that we did not see it within N.
 */
export type RankObservation =
  | { kind: 'ranked'; position: number; url: string | null }
  | { kind: 'not_seen_within'; depth: number };

/** Compare hosts without punishing a www prefix or a trailing dot. */
function normaliseDomain(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^www\./, '');
}

/** Organic results only, and only those inside the depth we paid for —
 *  bounded on `rank_group` (see the SerpItem note: `rank_absolute` counts
 *  local packs and PAA boxes, so bounding on it silently drops real organic
 *  results near the bottom of the purchased depth). */
function organicWithin(items: readonly SerpItem[], depth: number): SerpItem[] {
  const limit = normaliseDepth(depth);
  return items
    .filter(
      (item) =>
        item.type === 'organic' && typeof item.rank_group === 'number' && item.rank_group <= limit,
    )
    .sort((a, b) => a.rank_group! - b.rank_group!)
    // CVL-621: each result by the site behind it, never Google's goto redirect (seo-serp-site.mjs, as the room reads it).
    .map((item) => {
      const site = siteFields(item);
      return { ...item, domain: site.domain ?? undefined, url: site.url ?? undefined };
    });
}

export function rankOf(
  items: readonly SerpItem[],
  targetDomain: string,
  depth: number,
): RankObservation {
  const target = normaliseDomain(targetDomain);
  for (const item of organicWithin(items, depth)) {
    if (item.domain && normaliseDomain(item.domain) === target) {
      return { kind: 'ranked', position: item.rank_group!, url: item.url ?? null };
    }
  }
  return { kind: 'not_seen_within', depth: normaliseDepth(depth) };
}

/** The plain-words rendering. The owner never sees the union. */
export function rankSentence(observation: RankObservation, depth: number): string {
  return observation.kind === 'ranked'
    ? `Position ${observation.position}.`
    : `Not seen in the top ${observation.depth ?? normaliseDepth(depth)}.`;
}

export interface CompetitorSighting {
  domain: string;
  position: number;
  url: string | null;
  /** What the result said about itself on that page (CVL-382): the rival's own words, free. */
  title: string | null;
  snippet: string | null;
}

/**
 * Every other domain on the SERP we already paid for — competitor rank is
 * free, because it is the same response. Bounded by the purchased depth for
 * the same reason a tenant's own rank is.
 */
export function competitorsWithin(
  items: readonly SerpItem[],
  targetDomain: string,
  depth: number,
): CompetitorSighting[] {
  const target = normaliseDomain(targetDomain);
  const seen = new Set<string>();
  const out: CompetitorSighting[] = [];
  for (const item of organicWithin(items, depth)) {
    if (!item.domain) continue;
    const domain = normaliseDomain(item.domain);
    if (domain === target || seen.has(domain)) continue;
    seen.add(domain);
    out.push({
      domain,
      position: item.rank_group!,
      url: item.url ?? null,
      title: typeof item.title === 'string' ? item.title.slice(0, 300) : null,
      snippet: typeof item.description === 'string' ? item.description.slice(0, 500) : null,
    });
  }
  return out;
}

/** The page types Google is rewarding for this query — the on-page/intent
 *  instrument that feeds S7, not competitive trivia. */
export function itemTypesOn(items: readonly SerpItem[]): string[] {
  return [...new Set(items.map((item) => item.type).filter(Boolean))].sort();
}

/**
 * The "people also ask" questions on a result page (S24).
 *
 * Read off a reply already bought, exactly like `itemTypesOn`. NOTHING IS
 * INFERRED: a block with no rows yields nothing, because a question we made
 * up is the worst thing to put in a brief — the owner would answer it.
 *
 * THERE IS A SECOND COPY OF THIS RULE in
 * `src/dashboard/seo/page-brief.js`, because that module is plain JavaScript
 * that the staging bundle vendors and cannot import a `.ts` file (the same
 * boundary `internals/evidence.js` documents). `seo-page-brief.test.ts` pins
 * the two to the same answer, so a change to one that the other does not
 * follow turns red rather than drifting quietly.
 */
export function questionsOn(items: readonly SerpItem[] | undefined): string[] {
  const out: string[] = [];
  for (const item of items ?? []) {
    if (item?.type !== 'people_also_ask') continue;
    for (const row of item.items ?? []) {
      const title = typeof row?.title === 'string' ? row.title.trim() : '';
      if (title !== '') out.push(title);
    }
  }
  return [...new Set(out)];
}

// ── Labs claims, and the two labels that keep them honest ─────────────────

/**
 * ETV is a MODEL, and it appears next to the one number CVL uniquely holds
 * for real — pixel sessions. Every rendering of it carries the vendor's own
 * words, verbatim, so nobody reads a projection as a measurement. This is
 * the highest-risk honesty surface in the integration.
 */
const ETV_LABEL =
  'estimated traffic volume — calculated as the product of CTR and search volume ' +
  '(the search-data provider’s estimate)';

/**
 * The provenance tag the numeric-fidelity gate reads. A `modelled` value
 * rendered without "estimated" plus its model owner blocks publication, so
 * the tag travels with the number rather than beside it.
 */
export type EvidenceClass = 'measured' | 'indexed' | 'modelled';

export type LabsFreshness = 'fresh' | 'stale';

/**
 * Labs is an in-house database that REFRESHES WEEKLY, while a SERP rank is
 * hours old. Rendering the two side by side without saying which is which
 * manufactures movement that never happened, so every Labs-derived claim
 * carries its own `last_updated_time` and an age.
 *
 * The weekly figure is the operator manual's
 * (`.claude/skills/cvl-conversion-operator/reference/dataforseo.md`), which is
 * authoritative here; CVL-96's own ticket text says "30-90 days" and is
 * wrong. The manual also names the trap this guards against: a Labs delta
 * can be a database refresh rather than a market move.
 */
export interface LabsClaim<T> {
  value: T;
  lastUpdatedTime: string;
  ageDays: number;
  freshness: LabsFreshness;
  /** measured / indexed / modelled. Read by the fidelity gate. */
  evidence: EvidenceClass;
  /** The sentence that must travel with it. */
  label: string;
}

/** One refresh cycle. Beyond it the stored figure has had at least one
 *  chance to move while we were not looking, so it must not be shown
 *  beside a same-day rank as though it were current. */
export const LABS_STALE_AFTER_DAYS = 7;

export function stampLabsClaim<T>(
  value: T,
  lastUpdatedTime: string,
  nowIso: string,
  evidence: EvidenceClass = 'indexed',
): LabsClaim<T> {
  const then = Date.parse(lastUpdatedTime);
  const now = Date.parse(nowIso);
  // An unparseable timestamp is not "fresh" — we do not know how old it is,
  // and a claim of unknown age must not read as a current one.
  const ageDays =
    Number.isNaN(then) || Number.isNaN(now)
      ? Number.POSITIVE_INFINITY
      : Math.max(0, Math.floor((now - then) / 86_400_000));
  const freshness: LabsFreshness = ageDays > LABS_STALE_AFTER_DAYS ? 'stale' : 'fresh';
  const age = Number.isFinite(ageDays)
    ? `from the search database, last updated ${ageDays} day${ageDays === 1 ? '' : 's'} ago`
    : 'from the search database; we cannot tell how old this is';
  return {
    value,
    lastUpdatedTime,
    ageDays,
    freshness,
    evidence,
    label: evidence === 'modelled' ? `${ETV_LABEL}; ${age}` : age,
  };
}

/**
 * The ONLY way to obtain an ETV figure from this module.
 *
 * ETV is the vendor's own arithmetic and contains zero observed visits,
 * yet it lands next to CVL's pixel sessions — the one number we hold for
 * certain. So it is never returned bare: the value, its model owner, the
 * word "estimated" and its age come out together, and a caller that wants
 * the number has already got the label.
 */
export function etvClaim(
  value: number,
  lastUpdatedTime: string,
  nowIso: string,
): LabsClaim<number> {
  return stampLabsClaim(value, lastUpdatedTime, nowIso, 'modelled');
}

/**
 * The manual's fifth case, and it is a trap: `result` present with
 * `items_count: 0` while `se_results_count > 0` means the SERP existed and
 * nothing parsed. That is OUR parse failure, and reporting it as a ranking
 * would be the purest form of the lie this module exists to prevent.
 */
export function isParseFailure(input: {
  itemsCount: number;
  seResultsCount: number;
}): boolean {
  return input.itemsCount === 0 && input.seResultsCount > 0;
}
