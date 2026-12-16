// App touch-ups #8 / #10 (2026-10-11) — adding a market from Settings or the
// machine door (`cvl_seo_add_market`), and the record of where each tracked
// keyword came from (0274). FREE writes: nothing here calls a vendor.
import { cleanDevice, cleanLocale, DEFAULT_DAILY_OPERATOR_COST_CAP_USD } from './seo-guards.mjs';
import { capRefusal, seoCaps } from './seo-caps.mjs';
import { CHECKS_PER_MONTH_BY_SCHEDULE, RANK_CHECKS_PER_MONTH, quoteRankMarkets } from './rank-market-quote.mjs';
import { effectiveSchedule, nextRankCheck, parseMarketKey } from './src/dashboard/seo/room/markets.js';
import { isSupportedLocationCode } from './src/dashboard/seo/locations.js';
import { allowanceRefusal, monthOf, notStartedThisMonth, planRankCadence, pricingV2On, swapRefusal, KEYWORD_SERP_DEPTH } from './seo-allowances.mjs';

/** 0245's rule, `cvl_credits_for_usd` = ceil(usd x 3000) (packages/db/src/plans.ts
 *  CREDITS_PER_VENDOR_USD; tests/seo-multi-market-sql.test.ts holds the two equal). */
export const CREDITS_PER_VENDOR_USD = 3000;
const SOURCES = ['you', 'suggested'];
const PLANS = ['free', 'starter', 'growth', 'business', 'agency'];
const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);

/** A keyword's origin as the caller named it; anything else is the owner's own. */
export const sourceOf = (value) => (SOURCES.includes(value) ? value : 'you');

/**
 * Keep 0274's record in step with one market's tracked list: rows for keywords
 * no longer tracked go, and each keyword in `added` (new to the list in THIS
 * write) gets its source and today's date. Keywords already tracked before 0274
 * are never given an origin here — that would be a guess printed as a fact.
 * Before 0274 is applied the table does not exist, and tracking must not fail
 * for it (42P01): the record is skipped, the keyword list is saved.
 */
export async function syncKeywordMeta(query, ws, m, { keep, added = [], source = 'you', now = new Date() }) {
  const key = [ws, m.location_code, m.language_code, m.device];
  try {
    await query(
      `delete from seo_rank_keyword_meta where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4
          and not (keyword = any($5::text[]))`,
      [...key, keep.map((k) => String(k).toLowerCase())]);
    if (added.length) {
      await query(
        `insert into seo_rank_keyword_meta (workspace_id, location_code, language_code, device, keyword, source)
         select $1, $2, $3, $4, k, $6 from unnest($5::text[]) k
         on conflict (workspace_id, location_code, language_code, device, keyword)
         do update set source = excluded.source, added_at = now()`,
        [...key, added.map((k) => String(k).toLowerCase()), sourceOf(source)]);
      // CVL-446 #17b (0452): the month's record of searches started, which untracking never deletes; a re-add in the
      // same month is the same row.
      await query(
        `insert into seo_keyword_month_adds (workspace_id, month, location_code, language_code, device, keyword)
         select $1, $6::date, $2, $3, $4, k from unnest($5::text[]) k
         on conflict do nothing`,
        [...key, added.map((k) => String(k).toLowerCase()), monthOf(now)]);
    }
  } catch (error) {
    if (error?.code !== '42P01') throw error;
  }
}

/** A market from `{ market: "2840-en-mobile" }` or the separate fields the machine door takes. */
function marketFrom(body) {
  const k = parseMarketKey(body.market);
  const fields = {
    location_code: body.location_code ?? body.locationCode ?? k?.locationCode,
    language_code: body.language_code ?? body.languageCode ?? k?.languageCode,
  };
  const { locationCode, languageCode } = cleanLocale(fields);
  // A country the room can name and the search data serves, never any positive integer.
  if (!isSupportedLocationCode(locationCode)) throw new Error('That country was not recognised, so nothing was added. Pick one from the list.');
  return { location_code: locationCode, language_code: languageCode, device: cleanDevice(body.device ?? k?.device) };
}

/** @param ctx { pool, bust } */
export function createMarketActions(ctx) {
  const { pool, bust } = ctx;
  const q = async (sql, params) => rowsOf(await pool.query(sql, params));
  const one = async (sql, params) => (await q(sql, params))[0] ?? null;

  return {
    /**
     * ADD A MARKET BESIDE THE OTHERS. It copies the primary market's tracked
     * keywords and depth, checks weekly (Mondays), and never changes which
     * market is primary — the setup wizard's path did, and would have moved
     * Research and AI visibility with it.
     *
     * PRICE FIRST: `preview: true` (or `dry_run`) answers the credits a check
     * and a month cost and saves nothing. Adding buys nothing at the press: the
     * market is bought on its schedule by the rank batch, inside the site's
     * daily ceiling — which is checked here too, so a market whose worst day
     * the batch would refuse is never added.
     */
    async 'add-market'(ws, body) {
      let m;
      try {
        m = marketFrom(body);
      } catch (error) {
        return { _status: 400, error: 'bad_request', reason: error.message };
      }
      const markets = await q(
        `select target_domain, depth, location_code, language_code, device, keywords, is_primary,
                coalesce(to_jsonb(t) ->> 'schedule', 'weekly') as schedule
           from seo_rank_targets t where workspace_id = $1 order by is_primary desc, location_code, language_code, device`, [ws]);
      const from = markets[0];
      // S4 (owner ruling 2026-10-15 Q5): the site's FIRST market is the answer to "which country are
      // your customers in?" — it becomes the primary, with no tracked searches (nothing to buy), and
      // the keywords step can run (cvl_seo_run_flow from_step "enrich").
      if (!from) {
        if (body.preview === true || body.dry_run === true) return { ok: false, status: 'quote', market: { locationCode: m.location_code, languageCode: m.language_code, device: m.device }, keywords: 0, creditsPerMonth: 0, primary: true };
        const [site] = await q('select site_url from workspaces where id = $1', [ws]);
        const domain = String(site?.site_url ?? '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
        if (!domain) return { _status: 409, error: 'no_site', reason: 'Add the site address first.' };
        await q(`insert into seo_rank_targets (workspace_id, target_domain, depth, location_code, language_code, device, keywords, schedule, is_primary, updated_at)
                 values ($1, $2, 100, $3, $4, $5, '{}', 'weekly', true, now()) on conflict do nothing`, [ws, domain, m.location_code, m.language_code, m.device]);
        bust?.(ws);
        return { ok: true, status: 'added', primary: true, market: { locationCode: m.location_code, languageCode: m.language_code, device: m.device } };
      }
      if (markets.some((x) => Number(x.location_code) === m.location_code && x.language_code === m.language_code && x.device === m.device)) {
        return { _status: 409, error: 'already_tracked', reason: 'You already track that market.' };
      }
      const keywords = from.keywords ?? [];
      const schedule = 'weekly';
      // The site-wide quote every other market screen uses (keyword cap, each market at its own
      // schedule, manual markets left out of the worst day), with the new market as its last line.
      const line = (x, sched) => ({
        locationCode: Number(x.location_code), languageCode: x.language_code, device: x.device,
        keywords: (x.keywords ?? []).length, depth: x.depth, schedule: sched, runsPerMonth: CHECKS_PER_MONTH_BY_SCHEDULE[sched] ?? RANK_CHECKS_PER_MONTH,
      });
      const site = quoteRankMarkets({
        markets: [...markets.map((x) => line(x, x.schedule)), line({ ...from, ...m }, schedule)],
        runsPerMonth: RANK_CHECKS_PER_MONTH,
      });
      const added = site.markets.at(-1);
      const creditsPerCheck = Math.ceil(Number((added.usdPerRun * CREDITS_PER_VENDOR_USD).toFixed(6)));
      const worstDayUsd = site.worstDayUsd;
      const cap = await one('select operator_daily_cost_cap_usd::text as cap from workspaces where id = $1', [ws]);
      const capUsd = cap?.cap != null ? Number(cap.cap) : DEFAULT_DAILY_OPERATOR_COST_CAP_USD;
      const overLimit = worstDayUsd > capUsd;
      const ran = await one(`select exists (select 1 from operator_runs where workspace_id = $1 and run_type = 'seo_rank_batch' and attempt > 0) as ran`, [ws]);
      // CVL-388: the first check on the cadence the job buys on (the plan's, under pricing v2); none without keywords.
      const buysOn = effectiveSchedule(schedule, await planRankCadence(one, ws));
      const quote = {
        market: { locationCode: m.location_code, languageCode: m.language_code, device: m.device },
        keywords: added.keywords,
        schedule,
        creditsPerCheck,
        creditsPerMonth: Math.ceil(creditsPerCheck * added.runsPerMonth),
        keywordsOverCap: added.keywordsOverCap,
        firstCheckAt: nextRankCheck({ schedule: buysOn, keywordCount: added.keywords, now: new Date(), siteRanBefore: Boolean(ran?.ran) }),
        overLimit,
        ...(overLimit ? { reason: 'On the day every market is checked, this site would go past today\'s limit for paid search data, so that day\'s check would not be bought.' } : {}),
      };
      if (body.preview === true || body.dry_run === true) return { ok: false, status: 'quote', ...quote };
      if (overLimit) return { _status: 409, error: 'limit_reached', reason: `${quote.reason} Nothing was added.` };
      // The plan's market cap, as set-rank-targets applies it (every cap is null today).
      const plan = (await one('select public.cvl_effective_plan(w.billing_account_id) as plan from workspaces w where w.id = $1', [ws]))?.plan ?? null;
      const refusal = capRefusal('markets', markets.length + 1, seoCaps(PLANS.includes(plan) ? plan : null).markets);
      if (refusal) return { _status: 409, error: 'limit_reached', limit: refusal };
      // Pricing v2: the copied keywords count toward the account's keywords; checks read the top 10.
      // CVL-446 #17b: and they are searches started in this market this month, so the swap cap counts them.
      const over = (await allowanceRefusal(one, ws, 'keywords', keywords.length))
        ?? (await swapRefusal(one, ws, (await notStartedThisMonth(q, ws, m, keywords)).length));
      if (over) return over;
      const inserted = await q(
        `insert into seo_rank_targets (workspace_id, target_domain, depth, location_code, language_code, device, keywords, schedule, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, now())
         on conflict (workspace_id, location_code, language_code, device) do nothing
         returning location_code`,
        [ws, from.target_domain, pricingV2On() ? KEYWORD_SERP_DEPTH : from.depth, m.location_code, m.language_code, m.device, keywords, schedule]);
      if (!inserted[0]) return { _status: 409, error: 'already_tracked', reason: 'You already track that market.' };
      // Where each copied keyword came from: the primary's record when it has one.
      const origin = await q(
        `select keyword, source from seo_rank_keyword_meta where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4`,
        [ws, from.location_code, from.language_code, from.device]).catch((error) => { if (error?.code === '42P01') return []; throw error; });
      const suggested = new Set(origin.filter((o) => o.source === 'suggested').map((o) => o.keyword));
      const lower = keywords.map((k) => String(k).toLowerCase());
      await syncKeywordMeta(q, ws, m, { keep: lower, added: lower.filter((k) => !suggested.has(k)), source: 'you' });
      await syncKeywordMeta(q, ws, m, { keep: lower, added: lower.filter((k) => suggested.has(k)), source: 'suggested' });
      bust?.(ws);
      return { ok: true, status: 'added', ...quote };
    },
  };
}
