import {
  DEAD_CLICK_WINDOW_MS,
  PAGE_MEDIAN_MIN_SAMPLES,
  RAGE_CLICK_MIN_CLICKS,
  RAGE_CLICK_WINDOW_MS,
  type getDb,
} from '@convertlyft/db';
import { ATTENTION_FLOOR_NOTE, FORM_RATE_NOTE, attentionRow, formRow, frictionRow } from '../../../../packages/db/src/behaviour-rules';
import { paginate } from '../../../../apps/mcp-server/lib/paging';
import type { ReportScope } from '../report-scope';
import { refuseArchived } from '../../../../apps/web/kpi-sql.mjs';

/** Same spelling as `composers/funnels.ts`, for the same reason. */
type Db = Awaited<ReturnType<typeof getDb>>;

/**
 * CVL-182 — the behaviour report, composed once for both doors.
 *
 * `GET /api/reports/behavior` shipped with this shaping inline because it was
 * the only caller. `cvl_behavior_report` is the second, and CVL-181's law is
 * that the two doors read one implementation.
 *
 * EVERY COLLECTION IS ALWAYS PRESENT, and that is this ticket's own criterion
 * rather than a style choice. A report with no rage clicks returns
 * `rage_clicks: []`, never an omitted key.
 *
 * MCP/API backlog 2026-10-10: the rows now have the SAME shape as the
 * single-reading tools (`behaviour-rules.ts` — `label`, `element`, `clicks` /
 * `bursts`, not `target` / `count`), the page medians obey the one floor, a
 * form's completion rate is the same fraction, and each capped list pages:
 * `counts.<list>.next_cursor` is what `<list>_cursor` takes.
 */

/** The drawn panels show the worst few, not an audit log. */
export const BEHAVIOR_TOP_N = 8;
const MAX_ROWS = 200;

/** Paging arguments, per list. Absent is the first page of BEHAVIOR_TOP_N. */
export interface BehaviorPaging {
  limit?: number;
  pages_cursor?: string;
  rage_clicks_cursor?: string;
  dead_clicks_cursor?: string;
}

export async function composeBehavior(db: Db, scope: ReportScope, paging: BehaviorPaging = {}) {
  // CVL-582 S17c (review #1836 r2): these read raw events; over an archived month they refuse (ArchivedWindow), and the
  // MCP transport says it in plain words with the months.
  // A Db with no driver (a test's stand-in) has no registry to ask.
  const driver = typeof (db as { rawDriver?: unknown }).rawDriver === 'function' ? db.rawDriver() : null;
  if (driver) await refuseArchived((sql, p) => driver.query<Record<string, unknown>>(sql, p), scope.workspaceId, scope.opts.from, scope.opts.to);
  const [pages, rage, dead, forms] = await Promise.all([
    db.pageEngagement(scope.workspaceId, scope.opts),
    db.rageClickTargets(scope.workspaceId, scope.opts),
    db.deadClickTargets(scope.workspaceId, scope.opts),
    db.formFunnel(scope.workspaceId, scope.opts),
  ]);
  const page = <T>(rows: readonly T[], cursor: string | undefined) =>
    paginate(rows, { limit: paging.limit, cursor }, BEHAVIOR_TOP_N, MAX_ROWS);
  const pagesPage = page(pages, paging.pages_cursor);
  const ragePage = page(rage, paging.rage_clicks_cursor);
  const deadPage = page(dead, paging.dead_clicks_cursor);
  const countOf = (p: { total: number; truncated: boolean; next_cursor: string | null }) => ({
    total: p.total,
    truncated: p.truncated,
    next_cursor: p.next_cursor,
  });

  return {
    window: { ...scope.window, time_zone: 'UTC' as const },
    filters: scope.filters,
    pages: pagesPage.rows.map(attentionRow),
    rage_clicks: ragePage.rows.map((r) => frictionRow(r, 'bursts')),
    dead_clicks: deadPage.rows.map((r) => frictionRow(r, 'clicks')),
    forms: forms.map(formRow),
    /**
     * CVL-182 — WHAT THE SLICE ABOVE HID. `forms` is uncapped and reports
     * `truncated: false` rather than being omitted: a caller should not have to
     * know which collections are capped to know whether it is seeing everything.
     */
    counts: {
      pages: countOf(pagesPage),
      rage_clicks: countOf(ragePage),
      dead_clicks: countOf(deadPage),
      forms: { total: forms.length, truncated: false, next_cursor: null },
    },
    thresholds: {
      rage_click_min_clicks: RAGE_CLICK_MIN_CLICKS,
      rage_click_window_ms: RAGE_CLICK_WINDOW_MS,
      dead_click_window_ms: DEAD_CLICK_WINDOW_MS,
      page_median_min_samples: PAGE_MEDIAN_MIN_SAMPLES,
    },
    medians: ATTENTION_FLOOR_NOTE,
    rates: FORM_RATE_NOTE,
  };
}
