// Agent Surface S11 (D17; owner 2026-10-08) — SEO research on ANY domain for the
// machine door. (The door's two paid room steps, D26, are seo-room-door.mjs.)
//
// EIGHT TASKS over endpoints the room already buys from (no blanket wrap). Every
// one goes through `research.run`, which is the only path to the provider here:
//
//   1. a stored answer to the same question is returned and NOTHING is bought
//      (D17: "stored so reading them again is free"); `refresh` skips this;
//   2. no credentials -> refused, nothing bought;
//   3. THE GATE, before any request: 0245's platform ceiling
//      (`spendBlock`, one SQL function with every other paid path), then this
//      site's own daily ceiling (`budgetGate` on operator_runs, the rule every
//      room pull passes). No per-call yes (D17 amended): the ceilings ARE the
//      control;
//   4. the provider's own envelope cost is metered on operator_runs
//      (run_type 'seo_research'), so 0245's trigger charges the account's credits
//      and the next gate sees it — a charged refusal included;
//   5. the answer is stored, keyed on the normalised question.
//
// Reservations passed to the gate are the room's own pinned per-call estimates
// for the same endpoints (seo-actions-paid.mjs, seo-flow-provider.mjs): an
// internal worst case for the ceiling, never shown as a price.
import { createHash } from 'node:crypto';
import {
  BACKLINKS_DOMAIN_INTERSECTION_PATH, BACKLINKS_REFERRING_DOMAINS_PATH, BACKLINKS_SUMMARY_PATH, DFS_BASE, DataForSeoError, KEYWORD_GAP_PATH,
  LLM_MENTIONS_SEARCH_PATH, hasDataForSeoCredentials, keywordGapRequest, linkGapRequest, postWithRetry,
  readKeywordGap, readLinkGap,
} from './seo-client.mjs';
import { DEFAULT_DAILY_OPERATOR_COST_CAP_USD, LANG_RE, budgetGate, cleanDomain, holdForAction, numOrNull, parseDate, withPlatformHolds } from './seo-guards.mjs';
import { DOMAIN_RANK_OVERVIEW_PATH, RESERVE_USD, keywordOverview, liveSerp, postSerpTask, rankedKeywords } from './seo-flow-provider.mjs';
import { readSerpTask } from './seo-brief-serp.mjs';
import { SERP_TASK, serpById, withThisSite as serpThisSite } from './seo-research-serp.mjs';
import { LONG_TAIL_TASK } from './seo-research-long-tail.mjs';
import { researchRequest, researchRows } from './seo-research-modes.mjs';
import { isRivalBrandSearch } from './seo-flow-opportunities.mjs';
import { mentionRows } from './ai-mention-rule.mjs';
import { meterRunCost } from './seo-meter.mjs';
import { resolveKeywordDataLanguage } from './src/dashboard/seo/locations.js';
import { RESEARCH_FRESH_DAYS, SERP_FRESH_DAYS } from './seo-research-store.mjs';

export const RESEARCH_RUN_TYPE = 'seo_research';
export const DEFAULT_LOCATION_CODE = 2840; // the United States: research-keywords' own fallback
// What the data is, never whose (owner ruling 2026-10-14: no vendor name reaches a reader).
const SOURCE = 'search data';
const MODELLED_NOTE = 'Volumes, difficulty and traffic are estimates from third-party search data, not measured on the site.';

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const bad = (reason) => ({ _status: 400, error: 'bad_request', reason });
const int = (v, lo, hi, dflt) => {
  const n = v == null ? dflt : Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
};
const keywordOf = (v) => {
  const k = String(v ?? '').trim().toLowerCase();
  return k && k.length <= 120 ? k : null;
};
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const items = (posted) => posted.results.flatMap((r) => r?.items ?? []);
const NO_OVERVIEW = 'The search-data provider holds no ranking data for this domain in this country. A new or small site often is not in its index yet. This is not a measured zero; Search Console, when connected, shows what Google itself reports.';
const NO_MENTIONS = 'The provider’s tracked prompt panel returned no answers for this domain. It is a sample of answers, not every answer an assistant gives, so this is not a measured zero. The answer is stored: refresh: true asks again.';
const NO_KEYWORD_DATA = 'The search-data provider has no data for this search in this country, so its figures are null, not zero.';

const NO_RANKED = 'The search-data provider holds no search this domain ranks for in the top 30 in this country and language. This is not a measured zero. The answer is stored: refresh: true asks again. For this site’s own searches, cvl_seo_search_console reads what Google itself reports.';
/** Labs serves a country's own languages only and still bills a refusal: snap to one it serves. */
const labsLocale = (q) => ({ locationCode: q.location_code, languageCode: resolveKeywordDataLanguage(q.location_code, q.language_code) });

/**
 * THE EIGHT TASKS. `question` validates and normalises the arguments (throws a
 * sentence on bad input — nothing is bought); `reserve` is the gate's worst case;
 * `buy` makes ONE provider call and returns `{ costUsd, answer }`.
 */
export const RESEARCH_TASKS = {
  // CVL-853: the live page, plus the same search queued in task mode once (its page gives the real addresses).
  cvl_seo_serp: { ...SERP_TASK, reserve: () => RESERVE_USD.serp + RESERVE_USD.serpTask },
  cvl_seo_keyword_ideas: {
    evidence: 'modelled', localised: true, note: MODELLED_NOTE,
    question: (a) => {
      const keyword = keywordOf(a.keyword);
      if (!keyword) throw new Error('A seed search of 1 to 120 characters is required, so nothing was bought.');
      // CVL-446 #1: suggestions by default on MCP and REST. Our own run's eight ideas pulls (the old default) were all
      // off-topic. The SEO room's Research tab keeps its own default (cleanResearchMode, ideas): a UI change of its own.
      const mode = a.mode == null ? 'suggestions' : String(a.mode);
      if (!['ideas', 'suggestions', 'related'].includes(mode)) throw new Error('mode is ideas, suggestions or related, so nothing was bought.');
      const limit = int(a.limit, 1, 200, 50);
      if (limit === null) throw new Error('limit is a whole number from 1 to 200, so nothing was bought.');
      return { keyword, mode, limit };
    },
    reserve: (q) => 0.012 + 0.00012 * q.limit,
    async buy(ctx, q) {
      const ask = researchRequest(q.mode, { seed: q.keyword, ...labsLocale(q), limit: q.limit });
      const posted = await postWithRetry(ask.path, [ask.task], ctx);
      const rows = researchRows(posted.results).slice(0, q.limit).map((r) => ({
        keyword: r.keyword, volume: r.volume, difficulty: r.kd, cpc: r.cpc, intent: r.intent, competition_level: r.competitionLevel,
      }));
      return { costUsd: posted.costUsd, answer: { mode: q.mode, rows } };
    },
  },
  cvl_seo_keyword_metrics: {
    evidence: 'modelled', localised: true, note: MODELLED_NOTE,
    // CVL-388 S-B: a long list is answered a page at a time (`next` asks for the rest), not refused.
    question: (a) => {
      if (!Array.isArray(a.keywords)) throw new Error('keywords is a list of searches, so nothing was bought.');
      const keywords = [...new Set(a.keywords.map(keywordOf).filter(Boolean))].sort();
      if (keywords.length === 0 || keywords.length > 1000) throw new Error('Name 1 to 1000 searches, each at most 120 characters, so nothing was bought.');
      const limit = int(a.limit, 1, 200, 200);
      if (limit === null) throw new Error('limit is a whole number from 1 to 200, so nothing was bought.');
      return { keywords: keywords.slice(0, limit), more: keywords.slice(limit), limit, history: a.history !== false };
    },
    reserve: () => RESERVE_USD.overview,
    async buy(ctx, q) {
      const out = await keywordOverview(ctx, { keywords: q.keywords, ...labsLocale(q) });
      const found = new Map(out.rows.filter((r) => r.keyword).map((r) => [r.keyword, r]));
      // Every search asked gets a row: the provider leaves out the ones it holds nothing for.
      const rows = q.keywords.map((keyword) => {
        const r = found.get(keyword);
        const row = r
          ? { keyword, volume: r.volume, difficulty: r.difficulty, intent: r.intent }
          : { keyword, volume: null, difficulty: null, intent: null, reason: NO_KEYWORD_DATA };
        if (q.history) row.monthly = r ? r.monthly.filter((m) => Number.isInteger(m.year) && Number.isInteger(m.month)).slice(-12) : [];
        return row;
      });
      if (q.more.length === 0) return { costUsd: out.costUsd, answer: { rows } };
      const args = { keywords: q.more, limit: q.limit, history: q.history, location_code: q.location_code, language_code: q.language_code };
      const next = [{ tool: 'cvl_seo_keyword_metrics', args_prefilled: args, why: `${q.more.length} more searches were asked; this answers the first ${q.keywords.length}.` }];
      return { costUsd: out.costUsd, answer: { rows, remaining: q.more.length, next } };
    },
  },
  cvl_seo_domain_overview: {
    evidence: 'modelled', localised: true, note: MODELLED_NOTE,
    question: (a) => ({ domain: cleanDomain(a.domain) }),
    reserve: () => RESERVE_USD.rankOverview,
    async buy(ctx, q) {
      const posted = await postWithRetry(DOMAIN_RANK_OVERVIEW_PATH, [{ target: q.domain, ...wire(labsLocale(q)) }], ctx);
      const m = items(posted)[0]?.metrics?.organic ?? {};
      // Null, never zero, for a count the reply did not carry.
      const top3 = isNum(m.pos_1) || isNum(m.pos_2_3) ? (numOrNull(m.pos_1) ?? 0) + (numOrNull(m.pos_2_3) ?? 0) : null;
      const overview = { organic_keywords: numOrNull(m.count), top3, traffic_estimate: numOrNull(m.etv) };
      // CVL-388 S2 (#871): all empty is the provider's index, not a zero, and the answer says so.
      const empty = Object.values(overview).every((v) => v == null);
      return { costUsd: posted.costUsd, answer: empty ? { overview, reason: NO_OVERVIEW } : { overview } };
    },
  },
  cvl_seo_competitor_gap: {
    evidence: 'modelled', localised: true, note: MODELLED_NOTE,
    question: (a) => {
      const domain = cleanDomain(a.domain);
      const competitor = cleanDomain(a.competitor);
      if (domain === competitor) throw new Error('The competitor is the same site, so nothing was bought.');
      const limit = int(a.limit, 1, 100, 50);
      if (limit === null) throw new Error('limit is a whole number from 1 to 100, so nothing was bought.');
      return { domain, competitor, limit };
    },
    reserve: (q) => 0.012 + 0.00012 * q.limit,
    async buy(ctx, q, site) {
      // The site's own searches (a rival named by one of the site's words is the trade's word, never a brand), read
      // BEFORE the purchase, so a failed read can never follow a paid call.
      const own = site ? await site.searches() : [];
      const req = keywordGapRequest(q.competitor, q.domain, { ...labsLocale(q), limit: q.limit });
      const posted = await postWithRetry(KEYWORD_GAP_PATH, req.payload, ctx);
      // CVL-446 #11: the rival's own brand searches are marked and go last; the rest by volume, biggest first.
      const rows = readKeywordGap(posted.results, q.competitor).map((r) => ({
        keyword: r.keyword, volume: r.volume, competitor_position: r.providerPosition, competitor_url: r.url,
        difficulty: r.difficulty ?? null, intent: r.intent ?? null, rival_brand: isRivalBrandSearch(q.competitor, r.keyword, r.providerPosition, own),
      })).sort((a, b) => Number(a.rival_brand) - Number(b.rival_brand) || (b.volume ?? -1) - (a.volume ?? -1) || a.keyword.localeCompare(b.keyword));
      return { costUsd: posted.costUsd, answer: { rows } };
    },
  },
  cvl_seo_backlink_profile: {
    evidence: 'indexed',
    question: (a) => ({ domain: cleanDomain(a.domain) }),
    reserve: () => 0.024 + 0.000036 * 10,
    async buy(ctx, q) {
      const posted = await postWithRetry(BACKLINKS_SUMMARY_PATH, [{ target: q.domain, internal_list_limit: 1, backlinks_status_type: 'live' }], ctx);
      const r = posted.results[0] ?? {};
      // FAIL CLOSED on the two headline counts, as the room does: no invented zero.
      if (!isNum(r.referring_domains) || !isNum(r.backlinks)) return { costUsd: posted.costUsd, unreadable: true };
      return {
        costUsd: posted.costUsd,
        answer: { profile: {
          referring_domains: r.referring_domains, referring_main_domains: numOrNull(r.referring_main_domains), backlinks: r.backlinks,
          broken_backlinks: numOrNull(r.broken_backlinks), referring_pages: numOrNull(r.referring_pages), first_seen: parseDate(r.first_seen),
        } },
      };
    },
  },
  cvl_seo_link_gap: {
    evidence: 'indexed',
    question: (a) => {
      const domain = cleanDomain(a.domain);
      if (!Array.isArray(a.competitors) || a.competitors.length === 0) throw new Error('Name at least one competitor, so nothing was bought.');
      const competitors = [...new Set(a.competitors.map((c) => cleanDomain(c)))].filter((c) => c !== domain);
      if (competitors.length === 0) throw new Error('Name a competitor other than the site itself, so nothing was bought.');
      const limit = int(a.limit, 1, 100, 50);
      if (limit === null) throw new Error('limit is a whole number from 1 to 100, so nothing was bought.');
      return { domain, competitors, limit };
    },
    reserve: (q) => 0.024 + 0.000036 * q.limit,
    async buy(ctx, q) {
      const req = linkGapRequest(q.domain, q.competitors, { limit: q.limit });
      const posted = await postWithRetry(BACKLINKS_DOMAIN_INTERSECTION_PATH, req.payload, ctx);
      const rows = readLinkGap(posted.results, req.targets, q.domain).map((g) => ({
        referring_domain: g.referringDomain, links_to: g.linksTo, spam_score: g.spam ?? null, rank: g.rank ?? null,
      }));
      return { costUsd: posted.costUsd, answer: { rows, dropped: req.dropped } };
    },
  },
  // CVL-621 #2: who links to a site, best-ranked first, a page at a time: each referring domain's first seen (and lost),
  // rank, spam score and nofollow links. `since` keeps domains first seen on or after a day (a spike: new ones, spam?).
  cvl_seo_referring_domains: {
    evidence: 'indexed',
    question: (a) => {
      const domain = cleanDomain(a.domain);
      const limit = int(a.limit, 1, 100, 50);
      if (limit === null) throw new Error('limit is a whole number from 1 to 100, so nothing was bought.');
      const offset = a.cursor == null || a.cursor === '' ? 0 : int(a.cursor, 0, 100_000, null);
      if (offset === null) throw new Error('cursor is the next_cursor of the page before, so nothing was bought.');
      const since = a.since == null || a.since === '' ? null : String(a.since);
      // A real day (2026-02-31 is not one) and not after today: a later one buys a page that must be empty.
      const day = since !== null && /^\d{4}-\d{2}-\d{2}$/.test(since) ? new Date(`${since}T00:00:00Z`) : null;
      if (since !== null && !(day && !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === since && day.getTime() <= Date.now())) {
        throw new Error('since is a day up to today, YYYY-MM-DD, so nothing was bought.');
      }
      return { domain, limit, offset, since };
    },
    reserve: (q) => 0.024 + 0.000036 * q.limit,
    async buy(ctx, q) {
      const task = {
        target: q.domain, limit: q.limit, offset: q.offset, order_by: ['rank,desc'], backlinks_status_type: 'live', rank_scale: 'one_hundred',
        ...(q.since ? { filters: ['first_seen', '>=', `${q.since} 00:00:00 +00:00`] } : {}),
      };
      const posted = await postWithRetry(BACKLINKS_REFERRING_DOMAINS_PATH, [task], ctx);
      const r = posted.results[0] ?? {};
      // FAIL CLOSED on the count, as the backlink profile does: no invented zero.
      if (!isNum(r.total_count)) return { costUsd: posted.costUsd, unreadable: true };
      const items = Array.isArray(r.items) ? r.items : [];
      const rows = items.filter((i) => typeof i?.domain === 'string' && i.domain).map((i) => {
        // Review #1801: follow counts come from ONE set, the links the provider describes (its link types add up to
        // referring_pages; `backlinks` is its own larger count). ugc and sponsored are counted apart (Google's hints).
        const count = (o, k) => (o && typeof o === 'object' && isNum(o[k]) ? o[k] : 0);
        const types = i.referring_links_types && typeof i.referring_links_types === 'object' ? i.referring_links_types : null;
        const attrs = i.referring_links_attributes && typeof i.referring_links_attributes === 'object' ? i.referring_links_attributes : {};
        const links = types ? Object.values(types).filter(isNum).reduce((a, b) => a + b, 0) : null;
        const nofollow = count(attrs, 'nofollow');
        return {
          domain: i.domain, first_seen: parseDate(i.first_seen), lost_at: parseDate(i.lost_date),
          rank: numOrNull(i.rank), spam_score: numOrNull(i.backlinks_spam_score), backlinks: numOrNull(i.backlinks),
          links, nofollow_links: nofollow, dofollow_links: links === null ? null : Math.max(0, links - nofollow),
          ugc_links: count(attrs, 'ugc'), sponsored_links: count(attrs, 'sponsored'), link_attributes: attrs,
        };
      });
      // The next page starts after every item the provider sent, a row or not (an item with no domain is skipped).
      const seen = q.offset + items.length;
      return {
        costUsd: posted.costUsd,
        answer: { total: r.total_count, rows, next_cursor: seen < r.total_count && items.length > 0 ? String(seen) : null, ...(q.since ? { since: q.since } : {}) },
      };
    },
  },
  cvl_seo_ai_mentions: {
    evidence: 'indexed',
    note: 'Answers from the provider’s tracked prompt panel — a sample of answers, not every answer an assistant gives.',
    question: (a) => {
      const limit = int(a.limit, 1, 50, 25);
      if (limit === null) throw new Error('limit is a whole number from 1 to 50, so nothing was bought.');
      return { domain: cleanDomain(a.domain), limit };
    },
    reserve: (q) => 0.1 + 0.001 * q.limit,
    async buy(ctx, q) {
      const posted = await postWithRetry(LLM_MENTIONS_SEARCH_PATH, [{ target: [{ domain: q.domain }], limit: q.limit }], ctx);
      // A task the provider refused or did not finish inside an OK reply is not an empty panel: nothing is stored.
      if ((posted.failedTasks?.length ?? 0) > 0 || (posted.pendingTasks?.length ?? 0) > 0) {
        return { costUsd: posted.costUsd, unreadable: true, reason: 'The provider did not finish this lookup, so nothing was stored. The spend was metered; ask again later.' };
      }
      const rows = mentionRows(q.domain, posted.results);
      // CVL-446 #16: an empty answer says what it means, never a bare [].
      return { costUsd: posted.costUsd, answer: rows.length ? { rows } : { rows: [], reason: NO_MENTIONS } };
    },
  },
  // CVL-446 #19: what a domain ranks for (own or rival), as the provider holds it — the read the SEO chain makes
  // for this site and its used competitors (seo-flow-provider.mjs rankedKeywords): top 30 positions, biggest search first.
  cvl_seo_ranked_keywords: {
    evidence: 'modelled', localised: true, note: MODELLED_NOTE,
    question: (a) => {
      const limit = int(a.limit, 1, 200, 50);
      if (limit === null) throw new Error('limit is a whole number from 1 to 200, so nothing was bought.');
      return { domain: cleanDomain(a.domain), limit };
    },
    reserve: () => RESERVE_USD.ranked,
    async buy(ctx, q) {
      const out = await rankedKeywords(ctx, { domain: q.domain, ...labsLocale(q), limit: q.limit });
      return { costUsd: out.costUsd, answer: out.rows.length ? { rows: out.rows } : { rows: [], reason: NO_RANKED } };
    },
  },
  // CVL-853: deep research for tail searches (seo-research-long-tail.mjs).
  cvl_seo_long_tail: LONG_TAIL_TASK,
};

const wire = (l) => ({ location_code: l.locationCode, language_code: l.languageCode });

/** sha256 of the tool and its normalised question — the stored answer's key. */
export function questionKey(tool, question) {
  const canonical = JSON.stringify([tool, Object.keys(question).sort().map((k) => [k, question[k]])]);
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * @param deps { pool (pg-shaped: query -> {rows}), env, now?, dfsCtx? }
 */
/** CVL-446 #7b (#1485 review): "has used" only when today's limit is used; a call that would only go past it says so. */
export function overLimitReason(spentUsd, capUsd) {
  return spentUsd >= capUsd
    ? 'This site has used today’s limit for paid search data, so nothing was bought. It resets at midnight in the site’s own time zone; cvl_usage shows how much is used.'
    : 'This lookup would go past today’s limit for paid search data, so nothing was bought. A smaller one may fit, or it comes back at midnight, site time.';
}

export function createResearch(deps) {
  const { pool, env } = deps;
  const dfsCtx = deps.dfsCtx ?? { env, baseUrl: env.DATAFORSEO_BASE_URL ?? DFS_BASE };
  const configured = hasDataForSeoCredentials(env);
  const serpTask = deps.serpTask ?? { post: postSerpTask, read: readSerpTask };
  const q = async (sql, params) => rowsOf(await pool.query(sql, params));

  async function market(ws, args) {
    const [m] = await q(`select location_code, language_code from seo_rank_targets where workspace_id = $1
                          order by is_primary desc, location_code, language_code, device limit 1`, [ws]);
    const location = int(args.location_code, 1, 99_999_999, m?.location_code ?? DEFAULT_LOCATION_CODE);
    if (location === null) throw new Error('location_code is a whole number from the location list, so nothing was bought.');
    const language = String(args.language_code ?? (args.location_code == null ? m?.language_code : null) ?? 'en').trim().toLowerCase();
    if (!LANG_RE.test(language)) throw new Error('language_code is a two- or three-letter code like en, so nothing was bought.');
    return { location_code: location, language_code: language };
  }

  /** THE GATE: suspension and the platform day first (CVL-712: usdMax HELD until run() ends), then this site's day. Null = go. */
  async function gate(ws, usdMax) {
    const blocked = await holdForAction(pool, ws, usdMax, env);
    if (blocked) return { _status: 402, error: blocked.error, reason: blocked.reason };
    // 0276: the site's day off the vendor ledger (greatest of operator_runs and vendor_calls).
    const [s] = await q(
      `select cvl_site_day_spend($1)::text as spent,
              (select operator_daily_cost_cap_usd::text from workspaces where id = $1) as cap`, [ws]);
    const capUsd = s?.cap != null ? Number(s.cap) : DEFAULT_DAILY_OPERATOR_COST_CAP_USD;
    const verdict = budgetGate({ spendUsd: Number(s?.spent ?? 0), capUsd, usdMax });
    // The room's rule decides; the words are dollar-free (customers see credits only, owner 2026-10-09).
    return verdict.action === 'abort' ? { _status: 402, error: 'budget_exceeded', reason: overLimitReason(Number(s?.spent ?? 0), capUsd) } : null;
  }

  const meter = (ws, usd) => meterRunCost(pool, ws, RESEARCH_RUN_TYPE, usd);

  function failure(error, what) {
    if (error instanceof DataForSeoError && error.haltTenant) {
      return { _status: 402, error: 'provider_payment_required', reason: `The search-data provider refused payment, so ${what} was not bought.` };
    }
    if (error instanceof DataForSeoError && error.contractDrift) {
      return { _status: 502, error: 'provider_contract_drift', reason: `The search-data provider changed its API, so ${what} was not bought. This needs a person.` };
    }
    return { _status: 502, error: 'provider_unavailable', reason: `The search-data provider would not answer, so ${what} did not happen. Nothing was stored.` };
  }

  /**
   * CVL-446 #8: a stored answer is read only while fresh (seo-research-store.mjs): a results page for SERP_FRESH_DAYS,
   * every other answer for RESEARCH_FRESH_DAYS. An older one is bought again, as `refresh: true` would.
   */
  const freshSince = (tool) => new Date(Date.now() - (tool === 'cvl_seo_serp' ? SERP_FRESH_DAYS : RESEARCH_FRESH_DAYS) * 86_400_000).toISOString();

  /** cvl_seo_serp with no device reads the site's primary market's device. */
  async function serpDevice(ws, tool, args) {
    if (tool !== 'cvl_seo_serp' || args.device != null) return args;
    const [t] = await q(`select device from seo_rank_targets where workspace_id = $1 order by is_primary desc, location_code, language_code, device limit 1`, [ws]);
    return t?.device === 'mobile' || t?.device === 'desktop' ? { ...args, device: t.device } : args;
  }

  /** One research call. Answers the result, or `{ _status, error, reason }`. */
  async function run(ws, tool, args = {}) {
    const task = RESEARCH_TASKS[tool];
    if (!task) return bad(`${tool} is not a research tool.`);
    let question;
    try {
      args = await serpDevice(ws, tool, args);
      question = { ...task.question(args), ...(task.localised ? await market(ws, args) : {}) };
    } catch (error) {
      return bad(error.message);
    }
    const key = questionKey(tool, question);
    const envelope = (fetchedAt, stored) => ({
      evidence: task.evidence, question, stored, fetched_at: new Date(fetchedAt).toISOString(), source: SOURCE, ...(task.note ? { note: task.note } : {}),
    });
    if (tool === 'cvl_seo_serp' && args.serp_id != null) {
      const read = await serpById({ q, configured, serpTask, dfsCtx }, ws, key, String(args.serp_id));
      return read._status ? read : withThisSite(ws, tool, { ...envelope(read.hit.fetched_at, true), ...read.result });
    }
    if (args.refresh !== true) {
      const [hit] = await q(`select result, fetched_at from seo_research_results where workspace_id = $1 and tool = $2 and args_key = $3
                               and fetched_at >= $4::timestamptz`, [ws, tool, key, freshSince(tool)]);
      if (hit) return withThisSite(ws, tool, { ...envelope(hit.fetched_at, true), ...hit.result });
    }
    if (!configured) {
      return { _status: 503, error: 'not_configured', reason: 'The search-data provider is not configured here, so nothing was bought. Stored answers still read normally.' };
    }
    const refused = await gate(ws, task.reserve(question));
    if (refused) return refused;
    let bought;
    try {
      // CVL-446 #11: what a task may read of this site beside the provider (its own searches), never the provider's.
      const site = {
        searches: async () => (await q('select keyword from seo_keyword_page_map where workspace_id = $1', [ws])).map((r) => r.keyword),
        // CVL-853: the "People also ask" of the results pages this site stored in this market, and its own rank checks.
        storedQuestions: (m) => q(`select args->>'keyword' as keyword, result->'questions' as questions from seo_research_results
                                   where workspace_id = $1 and tool = 'cvl_seo_serp' and args->>'location_code' = $2 and args->>'language_code' = $3`,
        [ws, String(m.location_code), m.language_code]),
        ranks: async (keywords, location) => new Map((await q(
          `select distinct on (lower(keyword)) lower(keyword) as keyword, position, result_url, run_date::text as run_date from seo_rank_intents
            where workspace_id = $1 and location_code = $2 and lower(keyword) = any($3::text[]) and status in ('ranked', 'not_seen')
            order by lower(keyword), run_date desc, observed_at desc nulls last`, [ws, location, keywords]))
          .map((r) => [r.keyword, { position: r.position ?? null, url: r.result_url ?? null, checked_on: r.run_date }])),
      };
      bought = await task.buy(dfsCtx, question, site, { serpTask, liveSerp, post: postWithRetry, labsLocale });
    } catch (error) {
      const charged = error instanceof DataForSeoError ? error.envelope?.costUsd : null;
      if (isNum(charged) && charged > 0) await meter(ws, charged);
      return failure(error, `the ${tool.replace(/^cvl_seo_/, '').replace(/_/g, ' ')} lookup`);
    }
    await meter(ws, bought.costUsd);
    if (bought.unreadable) {
      return { _status: 502, error: 'unreadable', reason: bought.reason ?? 'The provider answered without the headline counts, so nothing was stored. The spend was metered.' };
    }
    const [row] = await q(
      `insert into seo_research_results (workspace_id, tool, args_key, args, result, cost_usd, fetched_at)
       values ($1, $2, $3, $4::jsonb, $5::jsonb, $6, now())
       on conflict (workspace_id, tool, args_key) do update
         set args = excluded.args, result = excluded.result, cost_usd = excluded.cost_usd, fetched_at = excluded.fetched_at
       returning fetched_at`,
      [ws, tool, key, JSON.stringify(question), JSON.stringify(bought.answer), isNum(bought.costUsd) ? bought.costUsd : 0]);
    return withThisSite(ws, tool, { ...envelope(row?.fetched_at ?? Date.now(), false), ...bought.answer });
  }

  const withThisSite = (ws, tool, stored) => (tool === 'cvl_seo_serp' ? serpThisSite(q, ws, stored) : stored);

  /**
   * Backlog #90 — what `run` would do, buying nothing: whether a stored answer
   * would be read (free) and the gate's own worst case for a purchase. Answers
   * `{ stored, usd_max }`, or the same `{ _status, error, reason }` as `run`.
   */
  async function estimate(ws, tool, args = {}) {
    const task = RESEARCH_TASKS[tool];
    if (!task) return bad(`${tool} is not a research tool.`);
    let question;
    try {
      // CVL-446 #8: the device the run would use, so a dry run reads the same stored answer.
      args = await serpDevice(ws, tool, args);
      question = { ...task.question(args), ...(task.localised ? await market(ws, args) : {}) };
    } catch (error) {
      return bad(error.message);
    }
    const [hit] = args.refresh === true ? [] : await q(
      `select 1 from seo_research_results where workspace_id = $1 and tool = $2 and args_key = $3 and fetched_at >= $4::timestamptz`,
      [ws, tool, questionKey(tool, question), freshSince(tool)]);
    return { stored: Boolean(hit), usd_max: task.reserve(question) };
  }

  return { run: (ws, tool, args) => withPlatformHolds(pool, () => run(ws, tool, args)), estimate, configured };
}
