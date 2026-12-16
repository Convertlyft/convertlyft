/**
 * CVL-519 S3 — search and rivals, from STORED data only: the MCP's own cvl_seo_overview (Search Console's clicks and
 * impressions, and the visits our tag counted from search, both in the overview's own 28-day window, which the page
 * says) and cvl_seo_competitors (the rivals the SEO room already scored from its stored Google checks: counts, not a
 * provider's estimate). Neither buys anything, so weekly reviews carry them too (G16); nothing here buys search data.
 */
import type { PgDriver } from '../../packages/db/src/driver';
import { runReadTool } from './tools';

export const RIVALS_SHOWN = 5;

export interface SearchFacts {
  console: 'connected' | 'not_connected' | 'waiting';
  window: { from: string; to: string };
  google: { from: string; to: string; clicks: number; impressions: number; prevClicks: number | null; prevImpressions: number | null } | null;
  /** results is null while the site has recorded no result at all (the overview's `tracked`). */
  fromSearch: { visits: number; results: number | null } | null;
  /** Set when the window starts before our counting began: then there is no count of visits from search, not a zero. */
  countingBegan?: string;
  rivals: Array<{ domain: string; shared: number; of: number; top3: number }>;
  scoredAt: string | null;
}

type Overview = {
  search_console: string;
  window: { from: string; to: string };
  search: { from: string; to: string; clicks: number; impressions: number; prev_clicks: number | null; prev_impressions: number | null } | null;
  from_search: { visits: number; results: number; tracked?: boolean } | null;
};
type Rival = { domain?: unknown; state?: unknown; sharedMoney?: unknown; ofMoney?: unknown; top3?: unknown; notSeen?: unknown };
type Rivals = { rows?: Rival[]; scoredAt?: string | null };

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The room's tracked rivals (pinned or picked) and its suggestions (2+ shared money searches); never a dismissed one. */
const shown = (r: Rival) => typeof r.domain === 'string' && r.state !== 'dismissed' && !r.notSeen
  && (r.state === 'pinned' || r.state === 'auto' || n(r.sharedMoney) >= 2);

export function searchFactsOf(o: Overview, r: Rivals, countingBegan?: string): SearchFacts {
  const early = countingBegan !== undefined && o.window.from < countingBegan;
  return {
    console: o.search ? 'connected' : o.search_console === 'waiting' ? 'waiting' : 'not_connected',
    window: { from: o.window.from, to: o.window.to },
    google: o.search ? { from: o.search.from, to: o.search.to, clicks: o.search.clicks, impressions: o.search.impressions,
      prevClicks: o.search.prev_clicks, prevImpressions: o.search.prev_impressions } : null,
    ...(early ? { countingBegan } : {}),
    fromSearch: early ? null : o.from_search ? { visits: o.from_search.visits, results: o.from_search.tracked === false ? null : o.from_search.results } : null,
    rivals: (r.rows ?? []).filter(shown).slice(0, RIVALS_SHOWN)
      .map((x) => ({ domain: x.domain as string, shared: n(x.sharedMoney), of: n(x.ofMoney), top3: n(x.top3) })),
    scoredAt: r.scoredAt ?? null,
  };
}

export async function searchFacts(db: PgDriver, workspaceId: string, countingBegan?: string): Promise<SearchFacts> {
  const [overview, rivals] = await Promise.all([
    runReadTool<Overview>(db, workspaceId, 'cvl_seo_overview', {}),
    runReadTool<Rivals>(db, workspaceId, 'cvl_seo_competitors', { limit: 50 }),
  ]);
  return searchFactsOf(overview, rivals, countingBegan);
}
