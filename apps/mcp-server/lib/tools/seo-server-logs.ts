/**
 * CVL-461 S49: cvl_seo_server_logs — the SEO room's Server logs read (apps/web/seo-logs.mjs readLogs, the same call
 * GET /seo/logs answers with), snake_cased, with one answer sentence. REST: GET /api/tools/cvl_seo_server_logs answers the same. Counted from the access logs the owner uploaded:
 * only requests a crawler's own method verified feed the waste, orphan and never-hit answers. With seo_log_bots on it
 * also carries every crawler (bots) and the crawled pages no search engine asked for (never_hit).
 */
import { readLogs } from '../../../web/seo-logs.mjs';
import { isFlagOn } from '../../../../packages/db/src/runtime-flags';
import { spec, type McpTool } from '../registry';

const snakeKey = (k: string) => k.replace(/-/g, '_').replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const snake = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(snake)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [snakeKey(k), snake(x)])) : v;

const plural = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;

/** One sentence: what was uploaded, and the verified requests each crawler sent. */
export function serverLogsAnswer(view: any): string {
  if (!view.coverage) return `No access log has been uploaded for ${view.site || 'this site'} yet. Upload one in SEO › Pages › Server logs.`;
  const { from, to, days } = view.coverage;
  const who = view.bots
    ? view.bots.filter((b: any) => b.verified > 0).map((b: any) => `${b.label} ${b.verified.toLocaleString('en-US')}`).join(', ')
    : `Googlebot ${Number(view.requests?.googlebot?.verified ?? 0).toLocaleString('en-US')}`;
  return `${plural(days, 'uploaded day')}, ${from} to ${to}. Verified requests: ${who || 'none'}.`;
}

export const seoServerLogs: McpTool = {
  ...spec('cvl_seo_server_logs'),
  async run(ctx) {
    const pool = { query: async (sql: string, params?: unknown[]) => ({ rows: await ctx.db.query(sql, params as never) }) };
    const view = await readLogs(pool, ctx.workspaceId, {
      env: process.env, isFlagOn: (_p: unknown, name: string) => isFlagOn(ctx.db as never, name),
    });
    const window = view.coverage ? { from: view.coverage.from, to: view.coverage.to, days: view.coverage.days, time_zone: 'UTC' } : null;
    return { answer: serverLogsAnswer(view), ...(snake(view) as Record<string, unknown>), window, evidence: 'measured' };
  },
};
