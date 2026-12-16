// SEO service for the dashboard preview — the DataForSEO wrapper.
// Binds 127.0.0.1 only; the Supabase and DataForSEO credentials never reach
// the browser — the Vite dev server proxies /seo/* here. GET routes are
// read-only against prod (TTL-cached, one blob each, SQL in seo-sql.mjs).
// POST /seo/action is the paid/setup surface: ROLE-GATED at `owner` against
// workspace_members (seo-authz.mjs), budget gated, metered from the envelope.
//
// Money rules: .claude/skills/cvl-conversion-operator/reference/dataforseo.md —
// cost only from the envelope; HTTP 200 can still be a failed task; not-ready ≠
// empty ≠ failed. Budget rule is CVL-86's: per-day ceiling
// workspaces.operator_daily_cost_cap_usd (platform default $5 when unset),
// ledger operator_runs.cost_usd summed over current_date.
import { createRoomRoutes, ROOM_PAID_ACTIONS } from './seo-room-server.mjs'; // SEO room rebuild (PRD 2026-10-07)
import { noteNotifyRequest } from './notify-requests.mjs'; // #7: who to tell when a long job ends
import http from 'node:http';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  SEO_AI_SQL,
  SEO_AUDIT_SQL,
  SEO_BACKLINKS_SQL,
  SEO_COMPETITORS_SQL,
  SEO_CONNECTIONS_SQL,
  SEO_KEYWORDS_SQL,
  SEO_RANK_SQL,
  SEO_RANK_HISTORY_SQL,
  rankHistoryParams,
  SEO_STATUS_SQL,
} from './seo-sql.mjs';
import { AUTHORITY_PAID_ACTIONS, RESEARCH_PAID_ACTIONS, createSeoActions } from './seo-actions.mjs';
import { domainBlob } from './seo-domain.mjs';
import { AUTHORITY_READ_ROUTES } from './seo-authority-sql.mjs'; // not via seo-sql.mjs: Ask's role never reads these
import { createAuditPoll } from './seo-audit-poll.mjs';
import { createAuditCompareRoute, createAuditExportRoute, createAuditIssuePagesRoute, createAuditIssueTypesRoute, createAuditLighthouseRoute, createAuditRowsRoute, createRunHistoryRoute, createSpeedRoutes } from './seo-audit-rows.mjs';
import { streamCrawl } from './seo-crawl-stream.mjs';
import { pollRankChecks } from './seo-rank-poll.mjs';
import { SEO_SAVED_SQL, savedPageParams } from './seo-saved-sql.mjs'; // wave 2 P2: the saved keywords list
import {
  DFS_BASE,
  DataForSeoError,
  dataForSeoAccount,
  hasDataForSeoCredentials,
  postWithRetry,
  serpTaskPostUsdPerPage,
  SERP_TASK_POST_USD_PER_PAGE_PINNED,
} from './seo-client.mjs';

// Environment resolution, the per-day budget gate and the /seo/action input
// validation live in seo-guards.mjs, re-exported here because they are part of
// this module's published contract — the server test imports budgetGate and the
// platform cap from this file.
import { DEFAULT_DAILY_OPERATOR_COST_CAP_USD, budgetGate, holdForAction, readJsonBody, resolveEnv, withPlatformHolds } from './seo-guards.mjs';
import { createRequireRole } from './seo-authz.mjs';
import { createLogRoutes } from './seo-logs.mjs';
import { createShareRoutes } from './seo-share.mjs';
import { stampAuditFlags } from './seo-audit-flags.mjs';
import { withStakeIfOn } from './seo-stake.mjs';
import { createWhiteLabelRoutes } from './seo-white-label.mjs';
import { createTemplateRoutes } from './seo-report-templates.mjs';
import { createContextRoutes } from './seo-site-context.mjs';
import { busiestWorkspace } from './seo-default-workspace.mjs'; // moved out at the 500-line ceiling (merge train, SEO wave 2)
import { meterRunCost } from './seo-meter.mjs'; // the one vendor-cost write; Jev's spend goes through it too
import { SUPABASE_SSL } from './supabase-ca.mjs'; // pinned Supabase CA (CVL-SEC-01)
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';
/** CVL-446 #7b: a press answer without its vendor cost (seo-actions*.mjs return costUsd for the ledger, not the owner). */
const withoutCost = (b) => (b && typeof b === 'object' && !Array.isArray(b) && 'costUsd' in b ? (({ costUsd: _c, ...rest }) => rest)(b) : b);
export { DEFAULT_DAILY_OPERATOR_COST_CAP_USD, budgetGate, resolveEnv };
const PORT = 8789;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Manual pulls are metered under one run_type, like any operator run. */
export const SEO_RUN_TYPE = 'seo_manual_pull';
// ── The server ──────────────────────────────────────────────────────────────

const READ_ROUTES = {
  '/seo/rank': { ttl: 60_000, sql: SEO_RANK_SQL },
  '/seo/rank-history': { ttl: 60_000, sql: SEO_RANK_HISTORY_SQL, params: rankHistoryParams }, // one market's 90 days
  '/seo/keywords': { ttl: 60_000, sql: SEO_KEYWORDS_SQL },
  '/seo/competitors': { ttl: 60_000, sql: SEO_COMPETITORS_SQL },
  '/seo/backlinks': { ttl: 60_000, sql: SEO_BACKLINKS_SQL },
  '/seo/audit': { ttl: 15_000, sql: SEO_AUDIT_SQL }, // short TTL: the crawl poller writes
  '/seo/ai': { ttl: 60_000, sql: SEO_AI_SQL },
  // Which Google accounts this workspace has connected. Longer TTL: this
  // changes when a person clicks Connect, not on a schedule.
  '/seo/connections': { ttl: 120_000, sql: SEO_CONNECTIONS_SQL },
  ...AUTHORITY_READ_ROUTES, // SEO wave 2 (R4): the bought backlink lists and asked questions, read free
  '/seo/saved': { ttl: 60_000, sql: SEO_SAVED_SQL, params: savedPageParams }, // paged (scale review)
};

/**
 * deps: { pool, env, dfsBaseUrl, defaultWorkspace, requireRole, now, domains, isFlagOn }.
 * The pool is anything with query(sql, params) — pg.Pool in prod, a stub in
 * tests. `env` is the resolved env map; the DataForSEO credentials and the
 * Supabase JWT keys are read from it, values never logged. `requireRole` is a
 * test seam: production builds it from pool + env. */
/**
 * The actions that spend at DataForSEO (seo-actions-paid.mjs, seo-actions-rank.mjs,
 * seo-actions-audit.mjs). They take the "Use AI & paid scans" right; the free
 * setup actions in seo-actions.mjs take "Funnels, alerts & tests".
 */
const PAID_ACTIONS = new Set([
  'run-rank-now', 'refresh-competitors', 'refresh-backlinks', 'refresh-link-gap', 'suggest-keywords',
  'research-keywords', 'refresh-ai-visibility', 'run-audit', 'claim-scan', 'run-list-audit', 'recheck-issue', 'domain-overview', 'competitor-audit', 'seo-report',
  ...AUTHORITY_PAID_ACTIONS, ...RESEARCH_PAID_ACTIONS, ...ROOM_PAID_ACTIONS, 'refresh-keyword-gap', 'draft-from-issue', // CF-08: both spend
]);

/** What a seat without the right an action needs is told, whichever right. */
export const SEO_RIGHT_REFUSAL = 'your seat in this workspace does not have the right this action needs';

export function createSeoServer(deps) {
  const { pool, env } = deps;
  // `throttleWaitMs`: how long a call may queue on this process's vendor throttle before refusal.
  const dfsCtx = { env, baseUrl: deps.dfsBaseUrl ?? DFS_BASE, throttleWaitMs: deps.throttleWaitMs };
  // THE ROLE GATE — one per server, so cookie check and membership read share env+pool.
  const requireRole = deps.requireRole ?? createRequireRole({ pool, env });
  // CVL-444 S51/S2: the runtime flag reader, passed in by the door (plain ESM here); none reads every flag OFF.
  const flagOn = deps.isFlagOn ?? (async () => false);
  const configured = hasDataForSeoCredentials(env);
  const cache = new Map(); // key -> {at, body}
  // S29 — server logs, upload and read (seo-logs.mjs). The resolver and the
  // limits are test seams; production passes neither.
  const handleLogs = createLogRoutes({
    pool, env, requireRole, resolver: deps.logResolver, limits: deps.logLimits, verifyLimits: deps.logVerifyLimits, isFlagOn: flagOn, lists: deps.logLists,
  });
  // Share links (S30), white-label (S31), report templates and site context (wave 3): each reads its own `ws` and gate.
  const ownRoutes = {
    '/seo/shares': createShareRoutes({ pool, requireRole }), '/seo/report-templates': createTemplateRoutes({ pool, requireRole }),
    '/seo/white-label': createWhiteLabelRoutes({ pool, requireRole, env, domains: deps.domains, resolveTxt: deps.resolveTxt }),
    '/seo/context': createContextRoutes({ pool, requireRole }), '/seo/speed': createSpeedRoutes({ pool, env, requireRole }), // wave 4 E: stored speed, queued on a press
  };

  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    // CVL-446 #7b: no credit figure ever (CVL-448), and under Pricing v2 no dollar figure (supersedes CVL-401 D24 there).
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };

  async function cachedBlob(key, ttlMs, sql, params) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return JSON.parse(hit.body);
    const { rows } = await pool.query(sql, params);
    const blob = rows[0]?.blob ?? rows[0] ?? {};
    cache.set(key, { at: Date.now(), body: JSON.stringify(blob) });
    return blob;
  }

  const bust = (ws) => {
    for (const key of cache.keys()) if (key.endsWith(`|${ws}`)) cache.delete(key);
  };

  // ── Budget + ledger, against OUR database ──

  async function daySpend(ws) {
    // 0276: the site's day off the vendor ledger (greatest of operator_runs and vendor_calls).
    const { rows } = await pool.query(`select cvl_site_day_spend($1)::text as spend`, [ws]);
    return Number(rows[0]?.spend ?? 0);
  }

  async function capFor(ws) {
    const { rows } = await pool.query(
      `select operator_daily_cost_cap_usd::text as cap from workspaces where id = $1`,
      [ws],
    );
    const cap = rows[0]?.cap;
    return cap != null
      ? { capUsd: Number(cap), isPlatformDefault: false }
      : { capUsd: DEFAULT_DAILY_OPERATOR_COST_CAP_USD, isPlatformDefault: true };
  }

  /** Upsert-and-add on (workspace, run_type, run_date) — the day's row
   *  accumulates, a duplicate fire never creates a second (seo-meter.mjs). */
  const meter = (ws, costUsd, facts) => meterRunCost(pool, ws, SEO_RUN_TYPE, costUsd, facts); // facts: who pays (CVL-388 S2)

  /** The gate every paid action passes. Answers the refusal body, or null. */
  async function gate(ws, usdMax) {
    const spendUsd = await daySpend(ws);
    const { capUsd, isPlatformDefault } = await capFor(ws);
    const verdict = budgetGate({ spendUsd, capUsd, usdMax });
    if (verdict.action === 'abort') {
      // CVL-446 #7: no dollar figure leaves the server (the keys stay, null, for the room's older clients).
      return { error: 'budget_exceeded', reason: verdict.reason, spentTodayUsd: null, capUsd: null, isPlatformDefault };
    }
    return null;
  }

  /** Ledger-first metering for a thrown refusal that still carried a cost
   *  (manual §3.4: a charge read and then discarded leaves money off the
   *  column the daily stop sums). */
  async function meterRefusal(ws, error, facts) {
    const charged = error instanceof DataForSeoError ? error.envelope?.costUsd : null;
    if (typeof charged === 'number' && Number.isFinite(charged) && charged > 0) {
      await meter(ws, charged, facts);
    }
  }

  function actionFailure(res, ws, error, what) {
    if (error instanceof DataForSeoError && error.haltTenant) {
      // Payment wall: the tenant's pulls stop and today's data is MISSING.
      return json(res, 402, {
        error: 'provider_payment_required',
        reason: `The search-data provider refused payment, so ${what} was not bought. ` +
          'Anything not measured today is missing, not unchanged.',
      });
    }
    if (error instanceof DataForSeoError && error.contractDrift) {
      return json(res, 502, {
        error: 'provider_contract_drift',
        reason: `The search-data provider changed its API, so ${what} was not bought. This needs a person.`,
      });
    }
    console.error(`seo action failed (${what}):`, error.message);
    return json(res, 502, {
      error: 'provider_unavailable',
      reason: `The search-data provider would not answer, so ${what} did not happen. Nothing was recorded as measured.`,
    });
  }

  // ── Read side ──

  /**
   * THE PRIMARY MARKET, and the name says so because the pick is real.
   *
   * A workspace holds one row per market since migration 0114. Every caller
   * below needs exactly one — the site domain for a crawl or a backlink pull,
   * or one locale for a Labs lookup — so one has to be chosen, and an
   * unordered `rows[0]` would choose a different one on different nights and
   * label the answer with whichever it got.
   *
   * THE OWNER'S OWN ANSWER COMES FIRST (S30, 0171). `is_primary` is the Market
   * he confirmed in the bar above the room, and until this ordering read it the
   * column was write-only: the bar named one country while every paid pull
   * underneath it ran in whichever row sorted first. After him the order is the
   * key's own — location, then language, then device — which is STABLE, not a
   * ranking: it does not say which of an owner's markets matters most, only
   * that the same one is picked every time. `rank-market-plan.ts` makes the
   * same pick for the nightly batch, for the same reason.
   */
  async function primaryRankMarket(ws) {
    const { rows } = await pool.query(
      `select target_domain, depth, location_code, language_code, device, keywords
         from seo_rank_targets where workspace_id = $1
        order by is_primary desc, location_code, language_code, device
        limit 1`,
      [ws],
    );
    return rows[0] ?? null;
  }

  /** The status blob: OUR ledger and ceiling, plus the provider's balance
   *  and live unit prices (free call, short-cached). A quote is not a spend,
   *  so a failed price-map read degrades to the pinned rates saying they
   *  were not re-checked today — never to a fake zero. */
  async function statusBlob(ws) {
    const blob = await cachedBlob(`/seo/status|${ws}`, 30_000, SEO_STATUS_SQL, [ws]);
    const out = {
      ...blob,
      configured,
      platformDefaultCapUsd: DEFAULT_DAILY_OPERATOR_COST_CAP_USD,
      prices: null,
      balanceUsd: null,
      providerReadAt: null,
    };
    if (configured) {
      // NOT keyed on the workspace — see seo-status-cache.test.ts for why.
      const key = '/seo/status-provider';
      const hit = cache.get(key);
      // A good read lives five minutes. A FAILED read lives one: the status
      // strip sits on every SEO tab and the crawl tab re-reads it every 20s
      // while a crawl runs, so without a negative cache an unhealthy vendor
      // was re-called on every tick and a hanging one stalled each read for
      // the full 30s transport timeout. The strip says "unreadable" from the
      // cached failure instead, and asks again a minute later.
      const ttl = hit?.failed ? 60_000 : 300_000;
      if (hit && Date.now() - hit.at < ttl) {
        if (!hit.failed) Object.assign(out, JSON.parse(hit.body));
      } else {
        try {
          const account = await dataForSeoAccount({ ...dfsCtx, timeoutMs: 8_000 });
          const prices = {
            serpPerPageUsd: serpTaskPostUsdPerPage(account.price),
            pinnedSerpPerPageUsd: SERP_TASK_POST_USD_PER_PAGE_PINNED,
          };
          const provider = {
            balanceUsd: account.balanceUsd,
            prices,
            providerReadAt: new Date().toISOString(),
          };
          cache.set(key, { at: Date.now(), body: JSON.stringify(provider) });
          Object.assign(out, provider);
        } catch {
          // Balance unreadable: the card says so (balanceUsd stays null), and
          // the failure is remembered for a minute rather than retried per tick.
          cache.set(key, { at: Date.now(), failed: true, body: 'null' });
        }
      }
    }
    return out;
  }

  // The audit poll, both providers, in seo-audit-poll.mjs — this file is at
  // its 500-line ceiling and the next piece extracts.
  const room = createRoomRoutes({ ...deps, pool, env, dfsCtx, configured, bust, requireRole }); // reads, actions, the automatic chain
  const { pollAudit } = createAuditPoll({ pool, env, dfsCtx, configured, bust, isFlagOn: flagOn, onCrawlDone: (ws, crawlId) => room.chain.enqueue(ws, { crawlId }) });
  const auditDoors = { '/seo/audit/rows': createAuditRowsRoute({ pool, env }), '/seo/audit/compare': createAuditCompareRoute({ pool, env }), '/seo/audit/history': createRunHistoryRoute({ pool, env, isFlagOn: flagOn }),
    '/seo/audit/export': createAuditExportRoute({ pool, env, isFlagOn: flagOn }), // S24 — the crawl as one .xlsx; CVL-463 #27 the shared flag reader, as issue-types
    '/seo/audit/lighthouse': createAuditLighthouseRoute({ pool, env }), // P9 — on the owner's press only
    '/seo/audit/issue-types': createAuditIssueTypesRoute({ pool, env, isFlagOn: flagOn }), '/seo/audit/issue-pages': createAuditIssuePagesRoute({ pool, env, isFlagOn: flagOn }) }; // PT21 by page type; CVL-461 S11 every affected page

  // ── Actions ──

  /** Every paid action's shared prelude: token (done by caller), configured
   *  creds, budget gate. Answers the refusal body, or null to proceed. */
  async function paidPrelude(ws, usdMax, holdUsd = usdMax) { // holdUsd: the platform hold, when the site's own figure is 0
    if (!configured) {
      return {
        status: 503,
        body: {
          error: 'not_configured',
          reason:
            'The search-data provider is not configured on this machine, so nothing was bought. ' +
            'The stored data above still reads normally.',
        },
      };
    }
    const refusal = (await gate(ws, usdMax)) ?? (await holdForAction(pool, ws, Math.max(usdMax, holdUsd))); // CVL-712: the site, then held on the platform day, never below the press's own figure
    return refusal ? { status: 402, body: refusal } : null;
  }

  // The ten handlers, bound to this server's pool, provider context and gates.
  // They live in seo-actions.mjs: they are the only code here that spends
  // money, and they reach the provider ONLY through the meter/prelude passed in.
  const actions = createSeoActions({
    pool, isFlagOn: deps.isFlagOn, // CVL-461 S19: the door's flag reader (30 s cache); seo-recheck-first.mjs falls back without one
    dfsCtx,
    configured,
    // The audit handler talks to our own crawler, not the vendor, so it needs
    // the env map rather than the DataForSEO context.
    env,
    bust,
    meter,
    meterRefusal,
    paidPrelude,
    // Named for what it is: ONE market, deterministically chosen. Handlers that
    // need a domain or a locale get the primary one; nothing here fans out
    // across markets, and the two that are market-sensitive say so.
    primaryRankMarket, isFlagOn: flagOn, // CVL-461 S9: the flag reader, for seo_recheck_v2 (seo-recheck.mjs)
  });
  Object.assign(actions, room.actions);

  // ROLE-GATED at `owner` (`docs/DESIGN.md` §7.2); `X-Owner-Token` used to be the
  // whole of it — seo-authz.mjs has the history. The check is HERE, not in the
  // staging wrapper, because `ws` rides the JSON body a wrapper cannot consume
  // and still forward. It runs after `ws` is parsed and before the action lookup
  // (so a refusal names no actions) and before `meter` (so it buys nothing).
  async function handleAction(req, res) {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return json(res, 400, { error: 'bad_body' });
    }
    const ws = String(body?.ws ?? '');
    if (!UUID_RE.test(ws)) return json(res, 400, { error: 'bad_workspace' });
    // TEAM-INVITES S2 (§3.2): a paid action needs "Use AI & paid scans", every
    // other action "Funnels, alerts & tests". The right is chosen from the NAME
    // the caller sent, before the name is looked up, so an invented action is
    // refused exactly like a real free one — a refusal still names no actions.
    // Orchestrator 10-18: Check now is free (capped once a day per search), so it takes "Tasks &
    // recommendations", not "Use AI & paid scans"; a view-only seat holds neither.
    const right = body?.action === 'run-rank-now' ? 'tasks' : PAID_ACTIONS.has(String(body?.action)) ? 'ai_spend' : 'experiments';
    const authz = await requireRole(req, ws, right);
    if (!authz.ok) {
      // ONE SENTENCE FOR EITHER MISSING RIGHT. Naming which right was missing
      // would tell a seat whether the name it sent is a paid action — the
      // vocabulary this refusal exists not to leak.
      const error = authz.error.endsWith(' right is required') ? SEO_RIGHT_REFUSAL : authz.error;
      return json(res, authz.status, { error });
    }
    const action = actions[body?.action];
    if (!action) return json(res, 404, { error: 'unknown_action' });
    try {
      // The verified account rides as its own argument, never through the body
      // (claim-scan looks up that account's workspaces: seo-claim-site.mjs).
      const result = await withPlatformHolds(pool, () => action(ws, body, { userId: authz.account?.userId ?? null, tasks: () => requireRole(req, ws, 'tasks') })); // CVL-712: holds end with it
      await noteNotifyRequest(pool, { ws, action: body.action, result, body, userId: authz.account?.userId ?? null });
      // CVL-446 #7b: a press never answers with what it cost: ceil(costUsd x 3000) is the exact charge (no screen reads it).
      if (result?.body) return json(res, result.status, withoutCost(result.body));
      const { _status, ...rest } = result ?? {};
      return json(res, _status ?? 200, withoutCost(rest));
    } catch (error) {
      await noteNotifyRequest(pool, { ws, action: body.action, error, body, userId: authz.account?.userId ?? null });
      if (error instanceof DataForSeoError) return actionFailure(res, ws, error, 'that');
      return json(res, 400, { error: 'bad_request', reason: error.message });
    }
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'POST' && url.pathname === '/seo/action') {
        await handleAction(req, res);
        return;
      }
      // Both methods, and an explicit `ws` on both: an upload is a write, so
      // it never falls back to the deployment's default workspace.
      if (url.pathname === '/seo/logs') {
        await handleLogs(req, res, url.searchParams.get('ws') ?? '');
        return;
      }
      if (Object.hasOwn(ownRoutes, url.pathname)) {
        await ownRoutes[url.pathname](req, res, url.searchParams.get('ws') ?? '');
        return;
      }
      if (req.method !== 'GET') {
        res.writeHead(405).end();
        return;
      }
      const ws = url.searchParams.get('ws') ?? deps.defaultWorkspace ?? '';
      if (!UUID_RE.test(ws)) {
        res.writeHead(400).end();
        return;
      }
      if (url.pathname === '/seo/status') {
        json(res, 200, await statusBlob(ws));
        return;
      }
      // The crawl, live: the spider's own frames under this workspace's tenant.
      if (url.pathname === '/seo/crawl/stream') {
        const runId = url.searchParams.get('runId') ?? '';
        if (runId === '' || runId.length > 128) {
          json(res, 400, { error: 'runId is required' });
          return;
        }
        await streamCrawl(req, res, { env, ws, runId });
        return;
      }
      // S50 / S23 — a crawl's rows, and two crawls compared, one page per request, from the crawler.
      if (Object.hasOwn(auditDoors, url.pathname)) return void (await auditDoors[url.pathname](res, ws, url.searchParams));
      // C18: collect a rank check the owner ran BEFORE the room answers. The Rank tracking room reads
      // /seo/rank?room=1, which room.handle answers, so a collect placed after it never ran for the
      // [removed when published: a note that named a real site or a private business detail]
      if (url.pathname === '/seo/rank') await pollRankChecks({ pool, dfsCtx, configured, bust }, ws);
      if (await room.handle(req, res, url, ws)) return;
      if (url.pathname === '/seo/domain') return void json(res, 200, await domainBlob(pool, ws, url.searchParams.get('id'))); // P5: stored lookups (D: one by id), a read
      const route = READ_ROUTES[url.pathname];
      if (!route) {
        res.writeHead(404).end();
        return;
      }
      if (url.pathname === '/seo/audit') await pollAudit(ws);
      // `fresh=1` skips the TTL for THIS read and refills the cache from it.
      // These routes are one SQL statement against our own database and cost
      // nothing at the provider — but the cache has no way to hear about a
      // change made on another service. Connecting Search Console happens on
      // the connect service, so without this an owner who just connected it
      // waits out a 120-second cache with no control that can clear it.
      const fresh = url.searchParams.get('fresh') === '1';
      const extra = route.params?.(url.searchParams) ?? []; // a route's own query params, validated there
      const blob = await cachedBlob(`${url.pathname}?${JSON.stringify(extra)}|${ws}`, fresh ? 0 : route.ttl, route.sql, [ws, ...extra]);
      // The read's runtime flags, all in seo-audit-flags.mjs (CVL-444 S2/S6/S20, CVL-461 S12/S13/S15/S21), then each finding's stake (S14, seo-stake.mjs); off, as before.
      json(res, 200, url.pathname === '/seo/audit' ? await withStakeIfOn(await stampAuditFlags(blob, { pool, flagOn }), { pool, flagOn, readGsc: (sql) => cachedBlob(`/seo/audit:stake|${ws}`, fresh ? 0 : route.ttl, sql, [ws]) }) : blob);
    } catch (err) {
      console.error(`${url.pathname} failed:`, err.message);
      json(res, 502, { error: 'query failed' });
    }
  });
}

// ── main ────────────────────────────────────────────────────────────────────

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const env = resolveEnv();
  const password = env.CONVERTLYFT_DB_PASSWORD;
  if (!password) throw new Error('CONVERTLYFT_DB_PASSWORD not found');
  const pool = new pg.Pool({
    connectionString: `postgresql://postgres.xxxxxxxxxxxxxxxxxxxx:${encodeURIComponent(password)}@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`,
    ssl: SUPABASE_SSL,
    connectionTimeoutMillis: 10_000,
    max: 1,
  }).on('error', (error) => console.error('[cvl-db] idle pool client failed — connection dropped, not a query:', error));
  const server = createSeoServer({
    pool,
    env,
    dfsBaseUrl: env.DATAFORSEO_BASE_URL, // set to the sandbox base for free smoke runs
    // Which workspace an unparameterised call answers about. Naming a tenant
    // here made one account the platform's default; resolved from the data
    // instead (busiest), overridable per deployment.
    defaultWorkspace: env.CVL_DEFAULT_WORKSPACE ?? (await busiestWorkspace(pool)),
  });
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`seo server on http://127.0.0.1:${PORT}/seo/status`);
    if (!hasDataForSeoCredentials(env)) {
      console.warn('no DataForSEO credentials — read routes work, paid actions answer not_configured');
    }
  });
}
