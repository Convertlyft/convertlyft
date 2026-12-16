/**
 * CVL-519 slice 4 — the first item a review carries: landing pages that sold below (or above) pages of their own
 * kind, read with the MCP's own `cvl_page_baselines` in-process, in UTC days (the dispatch's zone), exactly as the
 * customer's AI app gets it. Nothing is judged here: the tool's own tiers decide (strong_below: under a 1-in-100
 * chance with 5 or more expected; watch_below: under 1 in 20 with 3 or more; above: under 1 in 100 on the high
 * side), and its expected count is the page's visits × its kind's rate. The tool may count a shorter window than
 * [removed when published: a note that named a real site or a private business detail]
 */
import type { PgDriver } from '../../packages/db/src/driver';
import { PAGE_TYPE_LABELS } from '../../packages/db/src/page-types/types';
import { runReadTool } from './tools';

export interface PageRow {
  path: string;
  kind: string;
  visits: number;
  converted: number;
  expected: number;
  /** expected − converted: what it would have had at its kind's rate (an estimate, never a count). */
  short: number;
  tier: 'strong_below' | 'watch_below' | 'above';
}

export interface PageFacts {
  window: { from: string; to: string };
  below: PageRow[];
  above: PageRow[];
  /** Landing pages with enough visits to be judged against their kind. */
  judged: number;
  /** Their paths (S9: a page named last time and not judged now could not be checked again). */
  judgedPaths: string[];
}

/** At most this many pages per list: the worst (most short) and the best. */
export const PAGES_SHOWN = 5;

type ToolPage = { path: string; page_type: { type?: string } | null; visits: number; converted: number; expected: number | null; tier: string | null };

type BaselinesAnswer = { window: { from: string; to: string }; pages: ToolPage[] };

/** The MCP's cvl_page_baselines, run in-process for this site in UTC days (the dispatch's zone). */
export function runBaselines(db: PgDriver, workspaceId: string, from: string, to: string): Promise<BaselinesAnswer> {
  return runReadTool<BaselinesAnswer>(db, workspaceId, 'cvl_page_baselines', { from, to, limit: 200 });
}

/** The pages worth an item: the tool's own tiers, the worst short first; the window it really counted. */
export function pageFactsOf(out: BaselinesAnswer): PageFacts {
  const rows = out.pages
    .filter((p) => p.expected !== null && (p.tier === 'strong_below' || p.tier === 'watch_below' || p.tier === 'above'))
    .map((p): PageRow => {
      const type = p.page_type?.type ?? 'other';
      return {
        path: p.path,
        kind: (PAGE_TYPE_LABELS as Record<string, string>)[type] ?? type,
        visits: p.visits,
        converted: p.converted,
        expected: p.expected!,
        short: Math.round((p.expected! - p.converted) * 10) / 10,
        tier: p.tier as PageRow['tier'],
      };
    });
  return {
    window: { from: out.window.from.slice(0, 10), to: out.window.to.slice(0, 10) },
    below: rows.filter((r) => r.tier !== 'above').sort((a, b) => b.short - a.short).slice(0, PAGES_SHOWN),
    above: rows.filter((r) => r.tier === 'above').sort((a, b) => a.short - b.short).slice(0, PAGES_SHOWN),
    judged: out.pages.filter((p) => p.expected !== null).length,
    judgedPaths: out.pages.filter((p) => p.expected !== null).map((p) => p.path),
  };
}
