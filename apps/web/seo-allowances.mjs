/**
 * PRICING V2 — THE ALLOWANCE GATE, IN PLAIN JAVASCRIPT (pricing-v2-V2-allowances.md).
 *
 * The room's actions are plain ESM that Node runs directly and cannot import a `.ts` file (the same
 * boundary seo-caps.mjs documents), so the gate reads `cvl_account_allowances` (0348) itself. The
 * numbers live in pricing-v2.ts and the 0348 seed; the two owner phrases below are owner-words.ts
 * PRICING's, pinned by apps/web/tests/seo-allowances.test.ts.
 *
 * Off unless CVL_PRICING_V2=1, and a null limit (an account not on a v2 tier) refuses nothing.
 * The room, the MCP tools and the REST doors share these actions, so one gate covers all three.
 */

import { REOFFER_STATE_SQL, recordReofferOffered, reofferAvailable, reofferSentence } from './reoffer-sql.mjs';

const REFILLS = 'Refills on the 1st';
const MOVE_UP = 'Move up a step';

const NOUN = {
  page_plans: ['SEO content brief', 'SEO content briefs'], // D27 (was "page plans"); packages/db/src/allowances.ts says the same
  fix_drafts: ['fix draft', 'fix drafts'],
  keywords: ['keyword', 'keywords'],
  competitors: ['competitor', 'competitors'],
};
/** Levels (how many are on now) rather than monthly counts. */
const LEVEL = new Set(['keywords', 'competitors']);

/** pricing-v2.ts KEYWORD_SERP_DEPTH (V0 cost check); pinned by apps/web/tests/seo-allowances.test.ts. */
export const KEYWORD_SERP_DEPTH = 10;

export const pricingV2On = (env = process.env) => env?.CVL_PRICING_V2 === '1';

/** Silent fair-use caps: no count is ever shown (owner 2026-10-17); packages/db/src/allowances.ts says the same. */
const HIDDEN = new Set(['fix_drafts']);
/**
 * CVL-388: the cadence the rank job buys a site's markets on under pricing v2 — the same read as
 * packages/db/src/seo-rank-schedule.ts rankMarketsDueOn (cvl_account_allowances' keywords cadence, plan overrides
 * included). Null when the switch is off or there is no keywords allowance: the stored schedule then stands.
 * `one(sql, params)` answers the first row.
 */
export async function planRankCadence(one, ws, env = process.env) {
  if (!pricingV2On(env)) return null;
  const r = await one(
    `SELECT a.cadence FROM workspaces w, public.cvl_account_allowances(w.billing_account_id) a WHERE w.id = $1 AND a.kind = 'keywords'`,
    [ws],
  );
  return r?.cadence ?? null;
}

export const FAIR_USE_LINE = 'Fix drafts are paused for the rest of this month (fair use). They start again on the 1st.';

/** The sentence an owner (or an agent) reads when an allowance is used up. */
export function allowanceLine(kind, limit) {
  if (HIDDEN.has(kind)) return FAIR_USE_LINE;
  const [one, many] = NOUN[kind] ?? ['item', 'items'];
  const noun = limit === 1 ? one : many;
  if (LEVEL.has(kind)) return `Your plan covers ${limit.toLocaleString('en-US')} ${noun}. ${MOVE_UP} for more.`;
  return `All ${limit.toLocaleString('en-US')} ${noun} for this month are used. ${REFILLS}, or ${MOVE_UP.toLowerCase()}.`;
}

/**
 * Null when `adding` more of `kind` fits (or nothing is gated); otherwise the refusal every door
 * returns: 429 `allowance_used` with the sentence as `reason` (the MCP tools surface `reason`).
 */
const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);

/**
 * `fn(q)` in ONE transaction: through the door's own `transaction` (one client; the MCP door's poolOf, CVL-537), else on
 * its own client of a pg Pool, else (a single connection: the tests' pglite only) as it is.
 */
export async function inTransaction(pool, q, fn) {
  if (typeof pool?.transaction === 'function') return pool.transaction((tx) => fn(async (sql, params) => rowsOf(await tx.query(sql, params))));
  if (typeof pool?.connect !== 'function') {
    await q('begin');
    try { const out = await fn(q); await q('commit'); return out; } catch (e) { await q('rollback').catch(() => {}); throw e; }
  }
  const c = await pool.connect();
  try {
    await c.query('begin');
    const out = await fn(async (sql, params) => rowsOf(await c.query(sql, params)));
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/**
 * CVL-537: the account's allowance of `kind`, held until the transaction `tq` runs in ends. A gate and the write that
 * takes the place (a brief saved 'queued' is counted as being made) run under it, so two presses at the last place
 * start one and the other is refused with the sentence; the chain's automatic briefs take it too. Transaction-scoped
 * (pg_advisory_xact_lock), never a session lock on the pooler (CVA-60). A site with no account locks on itself.
 */
export const lockAllowance = (tq, ws, kind) => tq(
  `select pg_advisory_xact_lock(hashtext('cvl-allowance:' || $2::text || ':' || coalesce((select billing_account_id::text from workspaces where id = $1), $1::text)))`,
  [ws, kind]);

/** The allowance row, plus (page_plans) the briefs still building across the account. CVL-446 #7: a dry run reads it too. */
export const readAllowance = (one, ws, kind) => one(
  `select a.lim, a.used,
          case when a.kind = 'page_plans' then (select count(*) from seo_briefs b join workspaces w2 on w2.id = b.workspace_id
             where w2.billing_account_id = w.billing_account_id and b.status in ('queued', 'crawling') and not b.free_build) else 0 end as building
     from workspaces w, public.cvl_account_allowances(w.billing_account_id) a
    where w.id = $1 and a.kind = $2`, [ws, kind]);

/**
 * CVL-388 S36b: a Free account that may take 14 more days of Pro (reoffer-sql.mjs) gets the offer in the refusal,
 * leading with the true limit fact. Any read failure leaves the refusal as it was.
 */
export async function withReoffer(one, ws, refusal, limitFact, env = process.env, { shown = true } = {}) {
  if (env?.CVL_REVERSE_TRIAL !== '1') return refusal;
  try {
    const a = await one('SELECT billing_account_id::text AS acct FROM workspaces WHERE id = $1', [ws]);
    if (!a?.acct || !reofferAvailable(await one(REOFFER_STATE_SQL, [a.acct]), new Date(), env)) return refusal;
    if (shown) await recordReofferOffered(one, a.acct); // S40: the offer, shown (admin's acceptance denominator)
    return { ...refusal, reoffer: { available: true, sentence: reofferSentence(limitFact), start: { method: 'POST', path: '/connect/billing/trial-reoffer' } } };
  } catch {
    return refusal;
  }
}

/** `shown: false` for a caller that drops the refusal unseen (a background job): its offer is not counted as shown. */
export async function allowanceRefusal(one, ws, kind, adding = 1, env = process.env, { shown = true } = {}) {
  if (!pricingV2On(env) || adding <= 0) return null;
  // CVL-388 S2 (0377): a brief is "used" only once Ready, but one still building holds its place at
  // the gate, or an account could start more at once than its month allows.
  const r = await readAllowance(one, ws, kind);
  if (!r || r.lim == null) return null;
  const limit = Number(r.lim);
  const used = Number(r.used);
  const building = Number(r.building ?? 0);
  if (used + building + adding <= limit) return null;
  const line = allowanceLine(kind, limit);
  if (HIDDEN.has(kind)) return { _status: 429, error: 'allowance_used', reason: line };
  const refusal = { _status: 429, error: 'allowance_used', reason: line, allowance: { kind, limit, used, left: Math.max(0, limit - used - building), ...(building ? { building } : {}) } };
  const noun = (NOUN[kind] ?? ['item', 'items'])[limit === 1 ? 0 : 1];
  const fact = LEVEL.has(kind) ? `You've used your ${limit.toLocaleString('en-US')} Free ${noun}` : `You've used this month's ${limit.toLocaleString('en-US')} ${noun}`;
  return withReoffer(one, ws, refusal, fact, env, { shown });
}

/** CVL-446 #7: owner-words.ts DAILY_LIMIT.capReason, the room's one at-limit refusal (pinned by daily-limit-words.test.ts). */
export const CAP_REASON = 'New search data comes back tomorrow, or move up a plan step for a higher daily limit.';

/** The 1st of `now`'s UTC month, YYYY-MM-DD: the month seo_keyword_month_adds files a started search under (0452). */
export function monthOf(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

/**
 * CVL-446 #17b: of `keywords`, those NOT already started this UTC month in market `m` (0452), lower-cased, as the swap
 * cap counts them: a search tracked, untracked and tracked again in the month is started once. One clock with
 * swapRefusal and syncKeywordMeta: the month is `now`'s, never the database's. Before 0452 (42P01) none is started.
 * `q(sql, params)` answers rows.
 */
export async function notStartedThisMonth(q, ws, m, keywords, now = new Date()) {
  const lower = [...new Set(keywords.map((k) => String(k).toLowerCase()))];
  if (!lower.length) return [];
  const rows = await q(
    `select keyword from seo_keyword_month_adds where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4
        and month = $5::date and keyword = any($6::text[])`,
    [ws, m.location_code, m.language_code, m.device, monthOf(now), lower]).catch((e) => { if (e?.code === '42P01') return []; throw e; });
  const started = new Set(rows.map((r) => r.keyword));
  return lower.filter((k) => !started.has(k));
}

/** The 1st of next UTC month, YYYY-MM-DD: when the swap cap resets. */
export function swapResetsOn(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

/** The sentence when the month's new keywords are used up (Orchestrator 2026-10-20: the UI shows the same words). */
export function swapLine(limit, now = new Date()) {
  const day = new Date(`${swapResetsOn(now)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
  return `You can start tracking up to ${limit.toLocaleString('en-US')} new searches a month on your plan, and one you untrack still counts. This resets on ${day}.`;
}

/**
 * CVL-388 S1 — THE SWAP CAP. Searches STARTED in rank tracking this UTC month, across the whole account, may not pass
 * the plan's keyword allowance ("1 allowance a month"). CVL-446 #17b (owner 2026-10-22): counted from 0452's
 * seo_keyword_month_adds, which untracking never deletes, so track → untrack → track cannot reset it (0274's rows
 * are deleted on untrack, and counting them let churn check any number of searches). The same search re-added in the
 * month is the same row; the first month's setup counts too. `adding` is the searches not yet started this month.
 * Null when it fits, the switch is off, the account is not on a v2 tier, or 0452's table is missing; otherwise 429
 * `swap_cap` with the sentence and the reset day.
 * ponytail: count-then-write, so two adds racing in the same instant can both fit; a per-account advisory lock
 * around count + write closes it if churn through parallel calls ever shows up.
 */
export async function swapRefusal(one, ws, adding, env = process.env, now = new Date()) {
  if (!pricingV2On(env) || adding <= 0) return null;
  let r;
  try {
    r = await one(
      `select a.lim,
              (select count(*) from seo_keyword_month_adds m join workspaces w2 on w2.id = m.workspace_id
                where w2.billing_account_id = w.billing_account_id
                  and m.month = $2::date) as added
         from workspaces w, public.cvl_account_allowances(w.billing_account_id) a
        where w.id = $1 and a.kind = 'keywords'`,
      [ws, monthOf(now)],
    );
  } catch (error) {
    if (error?.code === '42P01') return null; // 0452 not applied: nothing to count yet (syncKeywordMeta says the same)
    throw error;
  }
  if (!r || r.lim == null) return null;
  const limit = Number(r.lim);
  const added = Number(r.added);
  if (added + adding <= limit) return null;
  return {
    _status: 429,
    error: 'swap_cap',
    reason: swapLine(limit, now),
    swap: { limit, added, left: Math.max(0, limit - added), resets_on: swapResetsOn(now) },
  };
}

/** A plan already holding its place this month (building, or Ready since the 1st UTC): rebuilding it uses nothing more. */
export function countedThisMonth(brief, now = new Date()) {
  if (!brief) return false;
  if (brief.status === 'queued' || brief.status === 'crawling') return !brief.free_build; // CVL-626: a free rebuild holds no place
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  // 0377: a brief whose suggestions failed was not delivered and is not counted. CVL-626 (0516): nor the owner-paid rebuild.
  return brief.status === 'ready' && brief.suggestions_status !== 'failed' && !brief.free_build && brief.generated_at != null && new Date(brief.generated_at).getTime() >= start;
}

/** How many of `kind` are left (null = not gated), for the chain's automatic SEO content briefs. */
export async function allowanceLeft(one, ws, kind, env = process.env) {
  if (!pricingV2On(env)) return null;
  const r = await readAllowance(one, ws, kind);
  return !r || r.lim == null ? null : Math.max(0, Number(r.lim) - Number(r.used) - Number(r.building ?? 0));
}

/**
 * CVL-482 1.4 (owner Q3, Q11): the competitors allowance is ONE POT PER ACCOUNT. A site's pins come first; its
 * automatic picks take what is left of the account's allowance after its pins and every competitor in use elsewhere
 * on the account (other sites, and this site's other markets). Each other site of the account that has no competitor
 * in use yet keeps one place back, so every site gets at least one automatic pick while the pot has room. An account
 * at or over its limit takes no new automatic picks (pins stay). `fallback` (AUTO_INCLUDE) when nothing is gated.
 * `pins` are this site's pinned domains. Returns { slots, limit, used } (limit/used null when not gated).
 */
export async function competitorAutoSlots(one, ws, loc, pins, fallback, env = process.env) {
  if (!pricingV2On(env)) return { slots: fallback, limit: null, used: null };
  const r = await one(
    `select a.lim,
            (select count(distinct (c.workspace_id, c.domain)) from seo_competitor_scores c join workspaces w2 on w2.id = c.workspace_id
              where w2.billing_account_id = w.billing_account_id and c.used
                and not (c.workspace_id = $1 and (c.location_code = $2 or c.domain = any($3::text[])))) as elsewhere,
            (select count(*) from workspaces w3
              where w3.billing_account_id = w.billing_account_id and w3.id <> $1
                and exists (select 1 from seo_rank_targets t where t.workspace_id = w3.id)
                and not exists (select 1 from seo_competitor_scores c where c.workspace_id = w3.id and c.used)) as waiting
       from workspaces w, public.cvl_account_allowances(w.billing_account_id) a
      where w.id = $1 and a.kind = 'competitors'`,
    [ws, loc, pins]);
  if (!r || r.lim == null) return { slots: fallback, limit: null, used: null };
  const limit = Number(r.lim);
  const used = Number(r.elsewhere) + pins.length;
  const room = limit - used;
  return { slots: room <= 0 ? 0 : Math.max(1, room - Number(r.waiting)), limit, used };
}

/** CVL-482 1.4: the account's pinned competitors, for the pin gate (pins come first, so automatic picks make way). */
export async function accountPins(one, ws) {
  const r = await one(
    `select count(distinct (c.workspace_id, c.domain))::int as n from seo_competitors c join workspaces w2 on w2.id = c.workspace_id
      where w2.billing_account_id = (select billing_account_id from workspaces where id = $1) and c.state = 'pinned'`, [ws]);
  return Number(r?.n ?? 0);
}
