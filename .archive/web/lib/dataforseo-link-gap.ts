import 'server-only';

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
 * link to my competitors and not to me" is ONE request covering the tenant and
 * up to nineteen rivals, not one request per rival. At $0.024 per request plus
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
 * Invalid Field: 'targets'` inside a `20000` envelope.
 */
export const MAX_INTERSECTION_TARGETS = 20;

/** The tenant is always target 1, so "did this referring domain link to us?"
 *  is a fixed key rather than a search through the reply. */
export const TENANT_TARGET_INDEX = 1;

export interface LinkGapRequest {
  /** The single request body. One element: one call, by construction. */
  payload: [Record<string, unknown>];
  /** Index → domain, as sent. The reply is read back through this map. */
  targets: Map<number, string>;
  /**
   * Competitors that did not fit. Named because the alternative is an owner
   * being shown a link gap that quietly omits the rival they care about, with
   * nothing on the page saying so.
   */
  dropped: string[];
}

/**
 * Build the one request. The tenant takes slot 1 and competitors fill 2..20 in
 * the order given — the owner's own ordering, not a ranking of ours.
 */
export function linkGapRequest(
  tenantDomain: string,
  competitors: readonly string[],
  opts?: { limit?: number },
): LinkGapRequest {
  const room = MAX_INTERSECTION_TARGETS - 1;
  const seen = new Set<string>([tenantDomain.trim().toLowerCase()]);
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const raw of competitors) {
    const domain = raw.trim().toLowerCase();
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    if (kept.length < room) kept.push(domain);
    else dropped.push(domain);
  }
  const targets = new Map<number, string>([[TENANT_TARGET_INDEX, tenantDomain.trim().toLowerCase()]]);
  kept.forEach((domain, index) => targets.set(index + 2, domain));
  return {
    payload: [
      {
        targets: Object.fromEntries([...targets].map(([index, domain]) => [index, domain])),
        ...(opts?.limit === undefined ? {} : { limit: opts.limit }),
      },
    ],
    targets,
    dropped,
  };
}

/** One item of the reply. MEASURED shape: a map keyed by our own target index,
 *  plus a summary carrying how many of those targets this referring domain
 *  links to. */
export interface LinkGapItem {
  domain_intersection?: Record<string, { target?: string } | undefined>;
  summary?: { intersections_count?: number };
}

export interface LinkGapRow {
  /** The site doing the linking. */
  referringDomain: string;
  /** Which of our targets it links to, by domain. */
  linksTo: string[];
  /** Competitors it links to that we are missing — the gap itself. */
  missingFrom: string[];
}

/**
 * Read the reply into "who links to a rival and not to us".
 *
 * FAIL CLOSED ON THE NAME. The referring domain is not a field of the item; it
 * is `domain_intersection[i].target`, repeated inside each per-target entry. An
 * item whose entries carry no name, or carry two different ones, is DROPPED —
 * we cannot say which site the link came from, and a gap row naming the wrong
 * site is worse than one fewer row. The presence of an index key is what says
 * a link exists for that target; its absence is what says one does not, and
 * both are read rather than inferred from a count.
 */
export function readLinkGap(
  items: readonly LinkGapItem[],
  targets: ReadonlyMap<number, string>,
): LinkGapRow[] {
  const tenant = targets.get(TENANT_TARGET_INDEX);
  // CVL-264. FAIL CLOSED ON THE TENANT TOO, and this used to fail open. The
  // question is "who links to a rival AND NOT TO US"; slot 1 is who "us" is.
  // The guard below was written `tenant !== undefined && …`, so a map without
  // slot 1 short-circuited it and EVERY item survived — including items whose
  // only link was to the tenant, which then appear as a site that links to a
  // rival and not to us. The owner's own domain, in the owner's own link gap.
  // Without slot 1 the question is unanswerable, and an unanswerable question
  // is never reported as an answer.
  if (tenant === undefined) return [];
  const rows: LinkGapRow[] = [];
  for (const item of items) {
    const entries = Object.entries(item.domain_intersection ?? {});
    const names = new Set(
      entries
        .map(([, entry]) => (typeof entry?.target === 'string' ? entry.target.toLowerCase() : null))
        .filter((name): name is string => name !== null),
    );
    if (names.size !== 1) continue;
    const referringDomain = [...names][0]!;
    const linksTo: string[] = [];
    for (const [key] of entries) {
      const domain = targets.get(Number(key));
      if (domain) linksTo.push(domain);
    }
    if (linksTo.includes(tenant)) continue;
    const missingFrom = linksTo.filter((domain) => domain !== tenant);
    if (missingFrom.length === 0) continue;
    rows.push({ referringDomain, linksTo, missingFrom });
  }
  return rows;
}
