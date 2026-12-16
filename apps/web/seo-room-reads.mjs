// SEO room rebuild (PRD 2026-10-07) — the room's reads. Every read is served
// from stored rows: NO GET here calls the provider or a model (PRD "no paid
// call on GET"; pinned by tests/seo-room-reads.test.ts). One function per read,
// taking `{ query }` (pg pool or driver) so the room server and the MCP/REST
// tools answer from the same code with the same shapes.
//
// Every list is cursor-paginated (page size 50). Every response that depends
// on paid data carries `refreshedAt` and `waitingForCap`.

import { boughtMetrics, carryDaily, figuresFor, PROVIDER_INTENT, missDepths, rankRowsFor } from './seo-rank-carry.mjs';
import { nextRankCheck } from './src/dashboard/seo/room/markets.js';
import { RIVAL_HIDDEN_REASONS } from './seo-flow-relevant.mjs'; import { ADDED_NOT_SEEN } from './seo-flow-competitors.mjs'; import { readCompetitorCompare as compareCompetitors } from './seo-room-compare.mjs';
import { failureNote, MAX_PAGES, MIN_AGREE, titlesOnly } from './seo-flow-brief.mjs'; import { publicFailure, withoutFailure } from './seo-brief-failure.mjs'; // CVL-790
import { pageGscFor } from './seo-page-gsc.mjs'; import { isGscRefused } from '../../packages/db/src/gsc-refused.mjs'; // CVL-1019
import { usualBriefMinutes } from './seo-usual-time.mjs'; // CVL-482 1.11
import { completedDrafts } from './seo-drafts-completed.mjs'; import { HEADING_ONLY } from './seo-flow-keywords.mjs'; // CVL-532
import { stageOf } from './seo-brief-stages.mjs'; import { gscCoverage, workedFor } from './seo-brief-live.mjs'; // CVL-482 3.4
import { siteFields } from './seo-serp-site.mjs'; /* CVL-621 */ import { flowFacts } from './seo-room-flow-facts.mjs'; // CVL-532

export const PAGE = 50;

const enc = (n) => Buffer.from(String(n)).toString('base64url');
export function decodeCursor(c) {
  const n = Number(Buffer.from(String(c ?? ''), 'base64url').toString());
  return Number.isInteger(n) && n >= 0 && n < 100000 ? n : 0;
}
const page = (rows, offset) => ({ rows: rows.slice(0, PAGE), next: rows.length > PAGE ? enc(offset + PAGE) : null });

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const q = async (db, sql, params) => rowsOf(await db.query(sql, params));

/** The market a read is about: `market` (location code, or a full market key) if given, else the primary rank market, else any stored market. */
export async function marketOf(db, ws, market) {
  // Touch-ups #8: the room's `market` is the full key ("2784-en-desktop"); these reads key by country.
  const m = Number(String(market ?? '').split('-')[0]);
  if (Number.isInteger(m) && m > 0) return m;
  const r = await q(db,
    `select location_code from seo_rank_targets where workspace_id = $1
      order by is_primary desc, location_code limit 1`, [ws]);
  if (r[0]) return Number(r[0].location_code);
  const k = await q(db, `select location_code from seo_keyword_page_map where workspace_id = $1 limit 1`, [ws]);
  return k[0] ? Number(k[0].location_code) : 0;
}

/** refreshedAt (newest search-data row) + waitingForCap (latest chain run). */
export async function freshness(db, ws, market) {
  const r = await q(db,
    `select (select max(fetched_at) from seo_keyword_enrichment where workspace_id = $1 and location_code = $2) as refreshed,
            (select status from seo_flow_runs where workspace_id = $1 and status <> 'waiting' order by created_at desc limit 1) as run`, [ws, market]);
  return { refreshedAt: r[0]?.refreshed ?? null, waitingForCap: r[0]?.run === 'waiting-for-cap' };
}

export const FLOW_STEPS = ['crawl', 'enrich', 'competitors', 'opportunities', 'briefs'];

/** GET /seo/flow — the chain's per-step status with counts. */
export async function readFlow(db, ws) {
  const run = (await q(db,
    `select id, crawl_id, status, steps, created_at, updated_at from seo_flow_runs
      where workspace_id = $1 and status <> 'waiting' order by created_at desc limit 1`, [ws]))[0] ?? null; // CVL-388 S3: a waiting crawl shows once it is queued
  const market = await marketOf(db, ws);
  const c = (await q(db,
    `select
       (select count(*)::int from seo_keyword_page_map where workspace_id = $1 and location_code = $2) as keywords,
       (select count(*)::int from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and money) as money,
       (select count(*)::int from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and tracked) as tracked,
       (select count(*)::int from seo_competitor_scores where workspace_id = $1 and location_code = $2 and lane = 'business' and qualifies) as found,
       (select count(*)::int from seo_competitor_scores where workspace_id = $1 and location_code = $2 and used) as used,
       (select count(*)::int from seo_opportunities where workspace_id = $1 and location_code = $2 and dropped_at is null and coalesce(acted, '') <> 'off-target') as opportunities,
       (select count(*)::int from seo_briefs b where b.workspace_id = $1 and b.location_code = $2 and ${COMPLETE_BRIEF_SQL} and coalesce(b.relevance ->> 'offTarget', 'false') <> 'true') as ready,
       (select count(*)::int from seo_briefs b where b.workspace_id = $1 and b.location_code = $2 and (b.status in ('queued', 'crawling') or (b.status = 'ready' and b.suggestions_status = 'pending'))) as running,
       (select json_build_object('id', id, 'taskId', task_id, 'status', status, 'pages', coalesce((summary->>'documents')::int, (summary->>'rows')::int, 0),
               'reason', coalesce(summary->>'reason', summary->'run'->>'error'), 'finishedAt', finished_at, 'startedAt', started_at)
          from seo_audit_runs where workspace_id = $1 and source <> 'list' order by started_at desc nulls last limit 1) as crawl,
       (select count(*)::int from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and 'gsc' = any(sources)) as gsc_rows,
       (select max(gsc_date)::text from seo_keyword_page_map where workspace_id = $1 and location_code = $2) as gsc_to,
       exists (select 1 from connections where workspace_id = $1 and provider = 'google_search_console') as gsc_connected`,
    [ws, market]))[0] ?? {};
  // Backlog 58: the spider's run id for the crawl this chain ran from, the run_id the site readings name.
  const flowCrawl = run?.crawl_id
    ? (await q(db, `select task_id from seo_audit_runs where workspace_id = $1 and id::text = $2`, [ws, String(run.crawl_id)]))[0] ?? null
    : null;
  const steps = run?.steps ?? {};
  const counts = {
    crawl: { pages: c.crawl?.pages ?? 0 },
    enrich: { keywords: c.keywords ?? 0, tracked: c.tracked ?? 0, money: c.money ?? 0 },
    competitors: { found: c.found ?? 0, used: c.used ?? 0 },
    opportunities: { total: c.opportunities ?? 0 },
    briefs: { ready: c.ready ?? 0, running: c.running ?? 0 },
  };
  const crawlStatus = c.crawl ? (c.crawl.status === 'done' ? 'done' : c.crawl.status === 'failed' ? 'failed' : 'running') : 'not-started';
  return {
    crawlId: run?.crawl_id ?? c.crawl?.id ?? null,
    crawlRunId: run?.crawl_id ? (flowCrawl?.task_id ?? null) : (c.crawl?.taskId ?? null),
    runStatus: run?.status ?? null,
    // Backlog 61: Search Console as its own reading — pulled, connected and waiting, or not connected.
    searchConsole: {
      status: (c.gsc_rows ?? 0) > 0 ? 'done' : c.gsc_connected ? 'waiting' : 'not-connected',
      keywords: c.gsc_rows ?? 0,
      dataThrough: c.gsc_to ?? null,
    },
    steps: FLOW_STEPS.map((step) => {
      const s = steps[step] ?? {};
      // Owner 2026-10-20 ("crawl done, pages 0"): crawl status, pages and time all come from the newest crawl.
      let status = step === 'crawl' && (c.crawl || !s.status) ? crawlStatus : s.status ?? 'not-started';
      // Backlog 67: a brief still being made means the step is not done yet.
      if (step === 'briefs' && status === 'done' && (c.running ?? 0) > 0) status = 'running';
      const reason = s.reason ?? (step === 'crawl' && crawlStatus === 'failed' ? c.crawl?.reason ?? 'the crawler stopped' : null);
      return { step, status, reason, counts: counts[step], finishedAt: step === 'crawl' && c.crawl ? c.crawl.finishedAt ?? null : s.finishedAt ?? null };
    }),
    ...(await freshness(db, ws, market)),
    ...(await flowFacts(db, ws)),
  };
}

const KW_SORT = {
  volume: 'volume desc nulls last, keyword',
  keyword: 'keyword',
  difficulty: 'difficulty asc nulls last, keyword',
  position: 'position asc nulls last, keyword',
  gsc: 'gsc_impressions desc, keyword',
};

/** GET /seo/keywords?room=1 — the per-page keyword table. Filters: page, source, money, gap, q, intent; CVL-532: headings=1 page headings only, 0 none. */
export async function readKeywords(db, ws, p = {}) {
  const market = await marketOf(db, ws, p.market);
  const where = ['workspace_id = $1', 'location_code = $2', ...(String(p.headings) === '1' ? [HEADING_ONLY] : String(p.headings) === '0' ? [`not ${HEADING_ONLY}`] : [])];
  const args = [ws, market];
  const add = (cond, v) => { args.push(v); where.push(cond.replace('?', `$${args.length}`)); };
  if (p.page) add('coalesce(page_override, page_url) = ?', String(p.page));
  if (p.source) add('? = any(sources)', String(p.source));
  if (p.money === '1' || p.money === true) where.push('money');
  if (p.money === '0' || p.money === false) where.push('not money');
  if (p.gap === '1') where.push('gap_query is not null');
  if (p.unmapped === '1') where.push('coalesce(page_override, page_url) is null');
  // Owner 2026-10-19 (Rankings): the Tracked tile filters to what Rankings checks.
  if (p.tracked === '1') where.push('tracked');
  if (p.intent) add('intent = ?', String(p.intent));
  if (p.q) add('keyword ilike ?', `%${String(p.q).replace(/[%_]/g, '')}%`);
  // Own keys only: `sort=constructor` must not reach the SQL as inherited text.
  const order = Object.hasOwn(KW_SORT, p.sort) ? KW_SORT[p.sort] : KW_SORT.volume;
  const offset = decodeCursor(p.cursor);
  const rows = await q(db,
    `select keyword, coalesce(page_override, page_url) as page_url, sources, money, brand, tracked, volume, difficulty, intent, intent_source, ${PROVIDER_INTENT},
            position, gsc_avg_position, gsc_impressions, gsc_clicks, gsc_date::text as gsc_date, gap_query, refreshed_at
       from seo_keyword_page_map where ${where.join(' and ')}
      order by ${order} limit ${PAGE + 1} offset ${offset}`, args);
  const tiles = (await q(db,
    `select count(*)::int as all, count(*) filter (where ${HEADING_ONLY})::int as headings, count(*) filter (where money)::int as money,
            count(*) filter (where coalesce(page_override, page_url) is null)::int as unmapped,
            count(*) filter (where gap_query is not null)::int as gaps,
            count(*) filter (where tracked)::int as tracked
       from seo_keyword_page_map where workspace_id = $1 and location_code = $2`, [ws, market]))[0] ?? {};
  // How often this market is checked, so the screen's words match it (item 5).
  const [checks] = await q(db, `select schedule from seo_rank_targets where workspace_id = $1 and location_code = $2 order by is_primary desc limit 1`, [ws, market]);
  const ranked = await rankRowsFor(db, ws, market, rows.filter((r) => r.tracked).map((r) => r.keyword)), boughtFor = await boughtMetrics(db, ws, market, rows.filter((r) => r.volume == null).map((r) => r.keyword));
  const first = [...ranked.values()].some((r) => r?.pending) ? await firstChecks(db, ws, market) : null, missDepth = await missDepths(db, ws, market, rows.filter((r) => !r.tracked && Number(r.position) >= 101).map((r) => r.keyword));
  return {
    market,
    schedule: checks?.schedule ?? null,
    tiles,
    ...page(rows.map((r) => ({
      keyword: r.keyword, pageUrl: r.page_url, sources: r.sources, money: r.money, brand: r.brand, tracked: r.tracked,
      ...figuresFor(r, boughtFor.get(r.keyword)), ...positionTile(ranked.get(r.keyword), r, first, missDepth),
      gscAvgPosition: r.gsc_avg_position == null ? null : Number(r.gsc_avg_position), gscImpressions: r.gsc_impressions,
      gscClicks: r.gsc_clicks, gscDate: r.gsc_date, gapQuery: r.gap_query, refreshedAt: r.refreshed_at,
    })), offset),
    ...(await freshness(db, ws, market)),
    gsc: await gscHealth(db, ws),
  };
}

/**
 * QA-053: Search Console's health is the connection's own state (the vault marks it needs_reauth on a
 * refused token) and the daily capture's last result, never how old the keyword map's dates are.
 */
export async function gscHealth(db, ws) {
  const r = (await q(db,
    `select c.status, c.asset_ref is not null as property, g.covered_through::text as covered_through, g.last_attempt_at, g.last_error
       from connections c
       left join gsc_capture_coverage g on g.workspace_id = c.workspace_id and g.search_type = 'web'
      where c.workspace_id = $1 and c.provider = 'google_search_console'
      order by (c.status = 'connected') desc limit 1`, [ws]))[0];
  if (!r) return null;
  // Review e: `property` — a Search Console property is chosen (nothing is read from Google until one is).
  return { status: r.status, property: Boolean(r.property), capturedThrough: r.covered_through ?? null, lastAttemptAt: r.last_attempt_at ?? null, captureFailed: r.last_error != null, captureRefused: isGscRefused(r.last_error) }; // CVL-1019: Google refused the connected account (Keywords says why and what to do)
}

/**
 * S1-1: a search's position field(s): a tracked search's reads as Rankings (with from / checkedTo, or
 * past10 when only a top-10 check has missed it); otherwise the map's own position.
 */
function positionTile(rank, mapRow, first = null, missDepth = null) { // CVL-399 #10f: notFoundInTop beside the map's 101
  if (!rank) return { position: mapRow?.position ?? null, ...(missDepth?.has(mapRow?.keyword) ? { notFoundInTop: missDepth.get(mapRow.keyword) } : {}) };
  // Owner 2026-10-19: never a bare "waiting": the row says it is being checked now, or when its first check runs.
  if (rank.pending) {
    const checking = first?.checking?.has(String(mapRow?.keyword ?? '').toLowerCase()) ?? false;
    return { position: null, pending: true, ...(checking ? { checking: true } : {}), ...(first?.nextCheckAt ? { nextCheckAt: first.nextCheckAt } : {}) };
  }
  return { position: rank.position, ...(rank.from ? { positionFrom: rank.from } : {}), ...(rank.checkedTo ? { checkedTo: rank.checkedTo } : {}),
    ...(rank.position == null && !rank.from ? { past10: true } : {}), ...(rank.notFoundInTop ? { notFoundInTop: rank.notFoundInTop } : {}), ...(rank.unconfirmed ? { unconfirmed: true } : {}) };
}

/**
 * Owner 2026-10-19 (Rankings): when a tracked search with no reading gets one. `checking` = the searches a
 * check sent in the last day has not read back yet (Check now, or the first check tracking starts);
 * `nextCheckAt` = the market's next scheduled check (markets.js nextRankCheck, the batch's own calendar).
 */
export async function firstChecks(db, ws, market) {
  const [t] = await q(db, `select schedule, language_code, device from seo_rank_targets where workspace_id = $1 and location_code = $2 order by is_primary desc limit 1`, [ws, market]);
  if (!t) return { nextCheckAt: null, checking: new Set() };
  const [ran] = await q(db, `select exists (select 1 from operator_runs where workspace_id = $1 and run_type = 'seo_rank_batch' and attempt > 0) as ran`, [ws]);
  const checking = new Set((await q(db,
    `select distinct lower(keyword) as keyword from seo_rank_intents
      where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4 and status = 'posted'
        and post_attempted_at > now() - interval '1 day'`, [ws, market, t.language_code, t.device])).map((r) => r.keyword));
  return { nextCheckAt: nextRankCheck({ schedule: t.schedule ?? 'weekly', siteRanBefore: Boolean(ran?.ran) }), checking };
}

/** GET /seo/keyword — one keyword's detail, all stored. */
export async function readKeyword(db, ws, p = {}) {
  const keyword = String(p.keyword ?? '').trim().toLowerCase();
  if (!keyword) return { keyword: null, reason: 'Name one search: ?keyword=…' };
  const market = await marketOf(db, ws, p.market);
  const [row] = await q(db,
    `select keyword, coalesce(page_override, page_url) as page_url, sources, money, tracked, volume, difficulty, intent, intent_source, ${PROVIDER_INTENT}, position,
            gsc_avg_position, gsc_impressions
       from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, market, keyword]);
  const ranked = await rankRowsFor(db, ws, market, [keyword]);
  const [enr] = await q(db, `select monthly from seo_keyword_enrichment where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, market, keyword]);
  const series = await q(db,
    `select lower(keyword) as keyword, run_date::text as run_date, depth, position, status from seo_rank_intents
      where workspace_id = $1 and location_code = $2 and lower(keyword) = $3 and run_date >= current_date - 104
        and status in ('ranked', 'not_seen') order by run_date`, [ws, market, keyword]);
  const rivals = await q(db,
    `select i.run_date::text as run_date, s.domain, s.position from seo_competitor_sightings s
       join seo_rank_intents i on i.workspace_id = s.workspace_id and i.tag = s.tag
       join seo_competitor_scores c on c.workspace_id = s.workspace_id and c.location_code = i.location_code and c.domain = s.domain and c.used
      where s.workspace_id = $1 and i.location_code = $2 and lower(i.keyword) = $3 and i.run_date >= current_date - 90 and s.position is not null
      order by i.run_date`, [ws, market, keyword]);
  const latest = (await q(db,
    `select page, run_date::text as run_date from seo_serp_checks where workspace_id = $1 and location_code = $2 and lower(keyword) = $3 and status = 'read'
      order by run_date desc limit 1`, [ws, market, keyword]))[0];
  // Blind eval 2026-10-13: with no rank check yet, the results page this site
  // already bought for the search (cvl_seo_serp, stored) is the top 10, labelled.
  const bought = latest ? null : (await q(db,
    `select result, fetched_at::text as fetched_at from seo_research_results
      where workspace_id = $1 and tool = 'cvl_seo_serp' and lower(args->>'keyword') = $2 and (args->>'location_code')::int = $3
      order by fetched_at desc limit 1`, [ws, keyword, market]))[0];
  const top10 = latest
    ? topTen(latest.page)
    : (bought?.result?.organic ?? []).filter((r) => r.position <= 10).map((r) => ({
      position: r.position, ...siteFields(r), title: r.title ?? null, description: r.description ?? null,
    }));
  const pool = await q(db,
    `select keyword, source, volume from seo_flow_keyword_pool where workspace_id = $1 and location_code = $2 and seed = $3
        and source in ('related', 'question') and btrim(keyword) <> '' order by volume desc nulls last limit 10`, [ws, market, keyword]); // CVL-446 #26: never an empty row
  const labels = top10.length ? await q(db, `select domain, lane from seo_competitor_scores where workspace_id = $1 and location_code = $2 and domain = any($3)`, [ws, market, top10.map((t) => t.domain)]) : [];
  const lane = Object.fromEntries(labels.map((l) => [l.domain, l.lane]));
  // Owner 2026-10-19 (keyword page): who ranks above and what they share that this page lacks (the stored content brief),
  // the page's own Search Console numbers, and an easier related search. Only stored data; nothing is bought.
  const [brief] = await q(db,
    `select id, top_urls, checklist, suggestions_status from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, market, keyword]);
  const plan = brief ? {
    briefId: brief.id, suggestionsStatus: brief.suggestions_status ?? null,
    above: (brief.top_urls ?? []).slice(0, 5).map((u) => ({ domain: u.domain ?? null, url: u.url ?? null, title: u.title ?? null, position: u.position ?? null })),
    // What most top pages agree on that this page does not have, most-agreed first: at most three things to do.
    todo: (brief.checklist ?? []).filter((c) => c && c.yours === false && Number(c.of) > 0 && Number(c.agree) * 2 > Number(c.of))
      .sort((a, b) => Number(b.agree) - Number(a.agree)).slice(0, 3).map((c) => ({ kind: c.kind, item: c.item, agree: Number(c.agree), of: Number(c.of) })),
  } : null;
  const { pageGsc, mappedPageGsc } = await pageGscFor(db, ws, row?.page_url);
  const relatedKeys = pool.filter((r) => r.source === 'related').map((r) => r.keyword);
  const [easier] = relatedKeys.length && row?.difficulty != null ? await q(db,
    `select keyword, difficulty, volume from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and keyword = any($3::text[])
        and difficulty is not null and difficulty < $4 order by difficulty, volume desc nulls last limit 1`, [ws, market, relatedKeys, row.difficulty]) : [];
  return {
    keyword, market,
    plan,
    pageGsc, mappedPageGsc,
    easier: easier ? { keyword: easier.keyword, difficulty: Number(easier.difficulty), volume: easier.volume ?? null } : null,
    relatedHard: relatedKeys.length > 0 && !easier,
    // The free single-search Check now needs the market's language and device.
    checkNow: row?.tracked ? ((await q(db, `select location_code, language_code, device from seo_rank_targets where workspace_id = $1 and location_code = $2 order by is_primary desc limit 1`, [ws, market]))[0] ?? null) : null,
    // S1-1: the position as Rankings reads it (seo-rank-carry.mjs rankRowOf), never the map's own copy.
    tiles: { ...figuresFor(row ?? {}, row?.volume == null ? (await boughtMetrics(db, ws, market, [keyword])).get(keyword) : undefined), ...positionTile(ranked.get(keyword), row, ranked.get(keyword)?.pending ? await firstChecks(db, ws, market) : null),
      gscAvgPosition: row?.gsc_avg_position == null ? null : Number(row.gsc_avg_position) },
    tracked: row?.tracked ?? false,
    mappedPage: row?.page_url ?? null,
    // CVL-388 S1: one reading a day, the weekly carried between deep checks (seo-rank-carry.mjs).
    positionSeries90d: carryDaily(series).filter((s) => s.date >= new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10))
      .map((s) => ({ date: s.date, position: s.status === 'ranked' ? s.position : null, ...(s.from ? { from: s.from } : {}) })),
    rivalSeries90d: rivals.map((r) => ({ date: r.run_date, domain: r.domain, position: r.position })),
    volumeByMonth: Array.isArray(enr?.monthly) ? enr.monthly.slice(-12) : [],
    top10: top10.map((t) => ({ ...t, label: lane[t.domain] ?? null })),
    top10Date: latest?.run_date ?? bought?.fetched_at?.slice(0, 10) ?? null,
    top10Source: latest ? 'rank_check' : bought ? 'research' : null,
    relatedPreview: pool.filter((r) => r.source === 'related').slice(0, 5).map((r) => ({ keyword: r.keyword, volume: r.volume ?? null })),
    questionsPreview: pool.filter((r) => r.source === 'question').slice(0, 5).map((r) => ({ keyword: r.keyword, volume: r.volume ?? null })),
    ...(await freshness(db, ws, market)),
  };
}

/** The organic top 10 of a stored SERP page: readSerpPage's shape (`position`, CVL-446 #8) or the provider's raw items. */
export function topTen(pageJson) {
  const rank = (i) => (i?.type === 'organic' ? i.rank_group : i?.type == null ? i?.position : null);
  return (pageJson?.items ?? pageJson?.result?.[0]?.items ?? (Array.isArray(pageJson) ? pageJson : []))
    .filter((i) => typeof rank(i) === 'number' && rank(i) <= 10)
    .sort((a, b) => rank(a) - rank(b))
    .map((i) => ({
      position: rank(i), ...siteFields(i), title: i.title ?? null, // CVL-621: by its site, never Google's redirect
      description: typeof i.description === 'string' ? i.description : null,
    }));
}

/** GET /seo/competitors?room=1 — one lane of scored competitors. */
export async function readCompetitors(db, ws, p = {}) {
  const market = await marketOf(db, ws, p.market);
  const lane = ['business', 'local', 'authority', 'directory'].includes(p.lane) ? p.lane : 'business';
  const rows = await q(db,
    `select s.domain, s.lane, s.score, s.shared_money, s.of_money, s.top3, s.avg_position, s.qualifies, s.used, s.state, s.reason, s.last_seen::text as last_seen,
            c.dismiss_until
       from seo_competitor_scores s left join seo_competitors c on c.workspace_id = s.workspace_id and c.domain = s.domain
      where s.workspace_id = $1 and s.location_code = $2 and s.lane = $3
        and ($4::boolean or s.reason is null or not (s.reason = any($5::text[])))
      order by s.score desc nulls last, s.shared_money desc, s.domain limit 200`, [ws, market, lane, p.hidden === '1' || p.hidden === true, RIVAL_HIDDEN_REASONS]);
  // S3c: rivals the judgement model found are not in the same business or not in this market (CVL-382), counted for "Show hidden (N)".
  const [hidden] = await q(db, `select count(*)::int as n from seo_competitor_scores where workspace_id = $1 and location_code = $2 and lane = $3 and reason = any($4::text[])`, [ws, market, lane, RIVAL_HIDDEN_REASONS]);
  const lanes = await q(db,
    `select lane, count(*)::int as n from seo_competitor_scores where workspace_id = $1 and location_code = $2 group by lane`, [ws, market]);
  const [money] = await q(db, `select count(*)::int as n from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and money`, [ws, market]);
  // CVL-482 1.10 (owner Q4): the header says when competitors were scored (the chain rewrites every row then), not refreshedAt.
  const [scored] = await q(db, `select max(scored_at) as at from seo_competitor_scores where workspace_id = $1 and location_code = $2`, [ws, market]);
  // CVL-482 1.4 (owner Q3, Q11): the account's one competitors pot, "N of M used across your sites" (pricing v2 only).
  const [pot] = process.env.CVL_PRICING_V2 === '1' ? await q(db, `select a.lim, a.used from workspaces w, public.cvl_account_allowances(w.billing_account_id) a where w.id = $1 and a.kind = 'competitors' and a.lim is not null`, [ws]).catch(() => []) : [];
  // CVL-482 3.3 (owner Q3): where the pot is used — this site's share, counted as the pot counts it (site, domain).
  const [here] = pot ? await q(db, `select count(distinct domain)::int as n from seo_competitor_scores where workspace_id = $1 and used`, [ws]) : [];
  const best = rows.reduce((m, r) => Math.max(m, r.shared_money), 0);
  return {
    market, lane,
    laneCounts: Object.fromEntries(lanes.map((l) => [l.lane, l.n])),
    hiddenUnrelated: hidden?.n ?? 0,
    basedOn: money?.n ?? 0,
    scoredAt: scored?.at ? new Date(scored.at).toISOString() : null,
    allowance: pot ? { limit: Number(pot.lim), used: Number(pot.used), here: here?.n ?? 0 } : null,
    nothingFound: rows.some((r) => r.qualifies) ? null
      : `No competitor met the evidence bar: needs 3 shared money keywords or 20% of yours, and at least 2, the best has ${best}`,
    rows: rows.map((r) => ({
      domain: r.domain, label: r.lane, score: r.score == null ? null : Number(r.score), sharedMoney: r.shared_money, ofMoney: r.of_money,
      top3: r.top3, avgPosition: r.avg_position == null ? null : Number(r.avg_position), qualifies: r.qualifies,
      state: r.state === 'none' ? (r.used ? 'auto' : 'none') : r.state, used: r.used, reason: r.reason, lastSeen: r.last_seen,
      dismissUntil: r.state === 'dismissed' ? r.dismiss_until : null, notSeen: r.reason === ADDED_NOT_SEEN, // CVL-482 1.5
    })),
    ...(await freshness(db, ws, market)),
  };
}

/** GET /seo/competitor-pages — competitor URLs ranking on our money keywords. */
export async function readCompetitorPages(db, ws, p = {}) {
  const market = await marketOf(db, ws, p.market);
  const offset = decodeCursor(p.cursor);
  const rows = await q(db,
    `select s.url, s.domain, count(distinct lower(i.keyword))::int as money_keywords, min(s.position)::int as best_position
       from seo_competitor_sightings s
       join seo_rank_intents i on i.workspace_id = s.workspace_id and i.tag = s.tag
       join seo_keyword_page_map k on k.workspace_id = s.workspace_id and k.location_code = i.location_code and k.keyword = lower(i.keyword) and k.money
       join seo_competitor_scores c on c.workspace_id = s.workspace_id and c.location_code = i.location_code and c.domain = s.domain and c.lane = 'business'
      where s.workspace_id = $1 and i.location_code = $2 and s.url is not null and s.position is not null and i.run_date >= current_date - 30
      group by s.url, s.domain order by money_keywords desc, best_position limit ${PAGE + 1} offset ${offset}`, [ws, market]);
  return { market, ...page(rows.map((r) => ({ url: r.url, domain: r.domain, moneyKeywords: r.money_keywords, bestPosition: r.best_position })), offset) };
}

/** GET /seo/competitor-compare — you vs the competitors in use (seo-room-compare.mjs; CVL-482 1.6: Domains' own source). */
export async function readCompetitorCompare(db, ws, p = {}) {
  return compareCompetitors(db, ws, await marketOf(db, ws, p.market));
}

const OPP_SORT = { priority: 'priority desc nulls last, impressions desc, keyword', keyword: 'keyword', volume: 'volume desc nulls last, keyword' };

/** GET /seo/opportunities — the to-do list. */
export async function readOpportunities(db, ws, p = {}) {
  const market = await marketOf(db, ws, p.market);
  const where = ['o.workspace_id = $1', 'o.location_code = $2'];
  const args = [ws, market];
  if (['improve', 'create', 'track'].includes(p.action)) { args.push(p.action); where.push(`o.action = $${args.length}`); }
  if (p.brief === 'ready') where.push(COMPLETE_BRIEF_SQL);
  // Touch-ups #9: a create page judged off target (seo-flow-brief-extras) has left the list.
  where.push(`coalesce(o.acted, '') <> 'off-target'`, 'o.dropped_at is null'); // CVL-446 B1: a dropped search is hidden
  const offset = decodeCursor(p.cursor);
  const rows = await q(db,
    `select o.keyword, o.page_url, o.action, o.kind, o.priority, o.volume, o.difficulty, o.position, o.impressions, o.reason, o.evidence_date::text as evidence_date,
            o.acted, b.id as brief_id, b.status as brief_status, b.suggestions_status as brief_suggestions, (b.suggestions->>'fillIns')::int as brief_fill_ins, b.opened_at
       from seo_opportunities o left join seo_briefs b on b.workspace_id = o.workspace_id and b.location_code = o.location_code and b.keyword = o.keyword
      where ${where.join(' and ')} order by ${Object.hasOwn(OPP_SORT, p.sort) ? OPP_SORT[p.sort] : OPP_SORT.priority} limit ${PAGE + 1} offset ${offset}`, args);
  const [counts] = await q(db,
    `select count(*)::int as total, count(*) filter (where action = 'improve')::int as improve, count(*) filter (where action = 'create')::int as "create",
            count(*) filter (where action = 'track')::int as track,
            (select count(*)::int from seo_briefs b where b.workspace_id = $1 and b.location_code = $2 and ${COMPLETE_BRIEF_SQL}
                and coalesce(b.relevance ->> 'offTarget', 'false') <> 'true') as ready,
            (select count(*)::int from seo_briefs b where b.workspace_id = $1 and b.location_code = $2
                and (b.status in ('queued', 'crawling') or (b.status = 'ready' and b.suggestions_status = 'pending'))) as preparing
       from seo_opportunities where workspace_id = $1 and location_code = $2 and dropped_at is null and coalesce(acted, '') <> 'off-target'`, [ws, market]);
  // Priority as five dots for the screen; the stored number travels too.
  const top = Number(rows[0]?.priority ?? 0) || 1;
  return {
    market, counts: counts ?? {},
    ...page(rows.map((r) => ({
      keyword: r.keyword, pageUrl: r.page_url, action: r.action, kind: r.kind, priority: r.priority == null ? null : Number(r.priority),
      dots: r.priority == null ? 1 : Math.max(1, Math.min(5, Math.ceil((Number(r.priority) / top) * 5))),
      volume: r.volume ?? null, difficulty: r.difficulty ?? null, position: r.position == null ? null : Number(r.position),
      impressions: r.impressions, reason: r.reason, evidenceDate: r.evidence_date, acted: r.acted,
      briefId: r.brief_id ?? null, briefStatus: r.brief_status ?? null, briefState: briefState(r.brief_status, r.brief_suggestions, r.brief_fill_ins), briefOpened: Boolean(r.opened_at),
    })), offset),
    ...(await freshness(db, ws, market)),
  };
}

/**
 * S1b (2026-10-15): one state per brief for every list, screen, MCP and API answer —
 * complete (ready, suggestions written) · preparing · retry (ours failed) · thin (too few pages read).
 * Lists show only complete ones; nothing empty is offered as a plan.
 * CVL-544: a written brief with [Fill in: …] gaps left (`fillIns`, when the caller read them) is needs_facts, never
 * complete: the owner has facts to add before it is a page.
 */
export function briefState(status, suggestions, fillIns = 0) {
  if (!status) return null;
  if (status === 'ready' && suggestions === 'ready') return Number(fillIns) > 0 ? 'needs_facts' : 'complete';
  if (status === 'queued' || status === 'crawling' || (status === 'ready' && (suggestions ?? 'pending') === 'pending')) return 'preparing';
  if (status === 'not-enough-evidence') return 'thin';
  return 'retry';
}
const reading = (b) => b.status === 'queued' || b.status === 'crawling'; /* CVL-789: a page is pending only while its brief is still being read */ export const COMPLETE_BRIEF_SQL = `b.status = 'ready' and b.suggestions_status = 'ready' and b.done_at is null`; // CVL-446: a done brief (its page shipped) is not counted ready

/** GET /seo/brief — one stored brief (never generated by a GET). */
export async function readBrief(db, ws, p = {}) {
  const keyword = String(p.keyword ?? '').trim().toLowerCase();
  if (!keyword) return { keyword: null, status: 'none', reason: 'Name one search: ?keyword=…' };
  const market = await marketOf(db, ws, p.market);
  const [b] = await q(db,
    `select id, keyword, page_url, top_urls, facts, checklist, groups, suggestions, suggestions_status, decisions, status, reason, generated_at, own_facts, relevance, free_build,
            ($4::uuid is not null and notified_at is null and $4::uuid = any(notify_requested_by)) as notify_viewer, (notified_at is null and $4::uuid = any(notify_email_requested_by)) as notify_email_viewer,
            exists (select 1 from email_prefs p where p.workspace_id = $1 and p.user_id = $4::uuid and p.category = 'ready_for_you' and not p.enabled) as email_off from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, market, keyword, viewerOf(p)]);
  if (!b) return { keyword, market, status: 'none', page: null, topUrls: [], checklist: [], groups: null, suggestions: null, generatedAt: null };
  const top = Array.isArray(b.top_urls) ? b.top_urls : [];
  // S1b: the brief is built from at most MAX_PAGES readable pages, out of up to 8 candidates.
  const okCount = Math.min(top.filter((t) => t.crawlStatus === 'ok').length, MAX_PAGES);
  // CVL-482 1.11: a brief still being made says how long this site's briefs usually take (null until 3 have).
  const making = briefState(b.status, b.suggestions_status) === 'preparing';
  const factsNeeded = Number(b.suggestions?.fillIns ?? 0) || 0; // CVL-544: the gaps the gate counted when it wrote them
  return {
    ...(making ? { usualMinutes: await usualBriefMinutes(db, ws) } : {}),
    briefId: b.id, keyword: b.keyword, market, page: b.page_url,
    topUrls: top.map((t) => ({ url: t.url, crawlStatus: t.crawlStatus })),
    evidence: { crawled: okCount, blocked: top.filter((t) => t.crawlStatus !== 'ok' && !(t.crawlStatus === 'pending' && reading(b))).length, pending: reading(b) ? top.filter((t) => t.crawlStatus === 'pending').length : 0, lowConfidence: b.status === 'ready' && okCount < MIN_AGREE },
    facts: b.facts, checklist: b.checklist, groups: b.groups, decisions: b.decisions,
    suggestions: withoutFailure(b.suggestions), suggestionsStatus: b.suggestions_status, suggestionsFailure: publicFailure(b.suggestions, b.suggestions_status, b.relevance, b.free_build === true), freeBuild: b.free_build === true, // CVL-626: the free rebuild counted none
    status: b.status, state: briefState(b.status, b.suggestions_status, factsNeeded), factsNeeded, reason: b.reason, generatedAt: b.generated_at,
    // Touch-ups #9: one plain failure line, pages read of pages listed, the relevance verdict,
    // and — when too few pages were read — the titles-only comparison "Use page titles only" shows.
    failures: failureNote(top), read: { read: okCount, of: top.length },
    relevance: b.relevance ? (({ serpTask: _task, serpDeep: _deep, ...r }) => r)(b.relevance) : null, // CVL-788/813: the vendor tasks the brief waits on stay server side
    titlesOnly: b.status === 'not-enough-evidence' ? titlesOnly({
      keyword: b.keyword,
      titles: [...(Array.isArray(b.facts) ? b.facts : []).map((f) => f?.title), ...top.filter((t) => t.crawlStatus !== 'ok').map((t) => t.title)],
      ownTitle: b.own_facts?.title ?? null,
    }) : null,
    // #7: whether THIS viewer pressed / ticked "Email me" (0414) and will be told (ids never leave); emailOff: Ready for you off.
    notifyViewer: Boolean(b.notify_viewer), notifyEmailViewer: Boolean(b.notify_email_viewer), emailOff: Boolean(b.email_off),
  };
}

/** #7: the verified viewer the room route puts on the params (seo-room-server.mjs), or null. */
const viewerOf = (p) => (typeof p.viewer === 'string' && /^[0-9a-f-]{36}$/i.test(p.viewer) ? p.viewer : null);

/** GET /seo/drafts */
export async function readDrafts(db, ws, p = {}) {
  const offset = decodeCursor(p.cursor);
  const args = [ws];
  let cond = '';
  if (['draft', 'ready', 'published'].includes(p.status)) { args.push(p.status); cond = ` and status = $2`; } else if (p.status === 'open') cond = ` and status <> 'published'`; // CVL-480 D32: the room's list
  if (p.id) {
    const [d] = await q(db, `select * from seo_drafts where workspace_id = $1 and id::text = $2`, [ws, String(p.id)]);
    // Draft-path A1: what the gate blanked or dropped in the brief's write, and why (suggestions.gate).
    const [g] = d?.source_kind === 'brief' ? await q(db,
      `select suggestions->'gate' as gate from seo_briefs where workspace_id = $1 and keyword = $2 order by generated_at desc nulls last limit 1`, [ws, d.source_ref]) : [];
    // CVL-482 3.4: the brief's stage (a fix draft has none); a published one with its Worked verdict once judged.
    const stage = d?.source_kind === 'brief' ? stageOf({ draft: d, worked: d.status === 'published' ? await workedFor((sql, x) => q(db, sql, x), ws, d, await gscCoverage((sql, x) => q(db, sql, x), ws)) : null }) : null;
    return d ? { draft: { gate: g?.gate ?? null, id: d.id, stage, kind: d.source_kind, sourceRef: d.source_ref, title: d.title, meta: d.meta, h1: d.h1, outline: d.outline, page: d.page_url, source: `${d.source_kind === 'brief' ? 'Brief' : 'Fix'}: ${d.source_ref}`, why: d.why, status: d.status, updatedAt: d.updated_at, body: d.body ?? [], faq: d.faq ?? [], publishedUrl: d.published_url ?? null, publishedAt: d.published_at ?? null, publishedVia: d.published_via ?? null,
      ownerEdited: d.owner_edited ?? [], recheck: d.recheck ?? null } } : { _status: 404, error: 'not found' }; // CVL-482 2.2 (deploy gate: 0473)
  }
  const rows = await q(db,
    `select id, title, page_url, source_kind, source_ref, status, updated_at, meta <> '' as has_meta, h1 <> '' as has_h1 from seo_drafts where workspace_id = $1${cond}
      order by updated_at desc, id desc limit ${PAGE + 1} offset ${offset}`, args); // CVL-463 (#34): ties by id, so offsets never skip or repeat
  const [n] = await q(db, `select count(*) filter (where status = 'draft')::int as draft from seo_drafts where workspace_id = $1`, [ws]);
  return {
    badge: n?.draft ?? 0,
    // CVL-482 3.4: each brief draft's stage (Writing, Ready to publish, Live; Worked is judged on the draft by id).
    ...page(rows.map((r) => ({ id: r.id, title: r.title, page: r.page_url, source: `${r.source_kind === 'brief' ? 'Brief' : 'Fix'}: ${r.source_ref}`, status: r.status, updatedAt: r.updated_at, kind: r.source_kind, sourceRef: r.source_ref, stage: r.source_kind === 'brief' ? stageOf({ draft: r }) : null, fields: ['meta', 'h1'].filter((f) => r[`has_${f}`]) })), offset),
    ...(p.status === 'open' ? await completedDrafts((sql, a) => q(db, sql, a), ws).then((c) => ({ completed: c.items, completedTotal: c.total })) : {}),
  };
}
