/**
 * CVL-519 S1 — who visited, and the base cleaned (the writing-site-reviews skill's step 0): from the MCP's own
 * cvl_traffic_breakdown in-process (UTC days), by country and by landing page. A group is marked "likely not
 * shoppers" only under the rule the page prints (LIKELY_NOT_SHOPPERS): a large share of the visits, none bought or
 * got in touch, nearly all first visits, and almost no time on the site. Nothing is removed from any other figure:
 * each marked group shows the site's rate without it beside the rate with it, each with its counts, worked out on its
 * own so two groups that overlap are never taken out twice.
 */
import type { PgDriver } from '../../packages/db/src/driver';
import { runReadTool } from './tools';

/** The rule, printed on the page with the figures it used: a group is marked only when every part holds. */
export const LIKELY_NOT_SHOPPERS = { minShare: 0.05, minVisits: 30, maxResults: 0, minNewShare: 0.9, maxEngagedMs: 2000 } as const;
/** Countries listed: five, with the marked groups, the rule and the lead, fit one 720px page. */
export const ROWS_SHOWN = 5;

export interface Group { by: 'country' | 'landing_page'; key: string; visits: number; converted: number; newShare: number | null; engagedMs: number | null }
export interface Marked extends Group { withoutVisits: number; withoutConverted: number }
export interface VisitorFacts {
  window: { from: string; to: string };
  totals: { visits: number; converted: number };
  countries: Group[];
  marked: Marked[];
}

type Breakdown = {
  window: { from: string; to: string };
  totals: { visits: number; converted: number };
  rows: Array<{ key: string | null; visits: number; converted: number; new_share: number | null; engaged_ms_median: number | null }>;
};

const groupsOf = (b: Breakdown, by: Group['by']): Group[] =>
  b.rows.filter((r) => r.key !== null).map((r) => ({ by, key: r.key!, visits: r.visits, converted: r.converted, newShare: r.new_share, engagedMs: r.engaged_ms_median }));

export function isLikelyNotShoppers(g: Group, totalVisits: number): boolean {
  const R = LIKELY_NOT_SHOPPERS;
  // G21: a group needs 30+ visits in the window before anything is said about it.
  return totalVisits > 0 && g.visits >= R.minVisits && g.visits / totalVisits >= R.minShare && g.converted <= R.maxResults
    && g.newShare !== null && g.newShare >= R.minNewShare && g.engagedMs !== null && g.engagedMs < R.maxEngagedMs;
}

export function visitorFactsOf(byCountry: Breakdown, byLanding: Breakdown): VisitorFacts {
  const totals = { visits: byCountry.totals.visits, converted: byCountry.totals.converted };
  const marked = [...groupsOf(byCountry, 'country'), ...groupsOf(byLanding, 'landing_page')]
    .filter((g) => isLikelyNotShoppers(g, totals.visits))
    .map((g) => ({ ...g, withoutVisits: totals.visits - g.visits, withoutConverted: totals.converted - g.converted }));
  return {
    window: { from: byCountry.window.from.slice(0, 10), to: byCountry.window.to.slice(0, 10) },
    totals,
    countries: groupsOf(byCountry, 'country').slice(0, ROWS_SHOWN),
    marked,
  };
}

export async function visitorFacts(db: PgDriver, workspaceId: string, from: string, to: string): Promise<VisitorFacts> {
  const [byCountry, byLanding] = await Promise.all([
    runReadTool<Breakdown>(db, workspaceId, 'cvl_traffic_breakdown', { from, to, by: 'country', limit: 50 }),
    runReadTool<Breakdown>(db, workspaceId, 'cvl_traffic_breakdown', { from, to, by: 'landing_page', limit: 50 }),
  ]);
  return visitorFactsOf(byCountry, byLanding);
}
