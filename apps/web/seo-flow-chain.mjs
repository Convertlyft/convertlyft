// SEO room rebuild (PRD 2026-10-07) — THE AUTOMATIC CHAIN.
// Crawl → enrich keywords → score competitors → opportunities → briefs (top 5).
//
// Trigger: a crawl-completion write enqueues one run per (site, crawl_id)
// (unique key on seo_flow_runs); at most one active run per site (partial
// unique index) — a newer crawl supersedes a queued run. The cron
// (/api/seo-flow) ticks queued runs: owner-requested first, then automatic
// runs oldest-first. Every step is idempotent (upserts on (site, keyword,
// market)); a failed or capped step records its status, keeps every earlier
// row and every later step's last good rows, and the next tick resumes there.
//
// Paid steps go through the same per-site daily ceiling every paid action
// passes (budgetGate on operator_runs) and are metered from each reply's own
// cost. A cap hit is "waiting for cap" — never a price on any screen.
import { budgetGate, DEFAULT_DAILY_OPERATOR_COST_CAP_USD, holdPlatformSpend, releasePlatformSpend } from './seo-guards.mjs';
import { DataForSeoError } from './seo-client.mjs';
import { crawlRows } from './seo-audit-rows.mjs';
import { keywordsForSite, scoreCompetitors, opportunities, mapKeywords, MAP_STRICT_FLAG } from './seo-flow-engine.mjs';
import { AUTO_INCLUDE, refillAuto } from './seo-flow-competitors.mjs'; import { competitorAutoSlots } from './seo-allowances.mjs'; import { RIVAL_SIGHTINGS_SQL } from './seo-room-compare.mjs';
import { hostOf } from './seo-flow-text.mjs'; import { serpIntents } from './seo-serp-intent.mjs';
import * as defaultProvider from './seo-flow-provider.mjs';
import { createBriefMaker } from './seo-flow-briefs.mjs';
import { FLOW_STEPS } from './seo-room-reads.mjs';
import { meterRunCost } from './seo-meter.mjs';
import { saveOpportunities } from './seo-page-done.mjs';
import { judgeOpportunities, judgeRivals } from './seo-flow-relevant.mjs';
import { FULL_CRAWL_SQL } from './seo-full-crawl.mjs'; import { copyBoughtMetrics, missDepths } from './seo-rank-carry.mjs'; import { RESEARCH_FRESH_DAYS, RESEARCH_FRESH_DAYS as REFRESH_DAYS } from './seo-research-store.mjs'; export { REFRESH_DAYS }; // CVL-388 S3; CVL-399 #10d; CVL-446 #8: one research clock

export const FLOW_RUN_TYPE = 'seo_flow_auto';
export const FALLBACK_TRACKED = 10;
import { AUTO_BRIEFS } from './seo-chain-limits.mjs'; export { AUTO_BRIEFS };
export const EXPANSION_SEEDS = 3;
/** CVL-482 1.13 (owner Q16): an automatic chain runs at most once in this many hours per site; a person's crawl or press runs it at once. */
export const AUTO_EVERY_HOURS = 24;
/** D6: how long a tick holds the run it claimed — far past the 45 s budget and any function's life. */
export const LEASE_SECONDS = 600;

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const iso = (d) => d.toISOString();

/**
 * One row per key, keeping the best position. A provider answer can name the same
 * keyword for several URLs, and an upsert batch that touches one key twice fails
 * the whole step ("ON CONFLICT DO UPDATE ... cannot affect row a second time").
 */
export function uniqueBy(rows, key) {
  const out = new Map();
  for (const r of rows) {
    const k = key(r);
    const prev = out.get(k);
    if (!prev || (r.position != null && (prev.position == null || r.position < prev.position))) out.set(k, r);
  }
  return [...out.values()];
}

export class CapReached extends Error {
  /**
   * `ownerReason`: the sentence an owner is shown (spendBlock's own words); `reason` stays the log line.
   * @param {string} reason
   * @param {string | null} [ownerReason]
   */
  constructor(reason, ownerReason = null) { super(reason); this.cap = true; this.ownerReason = ownerReason; }
}

/** CVL-534: who a run started by a site's first Search Console searches is requested by (seo_flow_runs.requested_by). */
export const GSC_RERUN_BY = 'gsc_connect';

export function createFlowChain(deps) {
  const { pool, env, dfsCtx, configured } = deps; const strictOn = async () => Boolean(await Promise.resolve(deps.isFlagOn?.(pool, MAP_STRICT_FLAG)).catch(() => false)); // CVL-463
  const provider = deps.provider ?? defaultProvider;
  const now = deps.now ?? (() => new Date());
  const q = async (sql, params) => rowsOf(await pool.query(sql, params));

  // ── money: the per-site ceiling, and the meter ──
  /** `action` (0330): { actionId, actionKind, endpoint } the call is recorded with, so credits round once per action. */
  async function spend(ws, usdMax, run, action = {}, holdUsd = usdMax) { // holdUsd: the platform hold, never below the reserve
    if (!configured) throw new CapReached('the search-data provider is not configured');
    // 0276: the site's day off the vendor ledger (greatest of operator_runs and vendor_calls).
    const [s] = await q(
      `select cvl_site_day_spend($1)::text as spent,
              (select operator_daily_cost_cap_usd::text from workspaces where id = $1) as cap`, [ws]);
    const capUsd = s?.cap != null ? Number(s.cap) : DEFAULT_DAILY_OPERATOR_COST_CAP_USD;
    const verdict = budgetGate({ spendUsd: Number(s?.spent ?? 0), capUsd, usdMax });
    if (verdict.action === 'abort') throw new CapReached('new search data comes back tomorrow');
    const held = await holdPlatformSpend(pool, ws, Math.max(usdMax, holdUsd)); // CVL-391 (0539): suspension, then the worst case held
    if (!held.hold) throw new CapReached('paid pulls are paused for today', held.reason);
    try {
      const out = await run();
      await meter(ws, out?.costUsd, out?.ledgerRecorded === true, action);
      return out;
    } catch (error) {
      const charged = error instanceof DataForSeoError ? error.envelope?.costUsd : null;
      if (charged > 0) await meter(ws, charged, false, { ...action, status: 'refused', meta: { statusCode: error.statusCode } });
      // The provider's own account-wide daily limit is the shared backstop.
      if (error instanceof DataForSeoError && /limit|balance|insufficient/i.test(error.message)) throw new CapReached('new search data comes back tomorrow');
      throw error;
    } finally { await releasePlatformSpend(pool, held.hold); } // the cost is on vendor_calls now, or never will be
  }
  /**
   * 0265: the step's vendor call is recorded on vendor_calls (the credit
   * charge) and the legacy figure lands on operator_runs, through the one
   * write the SEO pulls use. A step that already recorded its own row at the
   * fetch — the briefs' model call, which knows the served model and the
   * generation id — lands the legacy figure only, so one call is one row.
   */
  async function meter(ws, costUsd, ledgerRecorded = false, facts = {}) {
    if (!(costUsd > 0)) return;
    if (!ledgerRecorded) {
      await meterRunCost(pool, ws, FLOW_RUN_TYPE, costUsd, facts);
      return;
    }
    await pool.query(
      `insert into operator_runs (workspace_id, run_type, run_date, status, attempt, cost_usd)
       values ($1, $2, current_date, 'published', 1, $3)
       on conflict (workspace_id, run_type, run_date)
       do update set cost_usd = operator_runs.cost_usd + excluded.cost_usd, updated_at = now()`,
      [ws, FLOW_RUN_TYPE, costUsd]);
  }
  const briefs = createBriefMaker({ ...deps, q, spend, now });

  // ── runs ──
  /** One run per (site, crawl). A newer crawl supersedes a queued one; a running one finishes. */
  async function enqueue(ws, { crawlId, requestedBy = 'auto', fromStep = null } = {}) {
    if (!crawlId) {
      const [latest] = await q(`select id from seo_audit_runs where workspace_id = $1 and ${FULL_CRAWL_SQL} and coalesce(jsonb_array_length(summary -> 'run' -> 'config' -> 'listUrls'), 0) = 0 order by started_at desc limit 1`, [ws]);
      crawlId = latest?.id;
      if (!crawlId) return { error: 'no_crawl' };
    }
    // A list crawl reads only its listed pages; running the chain on it would prune every other page's keywords.
    // Deploy gate: seo_audit_runs.requested_by is migration 0466; it must be applied before this code is live.
    const [crawl] = await q(`select summary, requested_by from seo_audit_runs where id::text = $1`, [String(crawlId)]);
    if (crawl?.summary?.run?.config?.listUrls?.length) return { skipped: 'list_crawl' };
    // CVL-482 1.13: a crawl a person started (0466) runs the chain as their own; an automatic one waits for the next
    // crawl when the site's chain already ran (or is running) inside AUTO_EVERY_HOURS.
    if (crawl?.requested_by === 'user') requestedBy = 'user';
    // CVL-534: a run for Search Console's first searches (startGscReruns) skips the daily hold; it queues behind a person's.
    if (requestedBy !== 'user' && requestedBy !== GSC_RERUN_BY) {
      const [ran] = await q(`select id from seo_flow_runs where workspace_id = $1 and status in ('running', 'done', 'waiting-for-cap')
                               and created_at > now() - interval '${AUTO_EVERY_HOURS} hours' limit 1`, [ws]);
      if (ran) return { skipped: 'ran_today', runId: ran.id };
    }
    // CVL-388 S3 (0383): behind a running run a new crawl waits ('waiting', outside the one-active index; tick queues it), never refused.
    const active = await q(`select id, crawl_id, status from seo_flow_runs where workspace_id = $1 and status in ('queued', 'running', 'waiting')`, [ws]);
    const running = active.find((r) => r.status === 'running' && r.crawl_id !== String(crawlId));
    for (const old of active.filter((r) => r.status !== 'running' && r.crawl_id !== String(crawlId))) await q(`update seo_flow_runs set status = 'superseded', updated_at = now() where id = $1`, [old.id]);
    const [row] = await q(
      `insert into seo_flow_runs (workspace_id, crawl_id, requested_by, from_step, status) values ($1, $2, $3, $4, $5)
       on conflict (workspace_id, crawl_id) do update
         set status = case when seo_flow_runs.status in ('done', 'failed', 'waiting-for-cap', 'superseded') then excluded.status else seo_flow_runs.status end,
             from_step = coalesce(excluded.from_step, seo_flow_runs.from_step),
             requested_by = case when excluded.requested_by = 'user' then 'user'
               when excluded.requested_by = '${GSC_RERUN_BY}' and seo_flow_runs.status in ('done', 'failed', 'waiting-for-cap', 'superseded')
               then excluded.requested_by else seo_flow_runs.requested_by end,
             updated_at = now()
       returning id, status`, [ws, String(crawlId), requestedBy, fromStep, running ? 'waiting' : 'queued']);
    return { runId: row.id, status: row.status, ...(running ? { behind: running.id } : {}) };
  }

  async function setStep(runId, step, patch) {
    await q(
      `update seo_flow_runs set steps = jsonb_set(steps, $2::text[], coalesce(steps -> $3, '{}'::jsonb) || $4::jsonb), updated_at = now() where id = $1`,
      [runId, `{${step}}`, step, JSON.stringify(patch)]);
  }
  // Leaving 'running' releases the claim (D6).
  const setRun = (runId, status) =>
    q(`update seo_flow_runs set status = $2, lease_until = null, updated_at = now() where id = $1`, [runId, status]);

  /**
   * D6 (0293): take ONE run for this tick, atomically. `FOR UPDATE SKIP LOCKED`
   * keeps two ticks off the same row at the same instant; the lease keeps them
   * off it for the whole advance, so no step (and no paid call) runs twice.
   * `skip` is what this tick already took, so a run it released (waiting on
   * its crawl) is not taken again in the same pass.
   */
  async function claim(ws, skip) {
    const [run] = await q(
      `update seo_flow_runs set status = 'running', lease_until = now() + interval '${LEASE_SECONDS} seconds', updated_at = now()
        where id = (select id from seo_flow_runs
                     where status in ('queued', 'running') and (lease_until is null or lease_until < now())
                       and not (id = any($1::uuid[])) ${ws ? 'and workspace_id = $2' : ''}
                     order by (requested_by = 'user') desc, created_at
                     limit 1
                     for update skip locked)
        returning id, workspace_id, crawl_id, steps, from_step`, ws ? [skip, ws] : [skip]);
    return run ?? null;
  }

  /** Advance queued runs until `budgetMs` is spent. Owner-requested first, then oldest automatic. */
  async function tick({ budgetMs = 45_000, ws = null } = {}) {
    const started = Date.now();
    const done = [];
    // A run capped yesterday resumes today.
    await q(`update seo_flow_runs set status = 'queued', updated_at = now()
              where status = 'waiting-for-cap' and updated_at::date < current_date`, []);
    await q(`update seo_flow_runs w set status = 'queued', updated_at = now() where w.status = 'waiting'
              and not exists (select 1 from seo_flow_runs a where a.workspace_id = w.workspace_id and a.status in ('queued', 'running'))`, []); // CVL-388 S3 (0383): a waiting crawl goes next
    const taken = [];
    while (taken.length < 10 && Date.now() - started <= budgetMs) {
      const run = await claim(ws, taken);
      if (!run) break;
      taken.push(run.id);
      done.push({ runId: run.id, status: await advance(run, started, budgetMs) });
    }
    return { advanced: done };
  }

  async function advance(run, started, budgetMs) {
    const ws = run.workspace_id;
    const from = FLOW_STEPS.indexOf(run.from_step ?? '');
    for (const [i, step] of FLOW_STEPS.entries()) {
      // A retry re-runs from its step; otherwise a done step is not done twice.
      if (run.steps?.[step]?.status === 'done' && !(from >= 0 && i >= from)) continue;
      if (Date.now() - started > budgetMs) { await setRun(run.id, 'queued'); return 'queued'; }
      await setStep(run.id, step, { status: 'running', startedAt: iso(now()), reason: null });
      try {
        const result = await STEPS[step](ws, run);
        if (result === 'pending') { await setStep(run.id, step, { status: 'running' }); await setRun(run.id, 'queued'); return 'queued'; }
        await setStep(run.id, step, { status: 'done', finishedAt: iso(now()), counts: result ?? null });
      } catch (error) {
        if (error?.waiting) { await setStep(run.id, step, { status: 'waiting', reason: error.message }); await setRun(run.id, 'done'); return 'waiting'; }
        if (error?.cap) { await setStep(run.id, step, { status: 'waiting-for-cap', reason: error.message }); await setRun(run.id, 'waiting-for-cap'); return 'waiting-for-cap'; }
        await setStep(run.id, step, { status: 'failed', reason: plainReason(step, error) });
        await setRun(run.id, 'failed');
        return 'failed';
      }
    }
    await q(`update seo_flow_runs set status = 'done', from_step = null, lease_until = null, updated_at = now() where id = $1`, [run.id]);
    return 'done';
  }

  // ── inputs ──
  async function markets(ws) {
    return q(`select location_code, language_code, device, target_domain, keywords from seo_rank_targets where workspace_id = $1
               order by is_primary desc, location_code`, [ws]);
  }
  async function context(ws) {
    const [c] = await q(`select brand_terms from seo_site_context where workspace_id = $1`, [ws]);
    const [w] = await q(`select site_url from workspaces where id = $1`, [ws]);
    const own = hostOf(w?.site_url ?? '');
    const stem = own.split('.')[0];
    return { own, brandTerms: [...(c?.brand_terms ?? []), ...(stem && stem.length > 3 ? [stem] : [])] };
  }
  async function crawledPages(ws, run) {
    const [audit] = await q(`select id, task_id, provider, pages, summary from seo_audit_runs where id::text = $1`, [run.crawl_id]);
    if (!audit) return [];
    const { rows } = await crawlRows(env, ws, audit);
    return rows
      .filter((r) => (r.statusCode ?? 200) === 200 && r.indexable !== false && r.url)
      .map((r) => ({ url: r.url, title: r.title ?? '', h1: r.h1 ?? '', headings: Array.isArray(r.h2) ? r.h2 : r.h2 ? [r.h2] : [] }));
  }

  // ── steps ──
  const STEPS = {
    async crawl(ws, run) {
      const [a] = await q(`select status, summary from seo_audit_runs where id::text = $1 and workspace_id = $2`, [run.crawl_id, ws]);
      if (!a) throw new Error('the crawl this run was started for is gone');
      if (a.status === 'posted') return 'pending';
      if (a.status === 'failed') throw new Error(a.summary?.reason ?? a.summary?.run?.error ?? 'the crawler stopped');
      return { pages: Number(a.summary?.documents ?? 0) };
    },

    async enrich(ws, run) {
      const mk = await markets(ws);
      if (mk.length === 0) throw /* S4 (owner Q4/Q5): a question for the owner, never a failure */ Object.assign(new Error('Waiting for you: confirm which country your customers are in (in SEO, or cvl_seo_add_market).'), { waiting: true });
      const { own, brandTerms } = await context(ws);
      const pages = await crawledPages(ws, run);
      const gsc = await q(`select query, page, clicks, impressions, position, window_to as date from seo_gsc_queries where workspace_id = $1`, [ws]);
      let total = 0, moved = 0, unmapped = 0; const strict = await strictOn();
      for (const m of mk) {
        const loc = Number(m.location_code);
        const stored = await q(`select keyword, page_override, money_override from seo_keyword_page_map where workspace_id = $1 and location_code = $2`, [ws, loc]);
        const overrides = stored.filter((r) => r.page_override || r.money_override != null).map((r) => ({ keyword: r.keyword, pageUrl: r.page_override, money: r.money_override ?? undefined }));
        const added = (await q(`select keyword from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and 'added' = any(sources) and not (keyword = any($3::text[]))`, [ws, loc, (m.keywords ?? []).map((k) => String(k).toLowerCase())])).map((r) => ({ keyword: r.keyword })); // CVL-399 #10a: a tracked search's 'added' is its tracking (tracked below), not a hand add
        const saved = (await q(`select keyword from seo_saved_keywords where workspace_id = $1 and location_code = $2`, [ws, loc]).catch(() => [])).map((r) => ({ keyword: r.keyword }));
        // The domain's own ranked keywords, once per 30 days (paid).
        let ownRanked = await q(`select keyword, url, position from seo_flow_keyword_pool where workspace_id = $1 and location_code = $2 and source = 'competitor' and domain = $3 and fetched_at > now() - interval '${REFRESH_DAYS} days'`, [ws, loc, own]);
        const ownChecked = ownRanked.length > 0;
        ownRanked = ownRanked.filter((r) => r.keyword);
        if (!ownChecked && own) {
          const got = await spend(ws, provider.RESERVE_USD.ranked, () => provider.rankedKeywords(dfsCtx, { domain: own, locationCode: loc, languageCode: m.language_code, limit: 200 }));
          await savePool(ws, loc, 'competitor', got.rows.map((r) => ({ ...r, domain: own })), { domain: own });
          await saveEnrichment(ws, loc, got.rows);
          ownRanked = got.rows;
        }
        const positions = await latestPositions(ws, loc), serpIntent = await serpIntents(q, ws, loc, brandTerms); // CVL-463: intent off the stored page
        for (const r of ownRanked) if (positions[r.keyword] == null && r.position != null) positions[r.keyword] = r.position;
        const base = {
          pages, gsc, brandTerms, tracked: m.keywords ?? [], overrides, positions, serpIntent,
          added: [...added, ...saved, ...ownRanked.map((r) => ({ keyword: r.keyword, pageUrl: r.url, source: 'search' }))],
        };
        const first = keywordsForSite({ ...base, enrichment: await enrichmentMap(ws, loc), strictMap: strict });
        // The free rows land first, so a capped day still fills Keywords from the crawl and Search Console.
        await saveKeywords(ws, loc, first);
        const fresh = new Set((await q(`select keyword from seo_keyword_enrichment where workspace_id = $1 and location_code = $2 and fetched_at > now() - interval '${REFRESH_DAYS} days'`, [ws, loc])).map((r) => r.keyword));
        for (const k of await copyBoughtMetrics({ query: q }, ws, loc, m.language_code, first.filter((k) => !fresh.has(k.keyword)).map((k) => k.keyword), RESEARCH_FRESH_DAYS)) fresh.add(k); // CVL-446 #8
        const need = first.filter((k) => !fresh.has(k.keyword))
          .sort((a, b) => Number(b.tracked) - Number(a.tracked) || b.gscImpressions - a.gscImpressions || a.keyword.localeCompare(b.keyword))
          .map((k) => k.keyword).slice(0, provider.OVERVIEW_BATCH);
        if (need.length > 0) {
          const got = await spend(ws, provider.RESERVE_USD.overview, () => provider.keywordOverview(dfsCtx, { keywords: need, locationCode: loc, languageCode: m.language_code }));
          // Asked and answered with nothing is still asked: stored as no data, not re-bought for 30 days.
          const answered = new Map(got.rows.map((r) => [r.keyword, r]));
          await saveEnrichment(ws, loc, need.map((k) => answered.get(k) ?? { keyword: k, volume: null, difficulty: null, intent: null, monthly: [] }));
        }
        const { rows, wouldMove, wouldUnmap } = mapKeywords({ ...base, enrichment: await enrichmentMap(ws, loc), strictMap: strict });
        await saveKeywords(ws, loc, rows);
        total += rows.length; moved += wouldMove; unmapped += wouldUnmap;
      }
      return { keywords: total, ...(strict ? {} : { wouldMove: moved, wouldUnmap: unmapped }) }; // CVL-463: off, the counts the owner sees first
    },

    async competitors(ws) {
      const { own } = await context(ws);
      let found = 0;
      for (const m of await markets(ws)) {
        const loc = Number(m.location_code);
        const keywords = (await q(`select keyword, volume, money, gsc_impressions from seo_keyword_page_map where workspace_id = $1 and location_code = $2`, [ws, loc]))
          .map((k) => ({ keyword: k.keyword, volume: k.volume, money: k.money, gscImpressions: k.gsc_impressions }));
        const sightings = await serpSightings(ws, loc);
        // Fewer than 10 tracked keywords: one paid lookup across the money keywords (30-day cache).
        if ((m.keywords ?? []).length < FALLBACK_TRACKED) {
          let pooled = await q(`select keyword, domain, position from seo_flow_keyword_pool where workspace_id = $1 and location_code = $2 and source = 'competitor' and seed = 'fallback' and fetched_at > now() - interval '${REFRESH_DAYS} days'`, [ws, loc]);
          const money = keywords.filter((k) => k.money).map((k) => k.keyword);
          if (pooled.length === 0 && money.length > 0) {
            const got = await spend(ws, provider.RESERVE_USD.serpCompetitors, () => provider.serpCompetitors(dfsCtx, { keywords: money, locationCode: loc, languageCode: m.language_code }));
            await savePool(ws, loc, 'competitor', got.sightings.map((s) => ({ ...s, seed: 'fallback' })), { seed: 'fallback', domain: '~fallback' });
            pooled = got.sightings;
          }
          for (const s of pooled) if (s.keyword) sightings.push({ keyword: s.keyword, domain: s.domain, position: s.position, type: 'organic' });
        }
        const directoryCounts = Object.fromEntries((await q(`select domain, workspace_count from seo_directory_domains`, [])).map((r) => [r.domain, r.workspace_count]));
        const states = (await q(`select domain, state, dismiss_until, dismiss_baseline_shared_count from seo_competitors where workspace_id = $1 and state is not null`, [ws]))
          .map((s) => ({ domain: s.domain, state: s.state, dismissUntil: s.dismiss_until, dismissBaselineShared: s.dismiss_baseline_shared_count }));
        // CVL-482 1.4: the automatic picks this site may take out of the account's one competitors pot (pins first).
        const pins = states.filter((st) => st.state === 'pinned').map((st) => st.domain);
        const { slots } = await competitorAutoSlots(async (sql, p) => (await q(sql, p))[0] ?? null, ws, loc, pins, AUTO_INCLUDE, env);
        const scored = scoreCompetitors({ keywords, sightings, ownDomain: own, directoryCounts, states, now: now(), autoSlots: slots });
        await judgeRivals({ q, pool, env, ws, own, keywords, scored, market: loc, ask: deps.relevanceAsk, fetchImpl: deps.jevFetch }); // S3c
        refillAuto(scored, slots); // CVL-482 1.3: a pick the judge removed is replaced in the same run
        await saveScores(ws, loc, scored);
        found += scored.rows.filter((r) => r.lane === 'business' && r.qualifies).length;
      }
      return { found };
    },

    async opportunities(ws, run) {
      let total = 0;
      let unrelated = 0;
      const crawled = run?.crawl_id ? await crawledPages(ws, run).catch(() => []) : []; // CVL-389: page titles for the best-page check
      for (const m of await markets(ws)) {
        const loc = Number(m.location_code);
        const used = (await q(`select domain from seo_competitor_scores where workspace_id = $1 and location_code = $2 and used`, [ws, loc])).map((r) => r.domain);
        for (const domain of used) {
          const [have] = await q(`select 1 from seo_flow_keyword_pool where workspace_id = $1 and location_code = $2 and source = 'competitor' and domain = $3 and coalesce(seed, '') <> 'fallback' and fetched_at > now() - interval '${REFRESH_DAYS} days' limit 1`, [ws, loc, domain]);
          if (have) continue;
          const got = await spend(ws, provider.RESERVE_USD.ranked, () => provider.rankedKeywords(dfsCtx, { domain, locationCode: loc, languageCode: m.language_code, limit: 200 }));
          await savePool(ws, loc, 'competitor', got.rows.map((r) => ({ ...r, domain })), { domain });
        }
        const kw = await q(`select keyword, coalesce(page_override, page_url) as page_url, money, money_override, brand, tracked, volume, difficulty, intent, intent_source, position, gsc_impressions from seo_keyword_page_map where workspace_id = $1 and location_code = $2`, [ws, loc]);
        const keywords = kw.map((k) => ({ keyword: k.keyword, pageUrl: k.page_url, money: k.money, moneyOverride: k.money_override, brand: k.brand, tracked: k.tracked, volume: k.volume, difficulty: k.difficulty, intent: k.intent, intentSource: k.intent_source, position: k.position, gscImpressions: k.gsc_impressions }));
        const seeds = keywords.filter((k) => k.money && k.volume).sort((a, b) => b.volume - a.volume).slice(0, EXPANSION_SEEDS);
        for (const s of seeds) {
          const [have] = await q(`select 1 from seo_flow_keyword_pool where workspace_id = $1 and location_code = $2 and source = 'related' and seed = $3 and fetched_at > now() - interval '${REFRESH_DAYS} days' limit 1`, [ws, loc, s.keyword]);
          if (have) continue;
          const got = await spend(ws, provider.RESERVE_USD.related, () => provider.relatedKeywords(dfsCtx, { seed: s.keyword, locationCode: loc, languageCode: m.language_code }));
          await savePool(ws, loc, 'related', got.rows.map((r) => ({ ...r, seed: s.keyword })), { seed: s.keyword, domain: `~${s.keyword}` });
        }
        await saveQuestions(ws, loc);
        const pool2 = await q(`select source, keyword, domain, seed, position, url, volume, difficulty, intent from seo_flow_keyword_pool where workspace_id = $1 and location_code = $2 and keyword <> ''`, [ws, loc]);
        const { own, brandTerms } = await context(ws), strictMap = await strictOn();
        const pages = (await q(`select distinct coalesce(page_override, page_url) as url from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and coalesce(page_override, page_url) is not null`, [ws, loc]))
          .map((p) => ({ url: p.url, title: '', h1: '', headings: [] }));
        const gsc = await q(`select query, page, impressions, position from seo_gsc_queries where workspace_id = $1`, [ws]);
        const out = opportunities({
          pages, keywords, gsc, used, strictMap, brandTerms, now: now(), ownMissDepth: Object.fromEntries(await missDepths(pool, ws, loc)), // CVL-399 #10d
          ownPositions: Object.fromEntries(keywords.filter((k) => k.position != null).map((k) => [k.keyword, k.position])),
          competitorKeywords: pool2.filter((p) => p.source === 'competitor' && p.domain !== own && p.seed !== 'fallback'),
          expansion: pool2.filter((p) => p.source === 'related').map((p) => ({ ...p, kind: 'related' })),
        });
        // S3b: the model is asked which suggestions this business would want to be found for;
        // "unrelated" ones leave the list (no answer keeps a row).
        const { kept, unrelated: dropped } = await judgeOpportunities({ q, pool, env, ws, own, keywords, rows: out, market: loc, crawled, ask: deps.relevanceAsk, fetchImpl: deps.jevFetch });
        await saveOpportunities(q, ws, loc, uniqueBy(kept, (r) => r.keyword)); // CVL-446 B1: seo-page-done.mjs
        total += kept.length;
        unrelated += dropped.length;
      }
      return unrelated ? { total, unrelated } : { total };
    },

    async briefs(ws) {
      return briefs.autoBriefs(ws, AUTO_BRIEFS);
    },
  };

  // ── stores ──
  async function latestPositions(ws, loc) {
    const rows = await q(
      `select distinct on (lower(keyword)) lower(keyword) as keyword, position, status from seo_rank_intents
        where workspace_id = $1 and location_code = $2 and status in ('ranked', 'not_seen') order by lower(keyword), run_date desc`, [ws, loc]);
    return Object.fromEntries(rows.map((r) => [r.keyword, r.status === 'ranked' ? r.position : 101]));
  }
  async function serpSightings(ws, loc) {
    const rows = await q(RIVAL_SIGHTINGS_SQL, [ws, loc]); // CVL-482 1.6: the same window You vs them reads
    const out = [];
    for (const r of rows) {
      if (r.position != null) out.push({ keyword: r.keyword, domain: r.domain, position: r.position, type: 'organic', checkedOn: String(r.run_date) });
      if (r.local_position != null) out.push({ keyword: r.keyword, domain: r.domain, position: r.local_position, type: 'local', checkedOn: String(r.run_date) });
    }
    return out;
  }
  async function enrichmentMap(ws, loc) {
    const rows = await q(`select keyword, volume, difficulty, intent, fetched_at from seo_keyword_enrichment where workspace_id = $1 and location_code = $2`, [ws, loc]);
    return Object.fromEntries(rows.map((r) => [r.keyword, { volume: r.volume, difficulty: r.difficulty, intent: r.intent, refreshedAt: r.fetched_at }]));
  }
  async function saveEnrichment(ws, loc, rows) {
    rows = uniqueBy(rows, (r) => r.keyword);
    if (rows.length === 0) return;
    await q(
      `insert into seo_keyword_enrichment (workspace_id, location_code, keyword, volume, difficulty, intent, monthly, fetched_at)
       select $1, $2, r.keyword, r.volume, r.difficulty, r.intent, r.monthly, now()
         from jsonb_to_recordset($3::jsonb) as r(keyword text, volume int, difficulty int, intent text, monthly jsonb)
       on conflict (workspace_id, location_code, keyword) do update set volume = excluded.volume, difficulty = excluded.difficulty,
         intent = excluded.intent, monthly = coalesce(excluded.monthly, seo_keyword_enrichment.monthly), fetched_at = now()`,
      [ws, loc, JSON.stringify(rows.map((r) => ({ keyword: r.keyword, volume: r.volume ?? null, difficulty: r.difficulty == null ? null : Math.round(r.difficulty), intent: r.intent ?? null, monthly: r.monthly ?? null })))]);
  }
  /** An empty answer is still an answer: a marker row (keyword '') keeps it from being bought again for 30 days. */
  async function savePool(ws, loc, source, rows, marker = {}) {
    rows = uniqueBy(rows, (r) => `${r.keyword}|${r.domain ?? ''}`);
    if (rows.length === 0) rows = [{ keyword: '', domain: marker.domain ?? '', seed: marker.seed ?? null }];
    await q(
      `insert into seo_flow_keyword_pool (workspace_id, location_code, source, keyword, domain, seed, position, url, volume, difficulty, intent, fetched_at)
       select $1, $2, $3, r.keyword, coalesce(r.domain, ''), r.seed, r.position, r.url, r.volume, r.difficulty, r.intent, now()
         from jsonb_to_recordset($4::jsonb) as r(keyword text, domain text, seed text, position int, url text, volume int, difficulty int, intent text)
       on conflict (workspace_id, location_code, source, keyword, domain) do update set seed = excluded.seed, position = excluded.position,
         url = excluded.url, volume = excluded.volume, difficulty = excluded.difficulty, intent = excluded.intent, fetched_at = now()`,
      [ws, loc, source, JSON.stringify(rows.map((r) => ({ ...r, difficulty: r.difficulty == null ? null : Math.round(r.difficulty) })))]);
  }
  async function saveQuestions(ws, loc) {
    // People Also Ask from the SERPs rank tracking already bought: free.
    await q(
      `insert into seo_flow_keyword_pool (workspace_id, location_code, source, keyword, domain, seed, fetched_at)
       select distinct on (lower(qq)) $1, $2, 'question', lower(qq), '', lower(i.keyword), now()
         from seo_rank_intents i, unnest(i.serp_questions) as qq
        where i.workspace_id = $1 and i.location_code = $2 and i.run_date >= current_date - 30
       on conflict (workspace_id, location_code, source, keyword, domain) do update set seed = excluded.seed, fetched_at = now()`, [ws, loc]);
  }
  async function saveKeywords(ws, loc, rows) {
    rows = uniqueBy(rows, (r) => r.keyword);
    await q(
      `insert into seo_keyword_page_map (workspace_id, location_code, keyword, page_url, sources, money, brand, tracked, volume, difficulty, intent, intent_source,
              position, gsc_avg_position, gsc_impressions, gsc_clicks, gsc_date, gap_query, refreshed_at, updated_at)
       select $1, $2, r.keyword, r."pageUrl", r.sources, r.money, r.brand, r.tracked, r.volume, r.difficulty, r.intent, r."intentSource", r.position,
              r."gscAvgPosition", r."gscImpressions", r."gscClicks", r."gscDate", r."gapQuery", r."refreshedAt", now()
         from jsonb_to_recordset($3::jsonb) as r(keyword text, "pageUrl" text, sources text[], money boolean, brand boolean, tracked boolean,
              volume int, difficulty int, intent text, "intentSource" text, position int, "gscAvgPosition" numeric, "gscImpressions" int, "gscClicks" int,
              "gscDate" date, "gapQuery" text, "refreshedAt" timestamptz)
       on conflict (workspace_id, location_code, keyword) do update set page_url = excluded.page_url, sources = excluded.sources,
         money = excluded.money, brand = excluded.brand, tracked = excluded.tracked, volume = excluded.volume, difficulty = excluded.difficulty,
         intent = excluded.intent, intent_source = excluded.intent_source, position = excluded.position, gsc_avg_position = excluded.gsc_avg_position,
         gsc_impressions = excluded.gsc_impressions, gsc_clicks = excluded.gsc_clicks, gsc_date = excluded.gsc_date,
         gap_query = excluded.gap_query, refreshed_at = excluded.refreshed_at, updated_at = now()`,
      [ws, loc, JSON.stringify(rows.map((r) => ({ ...r, difficulty: r.difficulty == null ? null : Math.round(r.difficulty) })))]);
    // Rows the crawl no longer yields go, unless the owner chose something about them.
    await q(
      `delete from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and money_override is null and page_override is null
          and not (keyword = any($3::text[]))`, [ws, loc, rows.map((r) => r.keyword)]);
  }
  async function saveScores(ws, loc, scored) {
    await q(`delete from seo_competitor_scores where workspace_id = $1 and location_code = $2`, [ws, loc]);
    if (scored.rows.length === 0) return;
    const used = new Set(scored.used);
    await q(
      `insert into seo_competitor_scores (workspace_id, location_code, domain, lane, score, shared_money, of_money, top3, avg_position, qualifies, used, state, reason, last_seen)
       select $1, $2, r.domain, r.lane, r.score, r."sharedMoney", r."ofMoney", r.top3, r."avgPosition", r.qualifies, r.used, r.state, r.reason, r."lastSeen"
         from jsonb_to_recordset($3::jsonb) as r(domain text, lane text, score numeric, "sharedMoney" int, "ofMoney" int, top3 int,
              "avgPosition" numeric, qualifies boolean, used boolean, state text, reason text, "lastSeen" date)
       on conflict do nothing`,
      [ws, loc, JSON.stringify(uniqueBy(scored.rows, (r) => `${r.domain}|${r.lane}`).map((r) => ({ ...r, used: used.has(r.domain) && r.lane === 'business' })))]);
  }
  return { enqueue, tick, steps: STEPS, briefs, spend };
}

/** The sentence a failed step shows, from the error, never a stack or a price. */
export function plainReason(step, error) {
  const msg = String(error?.message ?? error ?? '').replace(/\$\s?\d[\d.,]*/g, '').slice(0, 200);
  if (step === 'crawl') return msg || 'the crawler stopped';
  if (error instanceof DataForSeoError) return 'The search-data provider did not answer. Retry, or it runs again with the next crawl.';
  return msg || 'this step stopped';
}

/** Nightly: the directory aggregate (domain + count only) and the 90-day sightings retention. */
export async function nightly(pool) {
  await pool.query(
    `insert into seo_directory_domains (domain, workspace_count, computed_at)
     select domain, count(distinct workspace_id)::int, now() from seo_competitor_sightings
      where run_date >= current_date - 90 group by domain
     on conflict (domain) do update set workspace_count = excluded.workspace_count, computed_at = now()`, []);
  await pool.query(`delete from seo_competitor_sightings where status = 'untracked' and run_date < current_date - 90`, []);
}
