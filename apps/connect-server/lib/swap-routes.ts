/**
 * The Swaps room's read and its four writes (docs/DESIGN.md §10c, Phase 8c).
 *
 *   GET  /connect/swaps   every swap on this site, the master switch, and the
 *                         line the tag has to be installed as for a swap to
 *                         beat the paint
 *   POST /connect/swaps   save · enable · disable · delete · pause · preview
 *
 * WHY HERE AND NOT apps/web/server.mjs — the same reason `alert-routes.ts` and
 * `destination-routes.ts` give: that service is read-only by construction (its
 * dispatcher never looks at `req.method`, it binds 127.0.0.1 with no auth at
 * all, and its header says so). These routes write rows in the production
 * database.
 *
 * EVERY WRITE IS `owner`, AND THIS ONE IS NOT A CLOSE CALL. A swap puts words
 * on the customer's live homepage for a population somebody chose. A read-only
 * member may look at every one of them and change none. The read is `member`,
 * like every other room's.
 *
 * A NEW ROUTE ADDED HERE WITHOUT ITS OWN `requireRole` IS OPEN — there is no
 * service-wide gate in front of this file (§7.2).
 *
 * THE REFUSAL IS NOT IN THIS FILE. `saveSwap` calls `refuseSwap` before it
 * writes, so "never swap price, stock, legal text, or a claim about the
 * business" holds for every caller rather than for the ones that remembered.
 * This route's only job with a refusal is to hand back the sentence unchanged.
 *
 * EVERY WRITE ANSWERS WITH THE WHOLE LIST, uncached, for the same reason
 * `alert-routes.ts` does: the room re-reads its own write immediately and a
 * cached list would be a coin flip between the new state and the old one.
 */

import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { Authz, RequireRole } from './authz.ts';
import {
  MAX_LIVE_SWAPS,
  compilePlan,
  deleteSwap,
  isSwapTermId,
  listSwaps,
  saveSwap,
  setSwapEnabled,
  setSwapsPaused,
  swapsPausedAt,
  type SwapChangeKind,
  type SwapPageKind,
  type SwapTerm,
  type SwapTermOp,
  SWAP_TERMS,
  SWAP_TERM_IDS,
  SWAP_TERMS_WE_CANNOT_OFFER,
} from '../../../packages/db/src/swaps.ts';
import { SWAP_REFUSAL_NOTES } from '../../../packages/db/src/swap-refusals.ts';
import { mintPreview, readPreview } from './swap-preview-route.ts';
import { previewSecret } from '../../../packages/db/src/swap-preview.ts';
import { asDbDriver } from './ask-tools.ts';
import { listExperiments } from '../../../packages/db/src/experiments-store.ts';
import { listQueued, settleQueued } from '../../../packages/db/src/queued-actions.ts';
import { readArmCounts, readArmStats, readExperiment } from '../../../packages/db/src/experiment-results.ts';
import { judgeTest } from '../../../packages/db/src/experiment-engine.ts';
import { keyedTrackerSrc } from './snippet.ts';
import { createTest, launchTest, listTests, MAX_VARIANTS } from '../../../packages/db/src/swap-tests.ts';
import { stopReasonLine, stopTest } from '../../../packages/db/src/swap-guardrails.ts';
import { pageElements } from '../../../packages/db/src/swap-elements.ts';
import { experimentPower } from '../../../packages/db/src/experiment-power.ts';
import { readSite } from './install-verify.ts';
import { proposeSwapCopy } from './swap-propose.ts';
import { refusal } from '../../../packages/db/src/members.ts';

export interface SwapRouteDeps {
  store: PgDriver;
  /** For the preview token's signature: `CVL_SWAP_PREVIEW_SECRET`, else
   *  `CONNECT_STATE_SECRET` (`previewSecret`), read per request. */
  env?: Record<string, string | undefined>;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
  /** G8: for the model call that proposes wording. */
  fetchImpl?: typeof fetch;
  /** G3: reads one page of the owner's site (SSRF-pinned `readSite`); a seam for tests. */
  readPage?: (url: string) => Promise<{ ok: true; html: string } | { ok: false; fault: string }>;
}

/** G3: the relative improvement the pre-flight sizes a test for, said with the number. */
const PREFLIGHT_LIFT = 0.2;
const PREFLIGHT_DAYS = 28;

async function defaultReadPage(url: string): Promise<{ ok: true; html: string } | { ok: false; fault: string }> {
  const read = await readSite(url);
  return read.ok ? { ok: true, html: read.read.html } : { ok: false, fault: read.fault };
}

/**
 * G3: what the test builder needs before anything is saved — the parts of the
 * page an owner can pick (no selector typed), the goals this site records, and
 * with a goal chosen, how many people a result needs at current traffic.
 *
 * The pre-flight reads 28 days of raw events for ONE page and ONE goal, once,
 * when an owner is setting a test up — not a dashboard read.
 * ponytail: raw bounded read; move to a rollup if setup screens get slow.
 */
async function testSetup(store: PgDriver, ws: string, url: URL, readPage: NonNullable<SwapRouteDeps['readPage']>) {
  const path = (url.searchParams.get('path') ?? '/').slice(0, 300) || '/';
  const goal = url.searchParams.get('goal');
  const arms = Math.min(MAX_VARIANTS + 1, Math.max(2, Number(url.searchParams.get('arms')) || 2));
  const liftAsked = Number(url.searchParams.get('lift'));
  const lift = liftAsked > 0 && liftAsked <= 1 ? liftAsked : PREFLIGHT_LIFT;
  const [site] = await store.query<{ site_url: string | null }>('SELECT site_url FROM workspaces WHERE id = $1', [ws]);
  let pageUrl: string | null = null;
  try {
    const u = new URL(site?.site_url ?? '');
    u.pathname = path.startsWith('/') ? path : `/${path}`;
    u.search = '';
    u.hash = '';
    pageUrl = u.toString();
  } catch {
    pageUrl = null;
  }
  const read = pageUrl ? await readPage(pageUrl) : { ok: false as const, fault: 'no_site_url' };
  const goals = await store.query<{ event_key: string; times: number }>(
    // K4: the hourly rollup (rollup_day is dropped by 0324); the last 28 days, whatever the site's report zone.
    `SELECT k1 AS event_key, sum(n)::int AS times FROM rollup_hour
      WHERE workspace_id = $1 AND grain = 'key' AND hour >= now() - make_interval(days => $2::int) AND k1 IS NOT NULL
        AND k1 NOT IN ('pageview', 'pageleave', 'web_vitals', 'heatmap', 'experiment_exposure')
      GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 30`,
    [ws, PREFLIGHT_DAYS],
  );
  let preflight: Record<string, unknown> | null = null;
  if (goal) {
    const [counts] = await store.query<{ visitors: number; converted: number }>(
      `WITH v AS (
         SELECT DISTINCT visitor_id FROM events_v2
          WHERE workspace_id = $1 AND event_key = 'pageview' AND path = $2
            AND occurred_at >= now() - make_interval(days => $4::int)
       )
       SELECT (SELECT count(*) FROM v)::int AS visitors,
              (SELECT count(DISTINCT e.visitor_id) FROM events_v2 e JOIN v ON v.visitor_id = e.visitor_id
                WHERE e.workspace_id = $1 AND e.event_key = $3
                  AND e.occurred_at >= now() - make_interval(days => $4::int))::int AS converted`,
      [ws, path, goal, PREFLIGHT_DAYS],
    );
    const visitors = counts?.visitors ?? 0;
    const converted = counts?.converted ?? 0;
    const power = experimentPower({
      baselineRate: visitors > 0 ? converted / visitors : 0,
      relativeLift: lift,
      visitorsPerDay: visitors / PREFLIGHT_DAYS,
      arms,
    });
    preflight = {
      days_read: PREFLIGHT_DAYS,
      visitors,
      converted,
      lift,
      per_arm: Number.isFinite(power.perArm) ? power.perArm : null,
      days: power.days,
      line: power.line,
    };
  }
  return {
    path,
    page_url: pageUrl,
    site_url: site?.site_url ?? null,
    elements: read.ok ? pageElements(read.html) : null,
    fault: read.ok ? null : read.fault,
    goals,
    preflight,
  };
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function refuse(res: http.ServerResponse, denied: Extract<Authz, { ok: false }>): true {
  json(res, denied.status, { error: denied.error });
  return true;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_KINDS = new Set(['any', 'exact', 'prefix']);
const CHANGE_KINDS = new Set(['text', 'html', 'href', 'image', 'class']);
const TERM_OPS = new Set(['is', 'is_not', 'contains', 'starts_with']);
/** A rule with more terms than this is a rule nobody can read back. */
const MAX_TERMS = 6;

/** Owner input we refused, with a sentence they can act on. */
class SwapInputError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function readString(value: unknown, field: string, max: number, required: boolean): string {
  if (value == null || value === '') {
    if (required) throw new SwapInputError(`missing_${field}`, `${field.replace(/_/g, ' ')} cannot be empty.`);
    return '';
  }
  if (typeof value !== 'string' || value.length > max) {
    throw new SwapInputError(`bad_${field}`, `That ${field.replace(/_/g, ' ')} is not something we can use.`);
  }
  return value;
}

/**
 * The rule, validated term by term.
 *
 * A term the tag cannot answer is REFUSED here rather than stored: the engine
 * treats an unknown term as "does not match", so a stored one would be a swap
 * that silently never fires and a room that shows it as live.
 *
 * AND `null` MEANS "NOT STATED", NOT "EVERYBODY". This used to return `[]` for
 * an absent key, and `[]` is everybody (`0140_swaps.sql`: "An empty array is
 * everybody ... and is not the same thing as a missing rule"). So a save that
 * omitted `audience` widened a targeted swap to every visitor, recompiled it
 * into `tracker_config`, and returned 200 — with no refusal and no notice.
 * Notice the asymmetry two functions up: an UNRECOGNISED term is refused
 * precisely so a swap cannot silently never fire. Silently firing for EVERYONE
 * is the more dangerous half of the same mistake and was the unguarded one.
 */
function readAudience(value: unknown): SwapTerm[] | null {
  if (value == null) return null;
  if (!Array.isArray(value)) {
    throw new SwapInputError('bad_audience', 'That audience is not a list of conditions.');
  }
  if (value.length > MAX_TERMS) {
    throw new SwapInputError(
      'too_many_terms',
      `A swap can have up to ${MAX_TERMS} conditions. More than that and nobody can tell who it is for.`,
    );
  }
  return value.map((raw) => {
    const term = raw as { t?: unknown; op?: unknown; v?: unknown };
    if (!isSwapTermId(term.t)) {
      throw new SwapInputError('unknown_term', 'That is not something the tag can check before your page draws.');
    }
    if (typeof term.op !== 'string' || !TERM_OPS.has(term.op)) {
      throw new SwapInputError('bad_term_op', 'That is not a comparison we can make.');
    }
    const v = readString(term.v, 'condition', 300, false);
    return { t: term.t, op: term.op as SwapTermOp, v };
  });
}

/**
 * THE LINE THE TAG HAS TO BE INSTALLED AS, and it is not today's line.
 *
 * Two differences from the snippet the Install room hands out, and both are
 * forced by physics rather than by preference:
 *
 *   ?k=<public key>   the plan is BAKED into the served file (CVL-357). A tag
 *                     with no key is served the unconfigured artifact, so it
 *                     carries no swaps at all — there is nothing for it to
 *                     read and no request it is allowed to make (§10c.3.1).
 *   no `defer`        MEASURED, `packages/tracker/tests/swap-flicker.test.ts`,
 *                     Chromium: with `defer` the original headline was painted
 *                     at 40ms and the swap landed at 425ms — 25 frames of
 *                     visible flicker. Without it, zero frames of 28 carried
 *                     the original. A deferred script does not run until the
 *                     document is parsed, and the page has painted long before.
 */
export function swapSnippet(publicKey: string): string {
  return `<script src="${keyedTrackerSrc(publicKey)}" data-workspace-key="${publicKey}"></script>`;
}

async function readState(store: PgDriver, ws: string): Promise<Record<string, unknown>> {
  const [rows, paused, keys] = await Promise.all([
    listSwaps(store, ws),
    swapsPausedAt(store, ws),
    store.query<{ public_key: string; site_url: string | null }>(
      'SELECT public_key, site_url FROM workspaces WHERE id = $1',
      [ws],
    ),
  ]);
  const publicKey = keys[0]?.public_key ?? '';
  const plan = compilePlan(rows, paused !== null);
  const live = new Set(plan.items.map((i) => i.id));
  // WHY A ROW IS NOT IN THE TAG, when the reason is that the COMPILE refused
  // it rather than that the owner switched it off or the cap ran out. Such a
  // row can only exist if something other than `saveSwap` wrote it, and the
  // whole argument for re-validating at compile time is that the owner is told
  // which rule broke instead of watching a swap quietly disappear.
  const refusedById = new Map(plan.refused.map((r) => [r.id, r.because]));
  const tests = await listTests(store, ws);
  return {
    // G3: a test's arms are managed by the test, not one by one in the list.
    tests: tests.map((t) => ({
      ...t,
      stop_line: stopReasonLine(t.stop_reason, t.arms_split),
      arms: rows
        .filter((r) => r.experiment_id === t.id)
        .map((r) => ({ arm: r.arm, swap_id: r.id, text: r.change_value, in_tag: live.has(r.id) })),
    })),
    swaps: rows.filter((r) => !r.experiment_id).map((r) => ({
      ...r,
      // WHETHER THIS ROW IS ACTUALLY IN THE TAG. Enabled is what the owner
      // asked for; this is what is true. They differ when the workspace is
      // paused, or when the row is past the cap — and a room that showed only
      // the first would be showing a swap as live that is not on the site.
      in_tag: live.has(r.id),
      refused_because: refusedById.get(r.id) ?? null,
    })),
    refused: plan.refused.map((r) => ({ ...r })),
    paused_at: paused,
    max_live: MAX_LIVE_SWAPS,
    baked_items: plan.items.length,
    // The bytes this costs on every page of the site, measured rather than
    // implied — §3.1, never a number we did not compute.
    baked_bytes: plan.items.length === 0 ? 0 : JSON.stringify(plan).length,
    site_url: keys[0]?.site_url ?? null,
    snippet: publicKey === '' ? null : swapSnippet(publicKey),

    // THE CATALOGUE IS SENT, NOT TYPED IN THE APP, and that is the same
    // decision `billing.ts` records about the tier table: the dashboard cannot
    // import `@convertlyft/db` (the barrel re-exports `./driver`, which would
    // put `pg` in the browser bundle), so a term list typed over there would be
    // a second copy of this one that nothing compares to it. The builder can
    // then only ever offer conditions the tag actually evaluates.
    terms: SWAP_TERM_IDS.map((id) => ({
      id,
      label: SWAP_TERMS[id].label,
      help: SWAP_TERMS[id].help,
      options: SWAP_TERMS[id].options === null ? null : [...SWAP_TERMS[id].options],
    })),
    // What we will not swap, printed BEFORE anybody is refused (§10c.8).
    refusal_notes: [...SWAP_REFUSAL_NOTES],
    // And what a rule cannot look at, with the reason. §3.2 — say the limit in
    // the same breath as the thing it limits.
    cannot_offer: SWAP_TERMS_WE_CANNOT_OFFER.map((entry) => ({ ...entry })),
  };
}

export async function handleSwapRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: SwapRouteDeps,
): Promise<boolean> {
  const { store, readJson, workspaceFrom, requireRole } = deps;

  /**
   * GET /connect/swaps/preview?token=…&k=… — one drafted swap, for the owner alone.
   *
   * NO SESSION, AND THAT IS THE POINT (§6.6). This is opened in a normal
   * browser on the CUSTOMER'S domain, where our cookie does not exist and could
   * not be sent cross-site anyway. The token is the authority: signed, scoped
   * to one swap, and expiring on its own.
   *
   * IT ANSWERS ONE SWAP, NEVER A LIST. A token names the swap it was minted
   * for, and this reads that row and no other — so a leaked link shows one
   * draft rather than becoming a window onto every unapproved change on the
   * site.
   *
   * CORS IS OPEN AND MUST BE, for the same reason there is no session: the
   * [removed when published: a note that named a real site or a private business detail]
   * ours. What protects the row is the signature AND the asking tag's site
   * key, not the origin.
   */
  if (url.pathname === '/connect/swaps/preview') {
    if ((req.method ?? 'GET') !== 'GET') return false;
    res.setHeader('access-control-allow-origin', '*');
    // [removed when published: a note that named a real site or a private business detail]
    // The checks are in ./swap-preview-route.ts (security review of PR #400).
    const answer = await readPreview(
      store,
      url.searchParams.get('token') ?? '',
      url.searchParams.get('k') ?? '',
      previewSecret(deps.env ?? {}) ?? '',
    );
    return json(res, answer.status, answer.body), true;
  }

  /**
   * GET /connect/swaps/experiments — every experiment on this site, each with
   * its arms and the sentence `readExperiment` produced for it.
   *
   * THE VERDICT IS COMPUTED HERE, NOT IN THE BROWSER. The room must not be able
   * to draw a conclusion the server would not: two rates and a chart tempt a
   * reader into "v1 is winning" long before that is true, and §6.7 exists
   * because it usually is not. The panel renders the sentence it is given.
   */
  if (url.pathname === '/connect/swaps/test-setup') {
    if ((req.method ?? 'GET') !== 'GET') return false;
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    const authz = await requireRole(req, ws, 'experiments');
    if (!authz.ok) return refuse(res, authz);
    return json(res, 200, await testSetup(store, ws, url, deps.readPage ?? defaultReadPage)), true;
  }

  if (url.pathname === '/connect/swaps/experiments') {
    if ((req.method ?? 'GET') !== 'GET') return false;
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    const authz = await requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    // The same adapter ask-tools uses: this service's PgDriver and the db
    // package's are structurally the same and nominally different.
    const db = asDbDriver(store);
    const experiments = await listExperiments(db, ws);
    const out = [];
    const owned = new Map((await listTests(store, ws)).map((t) => [t.id, t]));
    for (const row of experiments) {
      // G5: an owner's test is judged by the results engine — always-valid
      // intervals, CUPED, a verdict gated by the minimum effect set at launch.
      const test = owned.get(row.id);
      if (test && row.goal_event_key) {
        const stats = await readArmStats(db, ws, row.id, row.goal_event_key, row.goal_path);
        const judged = judgeTest(stats, { split: row.arms_split, minEffect: Number(test.min_effect) || 0.1 });
        out.push({
          id: row.id,
          name: row.name,
          status: row.status,
          goal: row.goal_event_key,
          underpowered: row.underpowered,
          stop_reason: test.stop_reason,
          arms: stats.map((a) => ({
            arm: a.arm,
            control: a.control,
            exposed: a.n,
            converted: a.y,
            rate: a.n === 0 ? null : Math.round((a.y / a.n) * 10000) / 100,
          })),
          ratio_suspect: judged.srm,
          // G6: a test the guardrails stopped says why, first.
          verdicts: test.stop_reason ? [] : judged.variants,
          verdict_line: stopReasonLine(test.stop_reason, row.arms_split) ?? judged.variants.map((v) => v.line).join(' '),
          decided: judged.variants.some((v) => v.verdict === 'ship' || v.verdict === 'roll_back'),
        });
        continue;
      }
      // G1: exposures are counted with or without a goal, so the split check
      // (sample-ratio mismatch) runs on EVERY readout.
      const arms = await readArmCounts(db, ws, row.id, row.goal_event_key, row.goal_path);
      // S35: judged against its own split; a pre-registered test is never read here.
      const reading = readExperiment(arms, { split: row.arms_split, fixedHorizon: row.plan_doc != null });
      out.push({
        id: row.id,
        name: row.name,
        status: row.status,
        goal: row.goal_event_key,
        underpowered: row.underpowered,
        arms: reading.arms,
        ratio_suspect: reading.ratioSuspect,
        verdict_line:
          row.goal_event_key || reading.ratioSuspect
            ? reading.verdictLine
            : 'This experiment has no goal set, so there is nothing to measure it against yet.',
        decided: row.goal_event_key ? reading.decided : false,
      });
    }
    return json(res, 200, { experiments: out }), true;
  }

  /**
   * GET  /connect/queue        — what Ask has queued and the owner has not run.
   * POST /connect/queue        — record what happened after they ran one.
   *
   * IT DOES NOT EXECUTE ANYTHING. The owner's browser calls the same
   * owner-gated route the product's own button calls, then tells this endpoint
   * how it went. Executing here would mean this service holding an authority
   * over the owner's repository that the whole design says it must not.
   */
  if (url.pathname === '/connect/queue') {
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    if ((req.method ?? 'GET') === 'GET') {
      const authz = await requireRole(req, ws, 'member');
      if (!authz.ok) return refuse(res, authz);
      return json(res, 200, { queued: await listQueued(asDbDriver(store), ws) }), true;
    }
    if (req.method !== 'POST') return false;
    const body = await readJson(req);
    const wsPost = workspaceFrom(url, body) ?? ws;
    // Settling a row is a claim about work done from the task queue, so it is
    // the Tasks right (TEAM-INVITES §3.2) — the Owner holds it implicitly.
    const authz = await requireRole(req, wsPost, 'tasks');
    if (!authz.ok) return refuse(res, authz);
    const id = typeof body?.id === 'string' ? body.id : '';
    const status = body?.status === 'done' || body?.status === 'failed' || body?.status === 'cancelled' ? body.status : null;
    if (!UUID_RE.test(id) || !status) return json(res, 400, { error: 'bad_settle' }), true;
    const outcome = typeof body?.outcome === 'string' ? body.outcome.slice(0, 400) : '';
    const settled = await settleQueued(asDbDriver(store), wsPost, id, status, outcome);
    if (!settled) return json(res, 404, { error: 'not_queued' }), true;
    return json(res, 200, { settled }), true;
  }

  if (url.pathname !== '/connect/swaps') return false;
  const method = req.method ?? 'GET';

  if (method === 'GET') {
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    const authz = await requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    json(res, 200, await readState(store, ws));
    return true;
  }

  if (method !== 'POST') return false;

  const body = await readJson(req);
  const ws = workspaceFrom(url, body);
  if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
  // ONE CHECK IN FRONT OF ALL FIVE, placed before the action is even read, so
  // an unknown action and a forbidden one are refused identically.
  const authz = await requireRole(req, ws, 'experiments');
  if (!authz.ok) return refuse(res, authz);
  const action = typeof body?.action === 'string' ? body.action : '';

  // G3: an arm of a test is switched, edited and removed with its test, never
  // one by one — enabling one arm alone would run half an experiment.
  const targetId = typeof body?.id === 'string' && UUID_RE.test(body.id) ? body.id : null;
  if (targetId && ['save', 'enable', 'disable', 'delete', 'preview'].includes(action)) {
    const row = (await listSwaps(store, ws)).find((r) => r.id === targetId);
    if (row?.experiment_id && !(action === 'preview' && row.experiment_status === 'draft')) {
      return json(res, 409, { error: 'part_of_test' }), true;
    }
  }

  try {
    switch (action) {
      case 'test_create': {
        const pageKind = readString(body?.page_kind ?? 'exact', 'page_kind', 20, true);
        if (pageKind !== 'exact' && pageKind !== 'any') {
          throw new SwapInputError('bad_page_kind', 'A test runs on one page, or on every page.');
        }
        const variants = Array.isArray(body?.variants) ? body.variants : [];
        const split = Array.isArray(body?.split) ? body.split : [];
        const made = await createTest(store, ws, {
          name: readString(body?.name, 'name', 120, true),
          pageKind: pageKind as SwapPageKind,
          pageValue: readString(body?.page_value, 'page', 300, pageKind !== 'any'),
          elementSelector: readString(body?.element_selector, 'element', 300, true),
          original: readString(body?.original, 'original', 2000, true),
          goalEventKey: readString(body?.goal_event_key, 'goal', 120, false) || null,
          minEffect: typeof body?.min_effect === 'number' ? body.min_effect : undefined,
          split: split.map((n: unknown) => (typeof n === 'number' ? n : NaN)),
          variants: variants.map((v: unknown) => readString(v, 'version', 2000, true)),
          createdBy: authz.account.userId,
        });
        if (!made.ok) {
          return json(res, 400, { error: 'refused', reason: made.refusal.because, field: made.refusal.field }), true;
        }
        return json(res, 200, { test_id: made.id, arms: made.arms.map((a) => ({ arm: a.arm, swap_id: a.swapId })), ...(await readState(store, ws)) }), true;
      }

      // G6: instant Pause. The test stops, every arm goes off, and the CDN copy
      // of the tag is dropped, so the next page view shows the original.
      case 'test_stop': {
        if (!targetId) return json(res, 400, { error: 'bad_test' }), true;
        const ok = await stopTest(store, ws, targetId, null);
        if (!ok) return json(res, 409, { error: 'not_running' }), true;
        return json(res, 200, await readState(store, ws)), true;
      }

      // G8: proposed wording for one element. Nothing is saved: the room shows
      // the proposals one at a time and the owner saves, previews and switches on.
      case 'propose': {
        // A paid model call, so the seat also needs the right that spends —
        // the Ask door's gate, refused in the same words before anything runs.
        const spendRefused = refusal(authz.membership, 'ai_spend');
        if (spendRefused) return json(res, 403, { error: spendRefused }), true;
        const selector = readString(body?.element_selector, 'element', 300, true);
        const original = readString(body?.original, 'original', 2000, true);
        const description = readString(body?.description, 'description', 500, true);
        const pagePath = readString(body?.page_value, 'page', 300, false) || '/';
        let siteWords: string[] = [];
        const [site] = await store.query<{ site_url: string | null }>('SELECT site_url FROM workspaces WHERE id = $1', [ws]);
        try {
          const u = new URL(site?.site_url ?? '');
          u.pathname = pagePath.startsWith('/') ? pagePath : `/${pagePath}`;
          const read = await (deps.readPage ?? defaultReadPage)(u.toString());
          if (read.ok) siteWords = pageElements(read.html).map((e) => e.text).filter((t) => t !== original);
        } catch {
          siteWords = [];
        }
        const out = await proposeSwapCopy(
          { env: (deps.env ?? {}) as never, store, fetchImpl: deps.fetchImpl ?? fetch },
          { ws, description, original, selector, siteWords },
        );
        if (!out.ok) return json(res, out.status, { error: 'not_suggested', reason: out.error }), true;
        return json(res, 200, { proposals: out.proposals, refused: out.refused }), true;
      }

      case 'test_launch': {
        if (!targetId) return json(res, 400, { error: 'bad_test' }), true;
        const ok = await launchTest(store, ws, targetId);
        if (!ok) return json(res, 409, { error: 'not_a_draft' }), true;
        return json(res, 200, await readState(store, ws)), true;
      }

      case 'save': {
        const id = typeof body?.id === 'string' && UUID_RE.test(body.id) ? body.id : null;
        const pageKind = readString(body?.page_kind ?? 'any', 'page_kind', 20, true);
        if (!PAGE_KINDS.has(pageKind)) {
          throw new SwapInputError('bad_page_kind', 'That is not a way we can match a page.');
        }
        const changeKind = readString(body?.change_kind, 'change_kind', 20, true);
        if (!CHANGE_KINDS.has(changeKind)) {
          throw new SwapInputError('bad_change_kind', 'That is not something we can change on a page.');
        }
        // An absent audience on a CREATE has nothing to leave alone, so it is
        // refused here with a sentence rather than defaulted to everybody.
        // `saveSwap` refuses it too — this one exists so the message names the
        // field the caller left out.
        const audience = readAudience(body?.audience);
        if (audience === null && !id) {
          throw new SwapInputError(
            'missing_audience',
            'Say who this swap is for. Send an empty list if you really do mean everybody — we will not ' +
              'assume it for you.',
          );
        }
        const result = await saveSwap(store, ws, {
          id,
          name: readString(body?.name, 'name', 120, true),
          pageKind: pageKind as SwapPageKind,
          pageValue: readString(body?.page_value, 'page', 300, pageKind !== 'any'),
          elementSelector: readString(body?.element_selector, 'element', 300, true),
          changeKind: changeKind as SwapChangeKind,
          changeValue: readString(body?.change_value, 'replacement', 2000, true),
          audience,
          createdBy: authz.account.userId,
          // "Save, keep it off" (05-grow/swaps). Honoured on a create only —
          // `saveSwap` ignores it on an update; switching has its own call.
          enabled: typeof body?.enabled === 'boolean' ? body.enabled : undefined,
        });
        if (!result.ok) {
          // The refusal's own sentence, unchanged. Re-wording it here would put
          // the rule in two places and the second one would drift.
          return (
            json(res, 400, { error: 'refused', reason: result.refusal.because, field: result.refusal.field }),
            true
          );
        }
        return json(res, 200, { swap_id: result.id, ...(await readState(store, ws)) }), true;
      }

      case 'enable':
      case 'disable': {
        const id = typeof body?.id === 'string' && UUID_RE.test(body.id) ? body.id : null;
        if (!id) return json(res, 400, { error: 'bad_swap' }), true;
        const ok = await setSwapEnabled(store, ws, id, action === 'enable');
        if (!ok) return json(res, 404, { error: 'not_found' }), true;
        return json(res, 200, await readState(store, ws)), true;
      }

      case 'delete': {
        const id = typeof body?.id === 'string' && UUID_RE.test(body.id) ? body.id : null;
        if (!id) return json(res, 400, { error: 'bad_swap' }), true;
        const ok = await deleteSwap(store, ws, id);
        if (!ok) return json(res, 404, { error: 'not_found' }), true;
        return json(res, 200, await readState(store, ws)), true;
      }

      // SEE IT BEFORE ANYBODY ELSE DOES (§6.6): a switched-off swap, on its own
      // page, for its owner alone (./swap-preview-route.ts).
      case 'preview': {
        const id = typeof body?.id === 'string' && UUID_RE.test(body.id) ? body.id : null;
        if (!id) return json(res, 400, { error: 'bad_swap' }), true;
        const answer = await mintPreview(store, ws, id, previewSecret(deps.env ?? {}) ?? '');
        return json(res, answer.status, answer.body), true;
      }

      // THE OFF SWITCH. One press, everything, and reversible — each row keeps
      // its own `enabled`, so turning it back on restores exactly what was on.
      case 'pause':
      case 'resume': {
        await setSwapsPaused(store, ws, action === 'pause');
        return json(res, 200, await readState(store, ws)), true;
      }

      default:
        return json(res, 404, { error: 'unknown_action' }), true;
    }
  } catch (error) {
    if (error instanceof SwapInputError) {
      return json(res, 400, { error: error.code, reason: error.message }), true;
    }
    throw error;
  }
}
