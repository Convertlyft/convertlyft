/**
 * CVL-399 item 14: Search Console data is days behind by nature, so an answer that carries it says how old it is:
 * the last day the data covers, whole UTC days since then, and one sentence. Null when there is no Search Console
 * data, never a guessed date.
 */
import type { ToolContext } from '../registry';

export interface SearchConsoleAge {
  through: string;
  days_old: number;
  sentence: string;
}

/** A date, a timestamp or a 'YYYY-MM-DD…' string as its UTC day, or null. */
function dayOf(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  if (typeof value !== 'string') return null;
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) ? day : null;
}

export function searchConsoleAge(through: unknown, now: Date = new Date()): SearchConsoleAge | null {
  const day = dayOf(through);
  if (!day) return null;
  const days = Math.max(0, Math.floor((Date.parse(now.toISOString().slice(0, 10)) - Date.parse(day)) / 86_400_000));
  return { through: day, days_old: days, sentence: `Search Console data runs to ${day}, ${days} ${days === 1 ? 'day' : 'days'} old.` };
}

/** The last day of Search Console data merged into this site's keyword rows (the chain stamps gsc_date). */
export async function keywordGscThrough(ctx: ToolContext): Promise<string | null> {
  const rows = await ctx.db.query<{ through: string | null }>(
    `select max(gsc_date)::text as through from seo_keyword_page_map where workspace_id = $1 and 'gsc' = any(sources)`, [ctx.workspaceId]);
  return rows[0]?.through ?? null;
}
