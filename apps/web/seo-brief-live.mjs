// CVL-482 2.1 (rework of #1268 on top of #1461; owner Q5, Q6, Q12): a content brief after its page is published.
// ONE publish path: "I've published" on the brief is #1461's publishDraft on the brief's draft (via 'manual'), and the
// crawl's own publish stays seo-page-done.mjs publishShippedDrafts. On top of it:
//   Confirmed live  seo_drafts.confirmed_at (0474): the first crawl that read the published page with the draft's
//                   title AND H1 (liveMatch, #1461's one rule) — set by the crawl publish, or by tickPublishedBriefs.
//   Ticks           each crawl reads back the published pages (spiderPageFacts) and ticks every checklist item by the
//                   test that put it on the list (seenOnPage) into seo_brief_checks (0474).
//   Worked          read, never stored: Google's views, average position and clicks of the page, the 28 days after
//                   Confirmed live against the 28 before (gsc_page_day), judged by verdict() once the 28 days are
//                   whole. Before and after, never a cause.
//   Track           after publishing, a one-tap offer to track the brief's search (never automatic); at the plan's
//                   limit, the 3 tracked searches seen longest ago in the top 100 are offered to swap out.
// `q` is (sql, params) => rows.
import { seenOnPage } from './seo-flow-brief.mjs';
import { liveMatch, ownPageOf, publishDraft } from './seo-page-done.mjs';
import { pricingV2On, readAllowance } from './seo-allowances.mjs';

export const WORKED_DAYS = 28;
/** Published pages read back per crawl, at most: one crawl never turns into an unbounded run of page reads. */
export const TICKS_PER_CRAWL = 50;
/** Owner Q5: each signal counts only with enough data. */
export const ENOUGH = Object.freeze({ views: 100, positionViews: 20, positionMove: 3, clicks: 10 });
/** Views and clicks count as up or down only on a change of at least this share of the 28 days before; owner to
 *  confirm (CVL-482). Position keeps its ENOUGH.positionMove places. */
export const MIN_CHANGE = 0.2;
/** Owner Q12: how many tracked searches are offered to swap out at the limit. */
export const SWAP_OFFERED = 3;
/** track-keywords' answer to a swapOut with room to spare: a swap is only for the plan's limit, so nothing is stopped. */
export const SWAP_NOT_NEEDED = Object.freeze({ _status: 409, error: 'swap_not_needed', reason: 'There is room to track this search without stopping another, so nothing was changed. Track it on its own.' });

const day = (d) => new Date(d).toISOString().slice(0, 10);
const addDays = (d, n) => { const x = new Date(`${day(d)}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return day(x); };
const num = (v) => Number(v ?? 0) || 0;
/** Up or down only by at least `min` (a share of `x` when `share`); else flat. 1e-9 absorbs float noise (12.3 → 9.3). */
const move = (x, y, min, share) => {
  const d = y - x;
  return d !== 0 && Math.abs(d) >= (share ? x * min : min) - 1e-9 ? (d > 0 ? 'up' : 'down') : 'flat';
};

/**
 * Pure (owner Q5, CVL-482): before → after for the three signals, in order, and what they say together.
 *   views     usable with ≥100 in either window; up or down by ≥20% (MIN_CHANGE)
 *   position  usable with ≥20 views in each window; up or down by ≥3 places (a lower number is up)
 *   clicks    usable with ≥10 in both windows; up or down by ≥20% (MIN_CHANGE)
 * PRIORITY (owner Q15, 2026-10-25): views decide; when views are flat or too few, position decides; when that is too,
 * clicks decide — the first usable signal that moved is the verdict (up = worked, down = worse); else no_change,
 * with `waitingFor` the first signal that has too little data, or null when every signal has enough and none moved
 * (about the same). Every signal keeps its before and after, usable or not; `dir` is 'flat' below the minimum move;
 * `short` is 'few' when a signal has too little data.
 * @param {{ views: number, clicks: number, position: number | null }} before
 * @param {{ views: number, clicks: number, position: number | null }} after
 */
export function verdict(before, after) {
  const b = { views: num(before?.views), clicks: num(before?.clicks), position: before?.position ?? null };
  const a = { views: num(after?.views), clicks: num(after?.clicks), position: after?.position ?? null };
  const posSeen = b.position != null && a.position != null && b.views >= ENOUGH.positionViews && a.views >= ENOUGH.positionViews;
  const signals = [
    { key: 'views', before: b.views, after: a.views, usable: Math.max(b.views, a.views) >= ENOUGH.views, dir: move(b.views, a.views, MIN_CHANGE, true) },
    // a smaller position is a better one
    { key: 'position', before: b.position, after: a.position, usable: posSeen, dir: posSeen ? move(a.position, b.position, ENOUGH.positionMove, false) : 'flat' },
    { key: 'clicks', before: b.clicks, after: a.clicks, usable: b.clicks >= ENOUGH.clicks && a.clicks >= ENOUGH.clicks, dir: move(b.clicks, a.clicks, MIN_CHANGE, true) },
  ].map((s) => ({ ...s, short: s.usable ? null : 'few' }));
  // Owner Q15 (2026-10-25): a priority, not a vote. Views decide; when views are flat or too few, position decides;
  // when that is flat or too few, clicks decide. The first usable signal that moved names the verdict.
  const decides = signals.find((s) => s.usable && s.dir !== 'flat');
  const state = !decides ? 'no_change' : decides.dir === 'up' ? 'worked' : 'worse';
  const missing = signals.find((s) => !s.usable);
  const waitingFor = state !== 'no_change' || !missing ? null : missing.key === 'position' ? 'position_views' : missing.key;
  return { state, signals, waitingFor };
}

/** Search Console's clock: Google buckets its days by America/Los_Angeles (0175 tz_basis), never UTC. */
const GSC_TZ = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The Search Console day an instant falls on (YYYY-MM-DD, en-CA). */
export const gscDayOf = (t) => GSC_TZ.format(new Date(t));

/**
 * The two windows around Confirmed live, in Search Console days: the confirmation day `c` is the Pacific day of
 * confirmed_at, and counts on NEITHER side (the page changed during it): before = c−28 … c−1, after = c+1 … c+28.
 */
export function windowsOf(confirmedAt) {
  const c = gscDayOf(confirmedAt);
  return { day: c, beforeFrom: addDays(c, -WORKED_DAYS), beforeTo: addDays(c, -1), from: addDays(c, 1), to: addDays(c, WORKED_DAYS) };
}

/**
 * Pure: Worked for a page confirmed live on `confirmedAt`, with the days Search Console's capture covers for web
 * search (`coverage` = { from, through }, gsc_capture_coverage; a missing row inside it is a zero, outside it nothing
 * is known). no_search_console with no coverage at all; no_before while the coverage does not hold the whole 28 days
 * before (nothing to compare with, so never a verdict); measuring (daysLeft) until it holds the whole 28 days after.
 */
export function workedOf({ confirmedAt, coverage, before, after }) {
  if (!confirmedAt) return null;
  const w = windowsOf(confirmedAt);
  const { from, to } = w;
  if (!coverage?.through) return { state: 'no_search_console', from, to };
  if (!coverage.from || coverage.from > w.beforeFrom) return { state: 'no_before', from, to };
  if (coverage.through < to) return { state: 'measuring', daysLeft: Math.max(1, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${coverage.through}T00:00:00Z`)) / 86_400_000)), from, to };
  return { ...verdict(before, after), from, to };
}


/**
 * Once per request: the Search Console property with the newest covered day for web search, and the days it covers.
 * null with no coverage (not connected, or never captured). One primary-key read of gsc_capture_coverage.
 */
export async function gscCoverage(q, ws) {
  const [c] = await q(`select site_url, covered_from::text as from, covered_through::text as through from gsc_capture_coverage
                        where workspace_id = $1 and search_type = 'web' and covered_through is not null
                        order by covered_through desc, site_url limit 1`, [ws]);
  return c ? { siteUrl: c.site_url, from: c.from, through: c.through } : null;
}

/**
 * SQL: the stored Search Console addresses page `u` (a SQL expression) can have, matched EXACTLY (as Slice 1's
 * lostByPage matches stored values) so the read stays inside gsc_page_day's primary key (workspace_id, site_url,
 * search_type, day, page) instead of normalising every row of the window: http or https, with or without www, with or
 * without the end slash. The host is lower-cased, the path keeps its case (Google returns it as crawled), the query
 * string and # are dropped. Computed once per draft row, never per Search Console row.
 */
const VARIANTS = (u) => `array(select s || '://' || h || x
    from (select lower(regexp_replace(substring(${u} from '^https?://([^/?#]+)'), '^www[.]', '', 'i')) as host,
                 rtrim(coalesce(substring(${u} from '^https?://[^/?#]+([^?#]*)'), ''), '/') as path) a,
         unnest(array['https', 'http']) s, unnest(array[a.host, 'www.' || a.host]) h, unnest(array[a.path, a.path || '/']) x)`;

/** SQL: page `u`'s Google views, clicks and impression-weighted position, the 28 Search Console days before day `c`
 *  (v0, c0, p0) and the 28 after it (v1, c1, p1), never `c` itself (windowsOf), on property `site`. */
const SUMS = (u, c, site) => `select
      coalesce(sum(impressions) filter (where day < ${c}), 0)::int as v0, coalesce(sum(clicks) filter (where day < ${c}), 0)::int as c0,
      (sum(position * impressions) filter (where day < ${c}) / nullif(sum(impressions) filter (where day < ${c}), 0))::float as p0,
      coalesce(sum(impressions) filter (where day > ${c}), 0)::int as v1, coalesce(sum(clicks) filter (where day > ${c}), 0)::int as c1,
      (sum(position * impressions) filter (where day > ${c}) / nullif(sum(impressions) filter (where day > ${c}), 0))::float as p1
    from gsc_page_day
   where workspace_id = $1 and site_url = ${site} and search_type = 'web' and page = any(${VARIANTS(u)})
     and day between ${c} - ${WORKED_DAYS} and ${c} + ${WORKED_DAYS} and day <> ${c}`;

const round1 = (p) => (p == null ? null : Math.round(p * 10) / 10);
const windowsOfRow = (r) => ({ before: { views: r?.v0 ?? 0, clicks: r?.c0 ?? 0, position: round1(r?.p0) }, after: { views: r?.v1 ?? 0, clicks: r?.c1 ?? 0, position: round1(r?.p1) } });

/** Worked for one published, confirmed draft row ({ published_url, confirmed_at }); null before Confirmed live.
 *  `cov` is gscCoverage, read once by the caller. The page's days are read only when there is a verdict to make. */
export async function workedFor(q, ws, d, cov) {
  if (!d?.confirmed_at || !d.published_url) return null;
  const empty = { views: 0, clicks: 0, position: null };
  const pre = workedOf({ confirmedAt: d.confirmed_at, coverage: cov, before: empty, after: empty });
  if (!['worked', 'worse', 'no_change'].includes(pre.state)) return pre;
  const [r] = await q(SUMS('$3::text', '$4::date', '$2'), [ws, cov.siteUrl, d.published_url, windowsOf(d.confirmed_at).day]);
  return workedOf({ confirmedAt: d.confirmed_at, coverage: cov, ...windowsOfRow(r) });
}

/**
 * CVL-482 3.4 review 2: workedFor for many draft rows, batched (unnest of their addresses and confirmation days, each
 * row's SUMS a lateral probe of gsc_page_day's primary key). Answers the verdicts in the rows' order. Only a row whose
 * 28 days after are over needs the Google days (a page still measuring is judged without a read): those are read in
 * statements of `batch` rows, at most `max` a call (review c); one past `max` answers undefined (not judged).
 */
export async function workedForMany(q, ws, drafts, cov, { batch = Infinity, max = Infinity } = {}) {
  const empty = { views: 0, clicks: 0, position: null };
  const out = drafts.map((d) => (d?.confirmed_at && d.published_url ? workedOf({ confirmedAt: d.confirmed_at, coverage: cov, before: empty, after: empty }) : null));
  const need = out.map((pre, i) => (pre && ['worked', 'worse', 'no_change'].includes(pre.state) ? i : -1)).filter((i) => i >= 0);
  for (const i of need.slice(max)) out[i] = undefined;
  const read = need.slice(0, max);
  for (let at = 0; at < read.length; at += batch) {
    const part = read.slice(at, at + batch);
    const rows = await q(
      `select t.i::int as i, w.* from unnest($3::text[], $4::date[]) with ordinality as t(u, c, i)
         left join lateral (${SUMS('t.u', 't.c', '$2')}) w on true`,
      [ws, cov.siteUrl, part.map((i) => drafts[i].published_url), part.map((i) => windowsOf(drafts[i].confirmed_at).day)]);
    for (const r of rows) {
      const d = drafts[part[r.i - 1]];
      out[part[r.i - 1]] = workedOf({ confirmedAt: d.confirmed_at, coverage: cov, ...windowsOfRow(r) });
    }
  }
  return out;
}

/** The brief's draft (one per search: seo_drafts' unique source key). Deploy gate: confirmed_at is migration 0474. */
const draftOf = async (q, ws, keyword) => (await q(
  `select id::text as id, status, title, h1, published_url, published_at, published_via, confirmed_at from seo_drafts
    where workspace_id = $1 and source_kind = 'brief' and source_ref = $2`, [ws, keyword]))[0] ?? null;

/**
 * Owner Q12: the tracked searches of a market seen longest ago in the top 100 — the newest run_date of a ranked
 * seo_rank_intents row; never seen is oldest — at most SWAP_OFFERED, each with why: the weeks since, and how deep the
 * checks since have looked (a daily top-10 check never claims "not in the top 100").
 */
export async function weakestTracked(q, ws, t, exclude = []) {
  const skip = new Set(exclude.map((k) => String(k).toLowerCase()));
  const keywords = (t?.keywords ?? []).filter((k) => !skip.has(String(k).toLowerCase()));
  if (!keywords.length) return [];
  // One pass over the market's checks of these searches, matched exactly: tracked searches are stored lower-case
  // (cleanKeywords), and so is every check made of them.
  const rows = await q(
    `with i as (select keyword, run_date, depth, status from seo_rank_intents
                 where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4
                   and keyword = any($5::text[]) and status in ('ranked', 'not_seen')),
          s as (select k.keyword, (select max(run_date) from i where i.keyword = k.keyword and i.status = 'ranked') as last_seen
                  from unnest($5::text[]) as k(keyword))
     select s.keyword, s.last_seen::text as last_seen, (current_date - s.last_seen)::int as days,
            (select max(depth) from i where i.keyword = s.keyword and (s.last_seen is null or i.run_date > s.last_seen)) as depth
       from s order by s.last_seen asc nulls first, s.keyword limit ${SWAP_OFFERED}`,
    [ws, t.location_code, t.language_code, t.device, keywords]);
  return rows.map((r) => {
    if (!r.last_seen) return { keyword: r.keyword, lastSeen: null, why: r.depth ? { kind: 'never_seen', depth: r.depth } : { kind: 'not_checked' } };
    const weeks = Math.floor(num(r.days) / 7);
    return { keyword: r.keyword, lastSeen: r.last_seen, why: weeks >= 1 && r.depth ? { kind: 'not_seen_for', weeks, depth: r.depth } : { kind: 'seen_on', date: r.last_seen } };
  });
}

/**
 * Owner Q6/Q12: the one-tap Track offer for a published brief's search. Null when the market tracks it already (or
 * there is no market). used/limit are the account's tracked-search allowance (null limit: not gated). At the limit
 * the weakest tracked searches come with it, to swap one out (track-keywords swapOut); nothing is ever dropped here.
 */
export async function trackOffer(q, ws, loc, keyword, env = process.env) {
  const [t] = await q(`select location_code, language_code, device, keywords from seo_rank_targets where workspace_id = $1 and location_code = $2
                        order by is_primary desc limit 1`, [ws, loc]);
  if (!t || (t.keywords ?? []).some((k) => String(k).toLowerCase() === keyword.toLowerCase())) return null;
  const a = pricingV2On(env) ? await readAllowance(async (sql, p) => (await q(sql, p))[0] ?? null, ws, 'keywords') : null;
  const limit = a?.lim == null ? null : Number(a.lim);
  const used = a?.lim == null ? (t.keywords ?? []).length : Number(a.used);
  const atLimit = limit != null && used >= limit;
  return { search: keyword, used, limit, atLimit, weakest: atLimit ? await weakestTracked(q, ws, t, [keyword]) : [] };
}

/**
 * The brief's after-publish facts, beside readBrief's (`brief` = { briefId, keyword, market }): published, Confirmed
 * live, the checklist ticks, Worked, and the Track offer. Nothing until its draft is published.
 */
export async function readBriefAfter(q, ws, brief, env = process.env) {
  const d = brief?.briefId ? await draftOf(q, ws, brief.keyword) : null;
  // CVL-482 3.4: draftStatus, for the brief's stage (seo-brief-stages.mjs).
  if (d?.status !== 'published') return { published: null, draftId: d?.id ?? null, draftStatus: d?.status ?? null, checks: [], worked: null, track: null };
  const checks = (await q(`select check_id, passed, observed, checked_at from seo_brief_checks where workspace_id = $1 and brief_id = $2 order by check_id`,
    [ws, brief.briefId])).map((c) => ({ check: c.check_id, passed: c.passed, observed: c.observed, checkedAt: c.checked_at }));
  return {
    published: { url: d.published_url, at: d.published_at, via: d.published_via, confirmedAt: d.confirmed_at },
    draftId: d.id, draftStatus: d.status, checks, worked: await workedFor(q, ws, d, await gscCoverage(q, ws)), track: await trackOffer(q, ws, brief.market, brief.keyword, env),
  };
}

/** One crawl's read-back stops after this long and carries on at the next crawl (oldest attempt first). */
export const TICK_BUDGET_MS = 8_000;

/** Pure: what one checklist item reads on the page now, for its row in seo_brief_checks. */
const observedOf = (c, facts) => (c.kind === 'title' ? facts.title : c.kind === 'h1' ? facts.h1 : c.kind === 'length' && facts.wordCount != null ? `${facts.wordCount} words` : null);

/**
 * When a crawl lands (seo-audit-poll.mjs, the poll that won): read back published brief pages from that crawl — the
 * ones TRIED longest ago first (seo_drafts.brief_read_at, stamped on every try: read or not, checklist or not), at
 * most `limit`, and only while the time box lasts (`budgetMs`, and never past `until`, the sweep's shared deadline);
 * the rest wait for the next crawl. Each page ticks its checklist in one statement and confirms it live when it
 * reads as the draft. Every write is guarded by the address read at the start (`published_url = $n`), so a draft
 * published elsewhere meanwhile is never ticked or confirmed on the old page. `readFacts(url)` is spiderPageFacts
 * for this run; a page it could not read claims nothing. Never throws; a failure is logged.
 */
export async function tickPublishedBriefs(q, ws, runId, readFacts, { limit = TICKS_PER_CRAWL, budgetMs = TICK_BUDGET_MS, until = Infinity, now = Date.now } = {}) {
  const stopAt = Math.min(until, now() + budgetMs);
  // CVL-482: no time left (the finish callback passes none) reads nothing at all — not even the drafts.
  if (now() >= stopAt) return { read: 0, confirmed: 0, stopped: true };
  let read = 0;
  let confirmed = 0;
  let unread = 0;
  try {
    // Deploy gate: brief_read_at and confirmed_at are migration 0474.
    const rows = await q(
      `select d.id::text as id, d.title, d.h1, d.published_url, d.confirmed_at, b.id::text as brief_id, b.checklist
         from seo_drafts d
         join lateral (select id, checklist from seo_briefs where workspace_id = d.workspace_id and keyword = d.source_ref
                        order by generated_at desc nulls last limit 1) b on true
        where d.workspace_id = $1 and d.source_kind = 'brief' and d.status = 'published' and d.published_url is not null
        order by d.brief_read_at asc nulls first, d.id
        limit ${Number(limit)}`, [ws]);
    for (const d of rows) {
      if (now() >= stopAt) return { read, confirmed, stopped: true };
      read++;
      const got = await readFacts(d.published_url).catch(() => null);
      const facts = got && got.statusCode >= 200 && got.statusCode < 400 && !got.blockedByRobots ? got : null;
      if (!facts) unread++;
      const items = facts ? [...new Map((Array.isArray(d.checklist) ? d.checklist : []).map((c) => [`${c.kind}:${c.item}`.slice(0, 400), c])).entries()] : [];
      if (items.length) {
        await q(`insert into seo_brief_checks (workspace_id, brief_id, check_id, run_id, passed, observed, checked_at)
                 select $1, $2::uuid, c.id, $3, c.passed, c.observed, now() from unnest($4::text[], $5::boolean[], $6::text[]) as c(id, passed, observed)
                  where exists (select 1 from seo_drafts where workspace_id = $1 and id::text = $7 and status = 'published' and published_url = $8)
                 on conflict (brief_id, check_id) do update set run_id = excluded.run_id, passed = excluded.passed, observed = excluded.observed, checked_at = now()`,
        [ws, d.brief_id, String(runId), items.map(([id]) => id), items.map(([, c]) => Boolean(seenOnPage(c, facts))), items.map(([, c]) => observedOf(c, facts) ?? null), d.id, d.published_url]);
      }
      // The try is stamped either way; Confirmed live only on a read that matches the draft, at the address read above.
      const live = Boolean(facts && !d.confirmed_at && liveMatch(d, facts));
      const [u] = await q(`update seo_drafts set brief_read_at = now(), confirmed_at = case when $4 and confirmed_at is null then now() else confirmed_at end
                            where workspace_id = $1 and id::text = $2 and published_url = $3 and status = 'published' returning confirmed_at is not null as live`,
      [ws, d.id, d.published_url, live]);
      if (live && u?.live) confirmed++;
    }
    return { read, confirmed };
  } catch (err) {
    // Said, never swallowed: a refused grant (42501) or a broken read must show in the logs. The code and pg's own
    // message only — never its detail, which can carry row values.
    console.error(`[seo-brief-live] ticks on ${ws} failed: ${err?.code ?? 'error'} ${String(err?.message ?? err).slice(0, 200)}`);
    return { read: 0, confirmed: 0, failed: err?.code ?? 'error' };
  } finally {
    if (unread) console.warn(`[seo-brief-live] ${unread} published brief page(s) on ${ws} could not be read back this crawl`);
  }
}

/**
 * "I've published" (room action brief-published; MCP cvl_seo_brief_published): #1461's publishDraft on the brief's
 * draft, at `url` (default: the brief's page), on the site's own domain (ownPageOf, the one rule). With no draft yet
 * the brief is sent to Drafts first (apply-brief, free; its refusal is the answer). A new address starts the read-back
 * over: Confirmed live and the ticks wait for the next crawl.
 * `deps` = { market, applyBrief(briefId) }.
 */
export async function briefPublished(q, ws, body, { market, applyBrief }) {
  const keyword = String(body?.keyword ?? body?.search ?? '').trim().toLowerCase();
  if (!keyword) return { _status: 400, error: 'bad_request', reason: 'Name the brief’s search.' };
  const [b] = await q(`select id::text as id, page_url from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, market, keyword]);
  if (!b) return { _status: 404, error: 'not_found', reason: 'There is no brief for this search.' };
  const [w] = await q(`select site_url from workspaces where id = $1`, [ws]);
  const own = ownPageOf(w?.site_url ?? '', String(body?.url ?? b.page_url ?? '').trim());
  if (own.error === 'bad_url') return { _status: 400, error: 'bad_request', reason: 'Paste the full address of the published page, starting with https://' };
  if (own.error) return { _status: 400, error: 'bad_request', reason: `Paste an address on your own site${own.site ? ` (${own.site})` : ''}.` };
  let d = await draftOf(q, ws, keyword);
  if (!d) {
    const sent = await applyBrief(b.id);
    if (sent?._status) return sent;
    d = await draftOf(q, ws, keyword);
  }
  // Never a 500: no draft after the send, or one deleted between the two reads, is said in words.
  if (!d) return { _status: 404, error: 'no_draft', reason: 'This brief has no draft to publish yet. Send it to Drafts first, then say where it went live.' };
  const out = await publishDraft(q, ws, { draftId: d.id, url: own.url, via: 'manual' });
  if (!out) return { _status: 404, error: 'no_draft', reason: 'This brief’s draft was deleted meanwhile. Send the brief to Drafts again, then say where it went live.' };
  // A new address: what the crawl saw at the old one no longer says anything.
  if (out.changed) await q(`delete from seo_brief_checks where workspace_id = $1 and brief_id = $2`, [ws, b.id]);
  return { ok: true, briefId: b.id, draftId: d.id, url: own.url, changed: out.changed, closed: out.closed };
}

/** Worked is judged for this many briefs at most per footer read: the newest that can be judged. */
export const WORKED_READ = 20;

/**
 * The Content briefs footer, in ONE statement after the coverage read: every published brief draft in a market
 * (published), how many the crawl confirmed live (confirmed), how many are still inside their 28 days (tooEarly), how
 * many can be judged (judgeable: both windows inside Search Console's coverage), and Worked for the newest
 * WORKED_READ of those (worked of judged). Counted in SQL, never rows after a limit. Search Console's day of a
 * confirmation is its Pacific day, as windowsOf.
 */
export async function briefsAfter(q, ws, market, { read = WORKED_READ } = {}) {
  const cov = await gscCoverage(q, ws);
  const rows = await q(
    `with d as (select d.published_url, d.confirmed_at, (d.confirmed_at at time zone 'America/Los_Angeles')::date as c from seo_drafts d
                 where d.workspace_id = $1 and d.source_kind = 'brief' and d.status = 'published'
                   and exists (select 1 from seo_briefs b where b.workspace_id = d.workspace_id and b.location_code = $2 and b.keyword = d.source_ref)),
          n as (select count(*)::int as published, count(confirmed_at)::int as confirmed,
                       count(*) filter (where c > $3::date - ${WORKED_DAYS} and c - ${WORKED_DAYS} >= $4::date)::int as too_early,
                       count(*) filter (where c <= $3::date - ${WORKED_DAYS} and c - ${WORKED_DAYS} >= $4::date)::int as judgeable from d),
          p as (select * from d where c <= $3::date - ${WORKED_DAYS} and c - ${WORKED_DAYS} >= $4::date
                 order by confirmed_at desc, published_url limit ${Number(read)})
     select n.*, p.confirmed_at, w.* from n left join p on true left join lateral (${SUMS('p.published_url', 'p.c', '$5')}) w on p.c is not null`,
    [ws, market, cov?.through ?? null, cov?.from ?? null, cov?.siteUrl ?? null]);
  const n = rows[0] ?? {};
  const judged = rows.filter((r) => r.confirmed_at);
  const worked = judged.filter((r) => workedOf({ confirmedAt: r.confirmed_at, coverage: cov, ...windowsOfRow(r) })?.state === 'worked').length;
  return { published: n.published ?? 0, confirmed: n.confirmed ?? 0, worked, judged: judged.length, judgeable: n.judgeable ?? 0, tooEarly: n.too_early ?? 0, searchConsole: Boolean(cov) };
}
