import { getDb, type AnalyticsWindow } from '@convertlyft/db';
import { authErrorResponse, authenticateReader } from './auth';
import type { ReadScope } from './principal';
import { parseWindow } from './window';
import { checkSourceFilter } from './source-filter';
import { EXPECTED_LAG_SECONDS, issueWindowHandle, resolveWindowHandle } from './window-handle';
import { refuseArchived } from '../../../apps/web/kpi-sql.mjs';

type Db = Awaited<ReturnType<typeof getDb>>;

/**
 * CVL-67 / S4 — the shared front half of every dashboard section report:
 * auth, window, the shipped filter bar's params, the prior window, and the
 * workspace's Purchase stage.
 *
 * One parser for all sections so a filter cannot mean one thing on the KPI
 * header and another on Attribution (PRD A1 "capability carry"). Filters are
 * exactly the ones the live filter bar sends — date preset (`from`/`to`),
 * `source`, `campaign` — and both sections read events_v2, which carries all
 * three dimensions, so none of them silently no-ops.
 */

function normalizeFilter(value: string | null): string | null {
  if (value === null) return null;
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export interface ReportScope {
  workspaceId: string;
  window: {
    from: string | null;
    to: string;
    /** CVL-863 C2: set by the MCP door when no dates were given and it chose the last 30 days (mcp/report-window.ts). */
    default?: 'last_30_days';
    /** CVL-178: the opaque handle for THIS window — present a chain, not a
     *  fresh from/to, on every later call and get this same window and the
     *  same data_complete_through back. */
    handle: string;
    /** The boundary this response can honestly claim complete data through —
     *  never later than `to`, and never later than `now - expected_lag_seconds`.
     *  Fixed at the moment the handle was ISSUED, not recomputed per call, so
     *  two calls sharing a handle report the identical figure. */
    data_complete_through: string;
    expected_lag_seconds: number;
    /** Owner ruling 2026-10-15: the API's dates are whole UTC days on every site, whatever zone the
     *  site's dashboard counts in (K2), and every answer's window says so. */
    time_zone: 'UTC';
  };
  /** The equally-long range immediately before `window`; null when the range
   *  is open-ended (no `from`) — day one shows "vs prior" as absent, never 0. */
  previousWindow: { from: string; to: string } | null;
  filters: { source: string | null; campaign: string | null };
  opts: AnalyticsWindow;
  previousOpts: AnalyticsWindow | null;
  /** The funnel's Purchase stage, when the workspace has one. */
  purchaseStageId: string | null;
  /** Whether ANY event key is mapped to it — a workspace that maps nothing to
   *  Purchase has no conversion rate to show (zero state, never a 0%). */
  purchaseMapped: boolean;
}

export type ResolvedScope =
  | { ok: true; scope: ReportScope }
  | { ok: false; response: Response };

/**
 * CVL-181 — the same outcome without a `Response` in it.
 *
 * `kind` exists so the caller can build the refusal its own door speaks:
 * `window_handle` carries an `example_request` on HTTP, and an MCP tool has
 * no URL to put in one.
 */
export type BuiltReportScope =
  | { ok: true; scope: ReportScope }
  | { ok: false; kind: 'window_handle' | 'window'; error: string }
  /** Backlog 47: a source no visit here carried, with the ones that did. */
  | { ok: false; kind: 'source'; filter: 'source' | 'campaign'; error: string; valid: string[] };

/**
 * CVL-582 S17c (review #1836 r2): every report route reads raw events or sessions' events; a window over a month this
 * site archived is the caller's to change: a 400 with the months and one plain sentence (rollup-core-sql.mjs
 * archivedLine), never a 500 or zeros. Null when the window is fine.
 */
export async function archivedScopeRefusal(
  driver: { query: <T>(sql: string, params?: unknown[]) => Promise<T[]> },
  scope: { workspaceId: string; opts: { from: string | null; to: string | null } },
): Promise<Response | null> {
  try {
    await refuseArchived((sql, p) => driver.query<Record<string, unknown>>(sql, p), scope.workspaceId, scope.opts.from, scope.opts.to);
    return null;
  } catch (error) {
    return archivedResponse(error);
  }
}

/**
 * CVL-582 S17c GATE 7: the same 400 for an ArchivedWindow a read throws past the scope's own check (attribution's
 * first-purchase history and lookback reach before `from`). Anything else is rethrown.
 */
export function archivedResponse(error: unknown): Response {
  const e = error as { code?: string; message?: string; months?: string[] };
  if (e?.code !== 'archived') throw error;
  return Response.json({ error: e.message, code: 'archived', months: e.months ?? [] }, { status: 400 });
}

/**
 * `required` is a parameter, not the literal `reports:read` this wrapper used
 * to hardcode for all seven `/api/reports/*` routes. A route's scope must
 * follow the DATA it answers with, not the URL prefix it happens to sit under:
 * `reports/errors` returns issue groups and symbolicated frames — a superset of
 * what `/api/issues` gates behind `issues:read` — and `reports/kpi` returns the
 * session rollup `/api/sessions-summary` gates behind `sessions:read`. Sharing
 * one literal here handed a `reports:read`-only token both of them.
 *
 * It takes a LIST because three of these routes answer with more than one data
 * class in one body, and picking the single closest scope for them would widen
 * the other class rather than narrow it: `reports/errors` ships issue groups
 * AND the crash-free session rollup, and `reports/kpi` and `reports/attribution`
 * ship the session rollup AND per-currency revenue (plus, on kpi, the same LCP
 * p75 `reports/vitals` answers for). Every listed scope must be held, so a
 * multi-class body is reachable only by a credential entitled to every class in
 * it. This is a conjunction, not a new vocabulary of states — the scope words
 * are still exactly `API_SCOPES`, which the PRD fixes against extension.
 *
 * There is deliberately NO default, for the reason `lib/auth.ts` gives about
 * `authenticateReader`: a default is how the next report route silently
 * inherits `reports:read`. Cookie and `sk_` principals carry every read scope,
 * so narrowing these only ever narrows a PAT.
 */
export async function resolveReportScope(
  req: Request,
  required: ReadScope | readonly [ReadScope, ...ReadScope[]],
): Promise<ResolvedScope> {
  const url = new URL(req.url);
  // One resolution for the whole set. The conjunction is enforced inside
  // `resolvePrincipal`, so a two-scope route costs exactly what a one-scope
  // route costs — an earlier version looped here and re-ran the entire
  // credential check, including `touchApiToken`, once per scope.
  const auth = await authenticateReader(req, url, required);
  if (!auth.ok) return { ok: false, response: authErrorResponse(auth) };

  const built = await buildReportScope(auth.workspaceId, url.searchParams);
  if (built.ok) {
    const archived = await archivedScopeRefusal((await getDb()).rawDriver(), built.scope);
    if (archived) return { ok: false, response: archived };
    return { ok: true, scope: built.scope };
  }

  // The two refusals, in the shapes the seven routes have always returned.
  // They are composed HERE rather than inside `buildReportScope`, because
  // `example_request` names a URL path and the MCP door has none.
  if (built.kind === 'window_handle') {
    return {
      ok: false,
      response: Response.json(
        {
          error: built.error,
          example_request: `${url.pathname}?from=2026-01-01T00:00:00.000Z&to=2026-01-08T00:00:00.000Z`,
        },
        { status: 400 },
      ),
    };
  }
  if (built.kind === 'source') {
    return { ok: false, response: Response.json({ error: built.error, code: `unknown_${built.filter}`, valid: built.valid }, { status: 400 }) };
  }
  return { ok: false, response: Response.json({ error: built.error }, { status: 400 }) };
}

/**
 * CVL-181 — the same window, filters and funnel facts, WITHOUT a `Request`.
 *
 * This is the split that lets one composer serve two doors. Everything above
 * the line is HTTP: a URL, a credential, a `Response`. Everything below it is
 * the report's own scope, and an MCP tool holds a resolved principal and a
 * bag of arguments rather than a request — so it could not have called the
 * old function at all, and the alternative was a second parser for `window`,
 * `source` and `campaign`. Two parsers is two definitions of what a filter
 * means, which is exactly what `resolveReportScope` was written to prevent
 * across the seven HTTP routes.
 *
 * It takes `URLSearchParams` rather than a typed options object on purpose:
 * that is what the HTTP side already holds, an MCP tool can build one from
 * its arguments in a line, and there is then no third representation of a
 * window in the tree.
 *
 * NO AUTHORIZATION HERE. `workspaceId` arrives already resolved, from
 * `authenticateReader` on one door and `resolvePrincipal` on the other. A
 * scope builder that could also authorize would be a second answer to "who is
 * this", and the two doors would eventually disagree.
 */
export async function buildReportScope(
  workspaceId: string,
  params: URLSearchParams,
  // CVL-737 slice 1: a site review reads on its own read-only connection; every door passes none (getDb()).
  db?: Db,
): Promise<BuiltReportScope> {
  // CVL-178. Present a handle from an earlier call in the same chain and get
  // that call's EXACT window and data_complete_through back — never
  // recomputed against a new `now()`, which is the whole point: a nine-call
  // chain used to span nine different windows because `to` defaulted to now
  // PER REQUEST.
  const handleParam = params.get('window_handle');
  let windowFrom: string | null;
  let windowTo: string;
  let handle: string;
  let dataCompleteThrough: string;

  if (handleParam !== null && handleParam !== '') {
    const resolved = resolveWindowHandle(handleParam, workspaceId);
    if (!resolved.ok) {
      // NEVER a silent fallback to new Date() — an expired or foreign handle
      // is refused outright, with exactly how to get a fresh one.
      return { ok: false, kind: 'window_handle', error: `window_handle_${resolved.reason}` };
    }
    windowFrom = resolved.payload.from;
    windowTo = resolved.payload.to;
    handle = handleParam;
    dataCompleteThrough = resolved.payload.dataCompleteThrough;
  } else {
    const parsed = parseWindow(params.get('from'), params.get('to'));
    if (!parsed.ok) {
      return { ok: false, kind: 'window', error: parsed.error };
    }
    windowFrom = parsed.from;
    windowTo = parsed.to;
    // The issued handle's OWN payload, not a second dataCompleteThroughFor()
    // call — two computations of "now" a few milliseconds apart is exactly
    // the drift CVL-178 exists to close: the issuing response and the handle
    // it just handed out must report the identical figure.
    const issued = issueWindowHandle(workspaceId, windowFrom, windowTo);
    handle = issued.handle;
    dataCompleteThrough = issued.payload.dataCompleteThrough;
  }

  const filters = {
    source: normalizeFilter(params.get('source')),
    campaign: normalizeFilter(params.get('campaign')),
  };
  const conn = db ?? (await getDb());
  const sourceCheck = await checkSourceFilter(conn.rawDriver(), workspaceId, filters.source);
  if (!sourceCheck.ok) return { ok: false, kind: 'source', filter: 'source', error: sourceCheck.error, valid: sourceCheck.valid };
  const campaignCheck = await checkSourceFilter(conn.rawDriver(), workspaceId, filters.campaign, 'campaign', { from: windowFrom, to: windowTo });
  if (!campaignCheck.ok) return { ok: false, kind: 'source', filter: 'campaign', error: campaignCheck.error, valid: campaignCheck.valid };
  const includeInternal = params.get('include_internal') === 'true';
  const opts: AnalyticsWindow = {
    from: windowFrom,
    to: windowTo,
    includeInternal,
    ...filters,
  };

  let previousWindow: ReportScope['previousWindow'] = null;
  let previousOpts: AnalyticsWindow | null = null;
  if (windowFrom !== null) {
    const duration = Date.parse(windowTo) - Date.parse(windowFrom);
    if (duration > 0) {
      // MCP/API backlog 46. The previous window ENDS a millisecond before this
      // one starts — it used to end AT `from`, so that instant was counted in
      // both. And a range of whole days (00:00:00.000 to 23:59:59.999, or to
      // :59 at second precision) spans whole days, so the previous one starts
      // at midnight, not at T00:00:01Z.
      const DAY = 86_400_000;
      const days = Math.round(duration / DAY);
      const span = days > 0 && Math.abs(duration - days * DAY) <= 1000 ? days * DAY : duration;
      previousWindow = {
        from: new Date(Date.parse(windowFrom) - span).toISOString(),
        to: new Date(Date.parse(windowFrom) - 1).toISOString(),
      };
      previousOpts = { ...opts, ...previousWindow };
    }
  }

  const bundle = await conn.getWorkspaceBundle(workspaceId);
  // CVL-735: the STAGE MODEL's purchase stage, never merely the oldest funnel's. A step funnel (0115) is a saved view,
  // and one backdated so it sorts first (restores and imports set created_at) would take the site's conversion, or read
  // it as unmapped. findDefaultFunnelId is ingest's own pick (kind = 'stage_model').
  const modelId = await conn.findDefaultFunnelId(workspaceId);
  const purchaseStage = bundle?.funnels.find((f) => f.id === modelId)?.stages.find((s) => s.key === 'purchase') ?? null;
  const purchaseStageId = purchaseStage?.id ?? null;

  return {
    ok: true,
    scope: {
      workspaceId: workspaceId,
      window: {
        from: windowFrom,
        to: windowTo,
        handle,
        data_complete_through: dataCompleteThrough,
        expected_lag_seconds: EXPECTED_LAG_SECONDS,
        time_zone: 'UTC',
      },
      previousWindow,
      filters,
      opts,
      previousOpts,
      purchaseStageId,
      purchaseMapped: purchaseStageId
        ? await conn.hasStageMapping(workspaceId, purchaseStageId)
        : false,
    },
  };
}
