/**
 * CVL-388 S15a — Traffic › Sources over MCP: the page's own statement (apps/web/sources-sql.mjs), so a token
 * reads exactly what the page reads. The doors count UTC days (owner 2026-10-16), so the statement runs
 * zoned to the window's zone, as cvl_kpi and the heatmap do.
 */
import { LIKELY_BOTS_DIRECT_SQL, SHOWN_WHEN_ANY, SOURCES_SQL, SOURCE_CODES } from '../../../web/sources-sql.mjs';
import { zoned } from '../../../web/report-tz-sql.mjs';
import { SOURCES } from '../../../../packages/db/src/owner-words';
import type { ToolContext } from '../registry';

export { SOURCE_CODES };

interface Blob {
  sources: Array<{ source: string; visits: number; conversions: number }>;
  pages: Array<{ source: string; path: string; visits: number; conversions: number }>;
}

/** A source's words. */
export const sourceLabel = (code: string): string => (SOURCES as Record<string, { label: string }>)[code]?.label ?? code;

const rate = (n: number, d: number): number | null => (d === 0 ? null : Math.round((n / d) * 10_000) / 10_000);

/** Report days [from, to] in `zone`; null for all time (every visit on record). */
export async function readSources(ctx: ToolContext, window: { from: string; to: string; time_zone: string } | null): Promise<Blob> {
  const [row] = await ctx.db.query<{ blob: Blob }>(zoned(SOURCES_SQL, window?.time_zone ?? ctx.reportZone), [
    ctx.workspaceId,
    window?.from ?? '-infinity',
    window?.to ?? 'infinity',
  ]);
  return row?.blob ?? { sources: [], pages: [] };
}

/** CVL-388 S5 (R-S5-B01): likely bots that came in direct over the same report days (sources-sql.mjs). */
export async function readLikelyBotsDirect(ctx: ToolContext, window: { from: string; to: string; time_zone: string } | null): Promise<number> {
  const [row] = await ctx.db.query<{ n: number }>(zoned(LIKELY_BOTS_DIRECT_SQL, window?.time_zone ?? ctx.reportZone), [
    ctx.workspaceId,
    window?.from ?? '-infinity',
    window?.to ?? 'infinity',
  ]);
  return Number(row?.n ?? 0);
}

/**
 * Every source, zeros included — free shopping listings only where there were such visits — most visits first.
 * `likelyBotsDirect`, when given, is said on the direct row (R-S5-B01): bots are out of its visits, and said apart.
 */
export function sourceRows(blob: Blob, likelyBotsDirect?: number) {
  const by = new Map(blob.sources.map((s) => [s.source, s]));
  return SOURCE_CODES.map((source) => {
    const s = by.get(source) ?? { visits: 0, conversions: 0 };
    return {
      source, label: sourceLabel(source), visits: s.visits, conversions: s.conversions, rate: rate(s.conversions, s.visits),
      ...(source === 'direct' && likelyBotsDirect !== undefined ? { likely_bots: likelyBotsDirect } : {}),
    };
  }).filter((r) => r.visits > 0 || !SHOWN_WHEN_ANY.includes(r.source)).sort((a, b) => b.visits - a.visits);
}

/** A comparison with the source's own rate is made only when this many results were expected. */
export const MIN_EXPECTED = 5;

/**
 * One source's landing pages, each against the source's rate: expected = page visits × source rate, and
 * the pages compare (ratio = page rate ÷ source rate) only when expected ≥ MIN_EXPECTED, else gate too_few.
 */
export function sourcePages(blob: Blob, source: string) {
  const total = blob.sources.find((s) => s.source === source) ?? { visits: 0, conversions: 0 };
  const sourceRate = total.visits ? total.conversions / total.visits : 0;
  const pages = blob.pages
    .filter((p) => p.source === source)
    .map((p) => {
      const expected = Math.round(p.visits * sourceRate * 100) / 100;
      const compared = expected >= MIN_EXPECTED;
      return {
        path: p.path,
        visits: p.visits,
        conversions: p.conversions,
        rate: rate(p.conversions, p.visits),
        vs_source_average: compared
          ? { source_rate: rate(total.conversions, total.visits)!, ratio: Math.round((p.conversions / p.visits / sourceRate) * 100) / 100, expected }
          : null,
        gate: compared ? ('compared' as const) : ('too_few' as const),
      };
    });
  return { visits: total.visits, conversions: total.conversions, rate: rate(total.conversions, total.visits), pages };
}
