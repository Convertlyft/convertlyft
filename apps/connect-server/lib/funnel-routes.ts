/**
 * The Funnels page's writes, and the suggestion read.
 *
 *   GET  /connect/funnels          this workspace's funnels, with their steps
 *   GET  /connect/funnels/suggest  funnels derived from this site's own pages
 *   POST /connect/funnels          create · rename · steps · delete · accept
 *
 * WHY HERE AND NOT apps/web/server.mjs — the same reason lib/board-routes.ts
 * gives: that service is read-only by construction (its dispatcher never looks
 * at `req.method`, it binds 127.0.0.1 with no auth at all, and its header says
 * so). These routes write rows in the production database, so they carry a real
 * check.
 *
 * THERE IS NO SERVICE-WIDE GATE IN FRONT OF THIS FILE ANY MORE. `X-Owner-Token`
 * used to be applied once by the caller, and this header used to say "nothing
 * below re-checks it". That is deleted (`docs/DESIGN.md` §7.2), and every route
 * below now carries its OWN `requireRole` — writes at `owner`, reads at
 * `member`. A NEW ROUTE ADDED HERE WITHOUT THAT CALL IS OPEN. Its refusal cases
 * belong in this family's `*-authz.test.ts`.
 *
 * WHY `/connect/...` AND NOT `/funnels` — the preview app calls this service
 * cross-origin in dev but SAME-ORIGIN in staging (`VITE_CONNECT_BASE=''`), and
 * staging/vercel.json only rewrites `/connect/:path*` to the wrapper. A path
 * outside that prefix is a 404 the moment it leaves a developer's machine.
 *
 * Same contract as the board handler: `true` when it handled the request,
 * `false` when the path was not its own.
 */

import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { Authz, RequireRole } from './authz.ts';
import {
  FunnelInputError,
  FunnelNeverSentError,
  acceptSuggestedFunnel,
  createStepFunnel,
  deleteFunnel,
  renameFunnel,
  replaceFunnelSteps,
} from '../../../packages/db/src/funnels.ts';
import { compilerSteps, listFunnelsWithHealth } from '../../../packages/db/src/funnel-main.ts';
import { FUNNEL_RECENT_SQL, RECENT_DAYS, recentFromDays, recentWindow, stepsKey } from '../../web/funnel-daily-sql.mjs';
import { REPORT_ZONE_SQL, zoned } from '../../web/report-tz-sql.mjs';
import { buildFunnelSql } from '../../web/explore-sql.mjs';
import { FUNNEL_LIVE_MAX_PAGEVIEWS, FUNNEL_SIZE_SQL } from '../../web/funnel-keys-sql.mjs';
import { suggestFunnels } from '../../../packages/db/src/funnel-suggest.ts';
import { isBigForSuggest, readStoredSuggestions } from '../../../packages/db/src/funnel-suggest-store.ts';
import { FUNNEL_WORDS } from '../../../packages/db/src/owner-words.ts';
import { coldStartInput } from '../../../packages/db/src/funnel-suggest-cold.ts';
import type { SpiderEnv } from '../../../packages/db/src/spider-crawl.ts';
import { ensureScheduledRun } from '../../../packages/db/src/operator-runs.ts';
import { asDbDriver } from './ask-tools.ts';

export interface FunnelRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** 401 unauthenticated · 403 non-member · 403 member-when-owner-required. */
  requireRole: RequireRole;
  /** PT17: the crawler's address and token, for the page facts a cold start reads. Absent: the
   *  cold start uses the store's page types alone. */
  env?: SpiderEnv;
  fetchImpl?: typeof fetch;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Answer a refusal, and say `true` — the handler is done with this request. */
function refuse(res: http.ServerResponse, denied: Extract<Authz, { ok: false }>): true {
  json(res, denied.status, { error: denied.error });
  return true;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const funnelId = (body: Record<string, unknown> | null): string | null => {
  const raw = body?.funnel_id;
  return typeof raw === 'string' && UUID_RE.test(raw) ? raw : null;
};

export async function handleFunnelRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: FunnelRouteDeps,
): Promise<boolean> {
  const { store, readJson, workspaceFrom, requireRole } = deps;
  const path = url.pathname;
  const method = req.method ?? 'GET';

  // AGENT-PROPOSED REPORT RUNS (2026-08-26). The chat's approval card lands
  // here: one row in operator_runs for today, claimed by the operator worker
  // when it sweeps. Idempotent — a second press attaches to the same row
  // rather than double-scheduling — and the run type is an allowlist, not a
  // client string.
  if (path === '/connect/operator/schedule' && method === 'POST') {
    const body = await readJson(req);
    const ws = workspaceFrom(url, body);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    // A row here is a JOB THE WORKER WILL PAY FOR, against the same daily
    // ceiling Ask spends into. Owner, and checked before the run type is even
    // read, so a stranger cannot schedule a bill on somebody else's workspace.
    const authz = await requireRole(req, ws, 'experiments');
    if (!authz.ok) return refuse(res, authz);
    const runType = body?.run_type === 'paid_weekly_report' ? 'paid_weekly_report' : body?.run_type === 'seo_weekly_report' ? 'seo_weekly_report' : null;
    if (!runType) return json(res, 400, { error: 'bad_run_type' }), true;
    const run = await ensureScheduledRun(asDbDriver(store), ws, runType, new Date().toISOString().slice(0, 10));
    json(res, 200, { run_id: run.id, status: run.status, attached: run.attached });
    return true;
  }

  if (path === '/connect/funnels' && method === 'GET') {
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    // A READ, so `member` — the read-only role is a real role and this is what
    // it is for.
    const authz = await requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    // CVL-388 S16-2: a read never writes. The main funnel is set up when the site type is set (site-type.ts).
    const funnels = await listFunnelsWithHealth(store, ws);
    json(res, 200, { funnels: await withRecent(store, ws, funnels) });
    return true;
  }

  if (path === '/connect/funnels/suggest' && method === 'GET') {
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    const authz = await requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    // The refusals are answers, not errors: "not enough traffic yet" is a fact
    // about the workspace and it carries its own sentence, so it travels as a
    // 200 with a status the page can render rather than as a failure state.
    // QA-100: a site over the live size is answered from what the night job worked out (0398); only reads.
    if (await isBigForSuggest(store, ws)) {
      json(res, 200, await readStoredSuggestions(store, ws, FUNNEL_WORDS.suggestPending));
      return true;
    }
    // PT17: below the traffic floors the site's typed pages answer instead (F-Q1).
    json(res, 200, await suggestFunnels(store, ws, {
      coldStart: () => coldStartInput(store, ws, { env: deps.env, fetchImpl: deps.fetchImpl }),
    }));
    return true;
  }

  if (path === '/connect/funnels' && method === 'POST') {
    const body = await readJson(req);
    const ws = workspaceFrom(url, body);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    // ONE CHECK IN FRONT OF EVERY ACTION, rather than one per `case`. A funnel
    // is the workspace's own definition of progress: rewriting its steps
    // changes every number the owner is shown afterwards, and `delete` takes
    // rows nothing else can put back. Placed BEFORE the action is read so an
    // unknown action and a forbidden one are refused the same way — a 404
    // `unknown_action` to a stranger would still confirm the workspace exists.
    const authz = await requireRole(req, ws, 'experiments');
    if (!authz.ok) return refuse(res, authz);
    const action = typeof body?.action === 'string' ? body.action : '';
    try {
      switch (action) {
        case 'create': {
          // `source` is NOT taken from the client as a free value: a browser
          // may declare that it is keeping a suggestion, and nothing else.
          const source = body?.source === 'suggested' ? 'suggested' : 'owner';
          const created = await createStepFunnel(store, ws, {
            name: body?.name,
            steps: body?.steps,
            source,
          });
          return json(res, 200, { funnel: created }), true;
        }
        case 'rename': {
          const id = funnelId(body);
          if (!id) return json(res, 400, { error: 'bad_funnel' }), true;
          const renamed = await renameFunnel(store, ws, id, body?.name);
          if (!renamed) return json(res, 404, { error: 'not_found' }), true;
          return json(res, 200, { funnel: renamed }), true;
        }
        case 'steps': {
          const id = funnelId(body);
          if (!id) return json(res, 400, { error: 'bad_funnel' }), true;
          const saved = await replaceFunnelSteps(store, ws, id, body?.steps);
          if (!saved) return json(res, 404, { error: 'not_found' }), true;
          return json(res, 200, { funnel: saved }), true;
        }
        case 'accept': {
          const id = funnelId(body);
          if (!id) return json(res, 400, { error: 'bad_funnel' }), true;
          const kept = await acceptSuggestedFunnel(store, ws, id);
          if (!kept) return json(res, 404, { error: 'not_found' }), true;
          return json(res, 200, { funnel: kept }), true;
        }
        case 'delete': {
          const id = funnelId(body);
          if (!id) return json(res, 400, { error: 'bad_funnel' }), true;
          const outcome = await deleteFunnel(store, ws, id);
          if (outcome === 'not_found') return json(res, 404, { error: 'not_found' }), true;
          if (outcome === 'main_funnel') {
            return (
              json(res, 409, {
                error: 'main_funnel',
                reason:
                  'This is your main funnel, set up for you from your site type, so it cannot be deleted. ' +
                  'You can make your own funnels next to it.',
              }),
              true
            );
          }
          if (outcome === 'stage_model') {
            return (
              json(res, 409, {
                error: 'stage_model',
                reason:
                  'This is the funnel your events are filed against, so it cannot be deleted. ' +
                  'You can rename it, and you can add as many other funnels as you want.',
              }),
              true
            );
          }
          return json(res, 200, { status: 'deleted' }), true;
        }
        default:
          return json(res, 404, { error: 'unknown_action' }), true;
      }
    } catch (error) {
      // Owner input we refused, said as a sentence they can act on. Anything
      // else is ours and must not be reported as their mistake.
      if (error instanceof FunnelNeverSentError) {
        return json(res, 400, { error: error.code, reason: error.message, sent_keys: error.sentKeys }), true;
      }
      if (error instanceof FunnelInputError) {
        return json(res, 400, { error: error.code, reason: error.message }), true;
      }
      throw error;
    }
  }

  return false;
}

/**
 * CVL-388 Funnels left list: each funnel's last 14 full days in the site's own zone, from the days stored once a
 * night (funnel_daily), one read for every funnel; null while none of its days is stored ("counted tonight").
 * CVL-769 (owner 3 Nov): such a funnel (made today) is counted live over the same 14 days, one day per statement as
 * the night stores them, when the site is small enough to count live; a bigger site's row waits for the night.
 */
async function withRecent<F extends { kind: string; steps: unknown[]; needsFixing?: unknown }>(store: PgDriver, ws: string, funnels: F[]) {
  const keyed = funnels.map((f) => ({ f, key: f.kind === 'steps' && f.steps.length > 0 ? stepsKey(compilerSteps(f.steps as never)) : null }));
  const keys = [...new Set(keyed.map((k) => k.key).filter((k): k is string => k !== null))];
  if (keys.length === 0) return funnels.map((f) => ({ ...f, recent: null }));
  const zone = (await store.query<{ tz: string }>(REPORT_ZONE_SQL, [ws]))[0]?.tz ?? 'UTC';
  const win = recentWindow(new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date()));
  const rows = await store.query<{ steps_key: string; day: string; counts: number[] }>(FUNNEL_RECENT_SQL, [ws, keys, win.from, win.to]);
  const out = keyed.map(({ f, key }) => ({ f, key, recent: key ? recentFromDays(rows.filter((r) => r.steps_key === key), win) : null }));
  const waiting = out.filter((o) => o.key && o.recent === null && !o.f.needsFixing);
  if (waiting.length === 0) return out.map(({ f, recent }) => ({ ...f, recent }));
  const days = Array.from({ length: RECENT_DAYS }, (_, i) => new Date(Date.parse(`${win.to}T00:00:00Z`) - (RECENT_DAYS - 1 - i) * 86_400_000).toISOString().slice(0, 10));
  const [size] = await store.query<{ win: string }>(FUNNEL_SIZE_SQL, [ws, days[0], win.to, win.to]);
  if (Number(size?.win ?? 0) <= FUNNEL_LIVE_MAX_PAGEVIEWS) {
    for (const o of waiting) {
      const { sql, stepParams } = buildFunnelSql(compilerSteps(o.f.steps as never));
      const counted: Array<{ day: string; counts: number[] }> = [];
      for (const day of days) {
        const [row] = await store.query<{ blob: { steps: number[] } }>(zoned(sql, zone), [ws, day, day, ...stepParams]);
        counted.push({ day, counts: row?.blob.steps ?? [] });
      }
      o.recent = recentFromDays(counted, win);
    }
  }
  return out.map(({ f, recent }) => ({ ...f, recent }));
}
