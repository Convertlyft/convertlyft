// SEO room rebuild (PRD 2026-10-07) — Dashboard, Rank tracking, agency matrix
// and the room's own state (switch, wizard, badges). Stored rows only.
import { effectiveSeverity, issuesWithTypes, severityCounts, topIssueOf } from './src/dashboard/seo/issue-severity.js';
import { marketOf, freshness, decodeCursor, PAGE } from './seo-room-reads.mjs';
import { rankRoomStates } from './seo-rank-room-states.mjs';
import { carryDaily, deltaOf, pos, rankPairs, rankRowOf } from './seo-rank-carry.mjs';
import { parseMarketKey } from './src/dashboard/seo/room/markets.js';
import { getLanguageLabel, getLocationLabel } from './src/dashboard/seo/locations.js';
import { MAX_KEYWORDS_PER_MARKET } from './rank-market-quote.mjs';
import { CRAWL_DEFAULT } from './seo-crawl-defaults.mjs';
import { roomTitle } from './seo-room-findings.mjs'; // pp1012: one name for an issue, as the room says it
import { auditTruth, isFullCrawl } from './seo-full-crawl.mjs'; // CVL-388 S3
import { EXPECTED_NOINDEX, issueTypesFor, pageMarks } from './seo-audit-issue-types.mjs';
import { countPct } from './count-compare.mjs';
import { readRankExtras } from './seo-rank-extras.mjs'; // CVL-388 S25
import { ADDED_NOT_SEEN } from './seo-flow-competitors.mjs'; // CVL-482 1.5
import { monthlyKeywords } from './seo-rank-monthly.mjs'; // CVL-482 1.13
import { usualCheckMinutes } from './seo-usual-time.mjs'; // CVL-482 1.11
import { yourTurnCount } from './seo-briefs-list.mjs'; // CVL-482 3.4
import { lastCrawlOf, marksOf, onPurposeOf, readAuditLine, readSetupFacts } from './seo-room-audit-line.mjs'; // CVL-500 B
import { YOUR_TURN } from './seo-brief-stages.mjs';
import { PACK_SQL, SEO_REPORTS_FLAG } from './seo-reports.mjs'; // CVL-872: the pack Buy more pages checks out

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const q = async (db, sql, params) => rowsOf(await db.query(sql, params));
const one = async (db, sql, params) => (await q(db, sql, params))[0] ?? null;

export const BANDS = [['b1_3', 1, 3], ['b4_10', 4, 10], ['b11_50', 11, 50], ['b51_100', 51, 100]];
export function bandOf(position) {
  if (position == null) return 'out';
  return BANDS.find(([, a, b]) => position >= a && position <= b)?.[0] ?? 'out';
}
const FEATURES = { local_pack: 'Local', people_also_ask: 'PAA', featured_snippet: 'Snippet', video: 'Video', images: 'Images', knowledge_graph: 'Knowledge', shopping: 'Shopping', top_stories: 'News', ai_overview: 'AI overview' };

/** Latest position per tracked keyword, and the one ~28 days before it, with the check tag.
 *  `m` (touch-ups #8) narrows to one market's language and device when given. */
/** GET /seo/dashboard */
export async function readDashboard(db, ws, p = {}, opts = {}) {
  const loc = await marketOf(db, ws, p.market);
  const audits = await q(db, `select id, task_id, provider, (pages is null) as rows_elsewhere, status, source, summary, finished_at, started_at
                                 from seo_audit_runs where workspace_id = $1 order by started_at desc limit 5`, [ws]);
  // CVL-388 S3: the site's health comes from the last full crawl (not a list re-check or a 0-page run).
  const done = audits.filter((a) => isFullCrawl(a) && !(a.summary?.run?.config?.listUrls?.length));
  // pp972: the same truth as Site audit (trueRun), and what a later list re-check no longer finds is gone.
  const [full, prev] = done;
  const cur = full ? auditTruth(full, audits.find((a) => a.source === 'list' && a.status === 'done' && a.started_at > full.started_at) ?? null) : full;
  // pp972 R1b: a noindex on pages where it is expected (checkout, account) is not an issue, as Site audit
  // says (issue-types). The crawler down: the stored counts, as Site audit shows before its types arrive.
  const marked = await pageMarks({ query: async (sql, params) => ({ rows: await q(db, sql, params) }) }, ws);
  const typedOf = async (a, run) => {
    const issues = auditTruth(a)?.summary?.issues ?? []; // idempotent on cur; makes prev honest too
    const ids = [...new Set(issues.map((i) => i.issueId).filter((id) => EXPECTED_NOINDEX.issues.includes(id) || marked.has(id)))]; // CVL-398: page marks too
    if (!ids.length) return issuesWithTypes(issues, null);
    // CVL-461 S29: the room's own flag reader (seo-room-server passes it), so the pre-mark counts as on Site audit.
    const types = await issueTypesFor({ query: async (sql, params) => ({ rows: await q(db, sql, params) }) }, process.env, ws, run, ids,
      opts.isFlagOn ? { isFlagOn: (_pool, name) => opts.isFlagOn(db, name) } : {}).catch(() => null);
    return issuesWithTypes(issues, types ? Object.fromEntries(types.issues.map((t) => [t.issueId, t])) : null);
  };
  const curIssues = cur ? await typedOf(cur, full) : [];
  const prevIssues = prev ? await typedOf(prev, prev) : [];
  const counts = severityCounts(curIssues);
  const health = cur ? { pages: Number(cur.summary?.documents ?? 0), errors: counts.error, warnings: counts.warning, finishedAt: cur.finished_at } : null;
  const topIssue = cur ? topIssueOf(curIssues.filter((i) => i.shown > 0)) : null;
  const gsc = await q(db,
    `select day::text as day, sum(clicks)::int as clicks, sum(impressions)::int as impressions from gsc_page_day
      where workspace_id = $1 and search_type = 'web' and day > (select max(day) from gsc_page_day where workspace_id = $1) - 56
      group by 1 order by 1`, [ws]);
  const last = gsc.slice(-28);
  const before = gsc.slice(-56, -28);
  const sum = (a, k) => a.reduce((s, r) => s + r[k], 0);
  const target = await one(db, `select keywords from seo_rank_targets where workspace_id = $1 and location_code = $2 order by is_primary desc limit 1`, [ws, loc]);
  const pairs = await rankPairs(db, ws, loc, target?.keywords ?? []);
  const bands = { b1_3: 0, b4_10: 0, b11_50: 0, b51_100: 0, past10: 0, out: 0 };
  for (const r of pairs) bands[r.beyond10 ? 'past10' : bandOf(pos(r.status, r.position))]++;
  const moves = pairs.map((r) => ({ keyword: r.keyword, from: r.prev_status ? pos(r.prev_status, r.prev_position) : null, to: pos(r.status, r.position), delta: deltaOf(r) }))
    .filter((m) => m.delta);
  const kw = await one(db, `select count(*)::int as n, count(*) filter (where money)::int as money from seo_keyword_page_map where workspace_id = $1 and location_code = $2`, [ws, loc]);
  const briefs = await q(db,
    `select b.id, b.keyword, coalesce(o.page_url, b.page_url) as page_url, o.action from seo_briefs b
       left join seo_opportunities o on o.workspace_id = b.workspace_id and o.location_code = b.location_code and o.keyword = b.keyword
      where b.workspace_id = $1 and b.location_code = $2 and b.status = 'ready' and b.suggestions_status = 'ready' and coalesce(b.relevance ->> 'offTarget', 'false') <> 'true'
        and b.done_at is null and coalesce(o.acted, '') not in ('done', 'off-target') -- CVL-446: shipped pages leave the top five; CVL-992: so does Not for us
      order by o.priority desc nulls last limit 5`, [ws, loc]);
  return {
    market: loc,
    tiles: {
      health, crawlStatus: audits[0]?.status ?? null,
      gscClicks: gsc.length ? sum(last, 'clicks') : null, keywords: kw?.n ?? 0, money: kw?.money ?? 0, bands,
      // Rankings bug 2 (2026-10-19): tracked = the searches the market tracks, not only the ones already read.
      tracked: (target?.keywords ?? []).length, checked: pairs.length,
    },
    deltas: {
      health: cur && prev ? (() => { const was = severityCounts(prevIssues); return { errors: counts.error - was.error, warnings: counts.warning - was.warning }; })() : null,
      gscClicks: before.length ? sum(last, 'clicks') - sum(before, 'clicks') : null,
      // A count: its % only when both 28-day periods have at least COUNT_FLOOR clicks (count-compare.mjs).
      gscClicksPct: before.length ? countPct(sum(last, 'clicks'), sum(before, 'clicks')) : null,
      ranksUp: moves.filter((m) => m.delta > 0).length, ranksDown: moves.filter((m) => m.delta < 0).length,
    },
    period: last.length ? { from: last[0].day, to: last.at(-1).day, previousFrom: before[0]?.day ?? null, previousTo: before.at(-1)?.day ?? null } : null,
    gscSeries: { current: last.map((r) => ({ day: r.day, clicks: r.clicks, impressions: r.impressions })), previous: before.map((r) => ({ day: r.day, clicks: r.clicks, impressions: r.impressions })) },
    topBriefs: briefs.map((b) => ({ briefId: b.id, keyword: b.keyword, pageUrl: b.page_url, action: b.action ?? 'improve' })),
    rankMovement: moves.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 5),
    health: { errors: health?.errors ?? 0, warnings: health?.warnings ?? 0, topIssue: topIssue ? { title: roomTitle(topIssue.issueId, topIssue.proof) ?? topIssue.title, severity: effectiveSeverity(topIssue), pages: topIssue.shown ?? topIssue.pageCount ?? null } : null },
    ...(await freshness(db, ws, loc)),
  };
}

/**
 * What "Check now" offers: one market's tracked searches, read in the top 10. CVL-388 S2: it is
 * free to the account, once a day per search, so it carries no price. Null when there is nothing
 * to check, and the screen then offers no button.
 */
function checkNowQuote(t, loc) {
  const keywords = Math.min((t?.keywords ?? []).length, MAX_KEYWORDS_PER_MARKET);
  if (!t || keywords === 0) return null;
  return { locationCode: loc, languageCode: t.language_code, device: t.device, keywords, free: true };
}

/** CVL-482 3.2: the 5 rival columns. `cols` (comma-separated, from the URL) comes first, kept to tracked sites; the
 *  default order (pins, then by score) fills the rest. */
export const RIVAL_COLUMNS = 5;
export function rivalColumns(tracked, cols) {
  const asked = String(cols ?? '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  const out = [];
  for (const d of asked) { const r = tracked.find((x) => x.domain === d); if (r && !out.includes(r)) out.push(r); }
  for (const r of tracked) if (!out.includes(r)) out.push(r);
  return out.slice(0, RIVAL_COLUMNS);
}

/** GET /seo/rank?room=1 — tracked keywords, rivals from the SAME check, bands over time.
 *  `market` is a location code or the full key ("2784-en-desktop", touch-ups #8). */
export async function readRankRoom(db, ws, p = {}, opts = {}) {
  const loc = await marketOf(db, ws, p.market);
  const key = parseMarketKey(p.market);
  const t = await one(db,
    `select location_code, location_name, language_code, device, schedule, depth, keywords, is_primary, to_jsonb(t) ->> 'created_at' as created_at
       from seo_rank_targets t where workspace_id = $1 and location_code = $2
        and ($3::text is null or language_code = $3) and ($4::text is null or device = $4)
      order by is_primary desc limit 1`, [ws, loc, key?.languageCode ?? null, key?.device ?? p.device ?? null]);
  const ctx = await one(db, `select city from seo_site_context where workspace_id = $1`, [ws]);
  const keywords = t?.keywords ?? [];
  const pairs = await rankPairs(db, ws, loc, keywords, t);
  const lastCheck = pairs.reduce((m, r) => (!m || r.run_date > m ? r.run_date : m), null);
  // Touch-ups #10: the next check from the schedule's calendar, the first one too.
  const states = await rankRoomStates(db, ws, t, keywords, { lastCheck, now: opts.now ?? new Date() });
  const extra = (kw) => ({ neverFound: states.never.get(kw) ?? null, source: states.origin.get(kw)?.source ?? null, addedAt: states.origin.get(kw)?.addedAt ?? null });
  // CVL-482 1.5: pins first (Q3), so a site the owner just added is a column at once; notSeen = no check has seen it yet.
  // CVL-482 3.2 (owner Q3): at most 5 columns, pins first then the highest-scored automatic picks; `cols` (the URL's
  // swap) picks them instead, and the rest of the tracked list is listed below them (alsoTracked).
  const tracked = await q(db, `select domain, reason, state = 'pinned' as pinned from seo_competitor_scores where workspace_id = $1 and location_code = $2 and used and lane = 'business' order by state = 'pinned' desc, score desc nulls last, domain`, [ws, loc]);
  const usedRows = rivalColumns(tracked, p.cols);
  const used = usedRows.map((r) => r.domain);
  const [scored] = await q(db, `select max(scored_at) as at from seo_competitor_scores where workspace_id = $1 and location_code = $2 and lane = 'business'`, [ws, loc]);
  const tags = pairs.map((r) => r.tag);
  const rivals = tags.length && used.length
    ? await q(db, `select tag, domain, position, url from seo_competitor_sightings where workspace_id = $1 and tag = any($2) and domain = any($3)`, [ws, tags, used])
    : [];
  // CVL-482 1.10: how deep each check that stored the page's other sites read, so a rival it did not see is "beyond top 10"
  // or "not in top 100"; a check that stored none says nothing about rivals ("not read yet").
  const readTo = new Map(tags.length && used.length
    ? (await q(db, `select tag, max(depth)::int as depth from seo_competitor_sightings where workspace_id = $1 and tag = any($2) group by tag`, [ws, tags])).map((x) => [x.tag, x.depth])
    : []);
  const map = await q(db, `select keyword, volume, difficulty, gsc_avg_position, coalesce(page_override, page_url) as mapped_page from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and keyword = any($3::text[])`, [ws, loc, keywords.map((k) => String(k).toLowerCase())]);
  const mm = Object.fromEntries(map.map((m) => [m.keyword, m]));
  const days = p.period === '90d' ? 90 : p.period === 'all' ? 3650 : 30;
  const series = await q(db,
    // Read 14 days before the window too, so a weekly reading carries into its first days (S1).
    `select lower(keyword) as keyword, run_date::text as run_date, depth, status, position from seo_rank_intents where workspace_id = $1 and location_code = $2 and lower(keyword) = any($3::text[])
        and status in ('ranked', 'not_seen') and run_date >= current_date - $4::int - 14
        and ($5::text is null or language_code = $5) and ($6::text is null or device = $6) order by run_date`,
    [ws, loc, keywords.map((k) => k.toLowerCase()), days, t?.language_code ?? null, t?.device ?? null]);
  // CVL-388 S1: one reading per search per day, the weekly carried between deep checks (seo-rank-carry.mjs).
  const start = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const byDay = new Map();
  for (const s of carryDaily(series)) {
    if (s.date < start) continue;
    const b = byDay.get(s.date) ?? { date: s.date, b1_3: 0, b4_10: 0, b11_50: 0, b51_100: 0, past10: 0, out: 0 };
    b[s.status === 'past10' ? 'past10' : bandOf(pos(s.status, s.position))]++;
    byDay.set(s.date, b);
  }
  // CVL-388 S2: a check sent and not read back yet (Check now, or the nightly batch) shows on its row
  // until its position lands. Older than a day is a lost reading, not a running check.
  const running = new Map((await q(db,
    // The clock an owner reads is the site's report zone (0323), as every dashboard time; the API keeps the instant.
    `select lower(keyword) as keyword, min(post_attempted_at) as since,
            to_char(min(post_attempted_at) at time zone (select report_timezone from workspaces where id = $1), 'HH24:MI') as at
       from seo_rank_intents
      where workspace_id = $1 and location_code = $2 and lower(keyword) = any($3::text[]) and status = 'posted'
        and post_attempted_at > now() - interval '1 day' and ($4::text is null or language_code = $4) and ($5::text is null or device = $5)
      group by 1`, [ws, loc, keywords.map((k) => String(k).toLowerCase()), t?.language_code ?? null, t?.device ?? null]))
    .map((r) => [r.keyword, { since: new Date(r.since).toISOString(), at: r.at }]));
  const more = await readRankExtras(db, ws, keywords);
  // CVL-482 1.13 (owner Q16): a search two deep checks in a row missed is checked every 4 weeks until it shows up; its row says so.
  const monthly = t ? await monthlyKeywords(db, { workspaceId: ws, locationCode: t.location_code, languageCode: t.language_code, device: t.device, keywords }) : new Set();
  const offset = decodeCursor(p.cursor);
  const rows = pairs
    .map((r) => ({
      keyword: r.keyword, ...rankRowOf(r), url: r.result_url ?? null, checkedOn: r.run_date,
      volume: mm[r.keyword]?.volume ?? null, difficulty: mm[r.keyword]?.difficulty ?? null,
      gscAvgPosition: mm[r.keyword]?.gsc_avg_position == null ? null : Number(mm[r.keyword].gsc_avg_position),
      rivals: Object.fromEntries(used.map((d) => [d, rivals.find((x) => x.tag === r.tag && x.domain === d)?.position ?? null])),
      // CVL-482 3.2: the page that ranked at each rival position, so a press on the position opens it.
      rivalUrls: Object.fromEntries(rivals.filter((x) => x.tag === r.tag && x.position != null && x.url).map((x) => [x.domain, x.url])),
      ...(readTo.get(r.tag) ? { rivalsCheckedTo: readTo.get(r.tag) } : {}),
      landing: more.landingOf(r.result_url),
      // CVL-446 #12: the page this search is mapped to (Keywords), beside the page that ranked (url).
      mappedPage: mm[r.keyword]?.mapped_page ?? null,
      features: (r.serp_item_types ?? []).map((f) => FEATURES[f]).filter(Boolean),
      ...extra(r.keyword),
      ...(running.has(r.keyword) ? { checkingSince: running.get(r.keyword).since, checkingAt: running.get(r.keyword).at } : {}),
      ...(monthly.has(String(r.keyword).toLowerCase()) ? { monthly: true } : {}),
    }))
    .sort((a, b) => (a.position ?? 999) - (b.position ?? 999) || a.keyword.localeCompare(b.keyword));
  // Tracked but not checked yet: listed now as waiting for the first check.
  const checked = new Set(pairs.map((r) => r.keyword));
  for (const k of keywords) {
    const kw = String(k).toLowerCase();
    if (checked.has(kw)) continue;
    checked.add(kw);
    // Owner 2026-10-19: the time of its first check, or that it is being checked now (a check sent, not read back yet).
    rows.push({ keyword: kw, position: null, pending: true, nextCheckAt: states.next.nextCheckAt ?? null,
      ...(running.has(kw) ? { checking: true, checkingSince: running.get(kw).since, checkingAt: running.get(kw).at } : {}), delta: null, url: null, checkedOn: null, volume: mm[kw]?.volume ?? null, difficulty: mm[kw]?.difficulty ?? null,
      // CVL-446 #12: Search Console's average and the mapped page before the first check, as a checked row has them.
      gscAvgPosition: mm[kw]?.gsc_avg_position == null ? null : Number(mm[kw].gsc_avg_position), rivals: {}, landing: null, mappedPage: mm[kw]?.mapped_page ?? null, features: [], ...extra(kw) });
  }
  return {
    market: loc,
    // The checks behind these rows stored no rival position at all (they ran
    // before rivals were collected): the screen says when they arrive, never 0.
    rivalsPending: used.length > 0 && tags.length > 0 && rivals.length === 0,
    // CVL-904: the market as an owner reads it ("United States, English"), so an answer about it can say which.
    meta: { location: t?.location_name ?? null, locationCode: loc, languageCode: t?.language_code ?? null,
      marketName: t ? `${t.location_name ?? getLocationLabel(loc)}, ${getLanguageLabel(t.language_code)}` : null, city: ctx?.city ?? null, device: t?.device ?? null, schedule: t?.schedule ?? null, depth: t?.depth ?? null, lastCheck, ...states.next },
    // Checks from a market the site moved away from, labelled (touch-ups #10).
    earlier: states.earlier,
    // CVL-482 1.11: Check now's waiting card says how long this site's presses usually take (null until 3 have).
    checkNow: checkNowQuote(t, loc) ? { ...checkNowQuote(t, loc), usualMinutes: await usualCheckMinutes(db, ws) } : null,
    rivals: used,
    alsoTracked: tracked.filter((r) => !used.includes(r.domain)).map((r) => ({ domain: r.domain, pinned: r.pinned === true })),
    rivalsScoredAt: scored?.at ? new Date(scored.at).toISOString() : null,
    rivalsNotSeen: usedRows.filter((r) => r.reason === ADDED_NOT_SEEN).map((r) => r.domain),
    // S25: Search Console searches at 4–20 not tracked yet, money pages first (seo-rank-extras.mjs).
    suggestToTrack: more.suggestToTrack,
    searchConsoleWindow: more.searchConsoleWindow,
    bandsSeries: [...byDay.values()],
    checks: byDay.size,
    rows: rows.slice(offset, offset + PAGE),
    next: rows.length > offset + PAGE ? Buffer.from(String(offset + PAGE)).toString('base64url') : null,
    total: rows.length,
  };
}

/** GET /seo/agency-matrix — ONLY workspaces this user is a member of (enforced here, server-side). */
/**
 * `onlyWorkspaceId`: a token (personal or connected app) is bound to one
 * workspace, so its matrix covers that one and says so (`scope: 'workspace'`);
 * the signed-in room compares every workspace the person is in (2026-10-16).
 */
export async function readAgencyMatrix(db, userId, p = {}, { onlyWorkspaceId = null } = {}) {
  if (!userId) return { _status: 401, error: 'authentication required' };
  // Touch-ups #8: a full market key ("2840-en-mobile") names its country, as a bare code does.
  const loc = parseMarketKey(p.market)?.locationCode ?? null;
  const all = await q(db,
    `select w.id, w.name from workspaces w join workspace_members m on m.workspace_id = w.id
      where m.user_id = $1 and m.removed_at is null order by w.name`, [userId]);
  const sites = onlyWorkspaceId ? all.filter((s) => s.id === onlyWorkspaceId) : all;
  if (onlyWorkspaceId) {
    const only = await readAgencyRows(db, sites, loc);
    // No market asked for → no `market` key (the published schema says integer, never null).
    return { ...(loc == null ? {} : { market: loc }), scope: 'workspace', note: 'A token sees the one workspace it belongs to. Compare every workspace you are in from the signed-in SEO room.', sites: sites.map((s) => s.name), competitors: only };
  }
  if (sites.length < 2) return { sites: sites.map((s) => s.name), competitors: [] };
  return { market: loc, sites: sites.map((s) => s.name), competitors: await readAgencyRows(db, sites, loc) };
}

async function readAgencyRows(db, sites, loc) {
  if (sites.length === 0) return [];
  const rows = await q(db,
    `select s.workspace_id, s.domain, s.score from seo_competitor_scores s
      where s.workspace_id = any($1::uuid[]) and s.lane = 'business' and s.qualifies ${loc ? 'and s.location_code = $2' : ''}`,
    loc ? [sites.map((s) => s.id), loc] : [sites.map((s) => s.id)]);
  const name = Object.fromEntries(sites.map((s) => [s.id, s.name]));
  const by = new Map();
  for (const r of rows) {
    const e = by.get(r.domain) ?? { domain: r.domain, bySite: {} };
    e.bySite[name[r.workspace_id]] = r.score == null ? null : Number(r.score);
    by.set(r.domain, e);
  }
  return [...by.values()].sort((a, b) => Object.keys(b.bySite).length - Object.keys(a.bySite).length || a.domain.localeCompare(b.domain)).slice(0, 200);
}

/** CVL-872 (owner Q-872up2): the top-up pack Buy more pages checks out, at the account's pinned price version (what
 *  checkout requires: price-book-routes.ts). Null while seo_reports is off (checkout refuses packs then) or unread. */
async function packOf(db, ws, isFlagOn) {
  try {
    if (!isFlagOn || !(await isFlagOn(db, SEO_REPORTS_FLAG))) return null;
    const r = await one(db, PACK_SQL, [ws]);
    return r ? { priceVersion: Number(r.version) } : null;
  } catch { return null; }
}

/** GET /seo/room — the wizard, markets, context and the Content briefs badge. */
export async function readRoom(db, ws, p = {}, opts = {}) {
  const w = await one(db, `select site_url from workspaces where id = $1`, [ws]);
  // 0331: what is left of the plan's crawl pages this month (null = none on file). Before 0331 is applied: null.
  // 0353 (Pricing v2 V3): under the switch, the step's PRICING.pagesScanned (the same check as pricing-v2.ts pricingV2On).
  const v2 = globalThis.process?.env?.CVL_PRICING_V2 === '1';
  const left = await one(db, `select public.cvl_account_pages_left(billing_account_id, $2)::int as n from workspaces where id = $1`, [ws, v2]).catch(() => null);
  const c = await one(db, `select brand_terms, city, device, wizard_step, wizard_done_at, crawl_schedule, crawl_max_pages, crawl_sources from seo_site_context where workspace_id = $1`, [ws]);
  // QA-096: no saved schedule, an address and a past crawl = the sweep runs the default (dueCrawls), so the room says so.
  const crawled = !c?.crawl_schedule && String(w?.site_url ?? '').trim()
    ? await one(db, `select true as ok from seo_audit_runs where workspace_id = $1 limit 1`, [ws]) : null;
  const schedule = c?.crawl_schedule ?? (crawled?.ok ? CRAWL_DEFAULT.schedule : null);
  // CVL-500 A: the newest crawl of the site that ran or is running (not failed, not a list re-check, not a free scan —
  // as seo-audit-poll.mjs reads it), so setup's crawl step does not start a second one the same day (Wizard.jsx).
  const lastCrawl = await lastCrawlOf(db, ws);
  const markets = await q(db, `select location_code, location_name, language_code, device, is_primary, schedule from seo_rank_targets where workspace_id = $1 order by is_primary desc, location_code`, [ws]);
  // PT27: the site's type and how sure we are (site_types, packages/db/src/page-types/site-type.ts); never its inputs.
  const st = await one(db, `select type, status from site_types where workspace_id = $1`, [ws]);
  // S3d: issues the owner said are on purpose (0333); before 0333 is applied: none.
  const onPurpose = await onPurposeOf(db, ws);
  // CVL-398 (0459): the pages marked not a problem, by issue, so Site audit reads their page types first.
  const marks = await marksOf(db, ws);
  const notAProblemPages = Object.fromEntries([...marks].map(([id, urls]) => [id, [...urls].sort()]));
  const chainRan = c?.wizard_done_at ? null : await one(db, `select true as ok from seo_flow_runs where workspace_id = $1 and status = 'done' limit 1`, [ws]);
  // CVL-482 3.4 (owner Q10; review 4, 7): ONE badge, "your turn" only — the Content briefs list's To review + Ready to
  // publish items (after Later and Older) for the room's market (`market`, else the primary: marketOf, as the list
  // reads it), at most YOUR_TURN: the list's own count, from a count-only read (seo-briefs-list.mjs yourTurnCount).
  const loc = await marketOf(db, ws, p.market); // the room's market (`market`, else the primary): the badge's and the setup facts'
  const turn = markets.length ? await yourTurnCount((sql, params) => q(db, sql, params), ws, loc) : 0;
  // Pricing v2: the month's named allowances (0348) when the switch is on; null keeps today's credit prices.
  const allowances = process.env.CVL_PRICING_V2 === '1'
    ? Object.fromEntries((await q(db, `select a.kind, a.lim, a.used from workspaces w, public.cvl_account_allowances(w.billing_account_id) a where w.id = $1 and a.lim is not null`, [ws]).catch(() => []))
        .map((r) => [r.kind, { limit: Number(r.lim), used: Number(r.used), left: Math.max(0, Number(r.lim) - Number(r.used)) }]))
    : null;
  const pack = await packOf(db, ws, opts.isFlagOn);
  return {
    site: w?.site_url ?? null,
    pagesLeft: left?.n ?? null,
    pack,
    allowances,
    pricingV2: v2,
    onPurpose,
    notAProblemPages,
    // Setup is done once the owner finished the wizard OR the chain has run end
    // to end for the site — a configured room never nags "Set up SEO 0/5".
    wizard: { step: c?.wizard_step ?? 0, done: Boolean(c?.wizard_done_at) || Boolean(chainRan?.ok) },
    lastCrawl,
    context: { brandTerms: c?.brand_terms ?? [], city: c?.city ?? null, device: c?.device ?? null, crawlSchedule: schedule, crawlMaxPages: c?.crawl_max_pages ?? (schedule ? CRAWL_DEFAULT.maxPages : null), crawlSources: c?.crawl_sources ?? null },
    markets: markets.map((m) => ({ locationCode: m.location_code, name: m.location_name, languageCode: m.language_code, device: m.device, primary: m.is_primary, schedule: m.schedule })),
    badges: { opportunities: Math.min(turn, YOUR_TURN) },
    siteType: st ? { type: st.type ?? null, status: st.status } : null,
    // CVL-500 B: Site audit's counts, counts only (Home, What to do, setup and the Overview say them,
    // first-audit.js), and the work the wizard sets up as its own rows say it (SeoRoom.jsx routes on these and lastCrawl).
    audit: await readAuditLine(db, ws, { isFlagOn: opts.isFlagOn, onPurpose, marked: marks }),
    setup: await readSetupFacts(db, ws, loc),
  };
}
