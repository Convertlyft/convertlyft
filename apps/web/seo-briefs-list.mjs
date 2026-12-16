// CVL-388 S26 (grill Q26/Q27, research/content-briefs.md §1): Content briefs, one item per page.
// READ-TIME ONLY (Orchestrator 2026-10-20): the stored per-search opportunities and briefs are grouped into their
// page here; nothing stored is rewritten. A page's item is its biggest search (by Google views, else search volume);
// its other searches ride along as "also wins". A search with no page of its own is its own item (a new page).
// Ranked by worth, measured where we can: the page's Google views (28 days) × how often it turns visits into results
// (our tag, 56 days; its own rate with 30+ visits, else the site's, said). A new page has no views: its search volume
// × the site's rate, said "estimated".
// CVL-482 3.4 (owner Q10, Q13): ONE list with stages (seo-brief-stages.mjs): at most YOUR_TURN items wait on the owner
// (To review, Ready to publish), then the ones being written; published ones wait on Google; ideas (no brief) stay free
// until picked; Older, Later and Not for us are counted and listed, never deleted. The same read gives the room's
// badge and the chain's free places (yourTurnOf), so the three never disagree.
import { briefsAfter, gscCoverage, workedForMany } from './seo-brief-live.mjs'; // CVL-482 2.1
import { UNMEASURED, YOUR_TURN, autoSlots, factsNeeded, isOlder, isPublished, isYourTurn, laterHidden, stageOf } from './seo-brief-stages.mjs';
import { inTransaction, lockAllowance, pricingV2On, readAllowance } from './seo-allowances.mjs';
import { COMPLETED_MAX } from './seo-drafts-completed.mjs';

export const OPEN = YOUR_TURN;
export const MIN_PAGE_VISITS = 30;
/** Fewer results than this in 56 days and the list ranks by views (or volume) alone, and says so: 1 of 4,875 ranks nothing. */
export const MIN_RESULTS = 5;
/** Older, Later and Not for us list at most this many rows (the rest are counted). */
export const SIDE_ROWS = 200;
/** The list's published rows whose 28 days are over, read from Google's days per statement (review c: batched). */
export const LIST_JUDGE = 200;
/** ...and at most this many a read (5 statements); a row past it is "not checked yet". A page still measuring needs no
 *  read, so it is never past it. */
export const LIST_JUDGE_MAX = 1000;
/** A new page's search, folded so "wedding band ring" and "wedding band rings" are one page to write. */
const topicKey = (k) => String(k).toLowerCase().split(/\s+/).filter(Boolean).map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)).sort().join(' ');

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const q = async (db, sql, params) => rowsOf(await db.query(sql, params));
const pageKey = (url) => String(url ?? '').split('?')[0] || null;
const pathOf = (url) => { try { return new URL(url).pathname || '/'; } catch { return String(url ?? ''); } };

/** S26 design (app-12): where a brief being written stands — the 4-step strip (Google, top pages, writing, facts). */
export function itemStage(brief) {
  if (brief?.status === 'queued') return 'google';
  if (brief?.status === 'crawling') return 'pages';
  return 'writing';
}
/** CVL-482 3.4: a brief being made as a Long action, "Writing · step n of 3" (Google, top pages, writing). */
const STEP = { google: 1, pages: 2, writing: 3 };

/** One item's status, from its brief and any draft: not started → writing → ready → in Drafts. */
export function itemStatus(brief, hasDraft) {
  if (hasDraft) return 'in-drafts';
  if (!brief?.status) return 'not-started';
  if (brief.status === 'ready' && brief.suggestions_status === 'ready') return 'ready';
  if (brief.status === 'failed' || brief.suggestions_status === 'failed') return 'failed';
  if (brief.status === 'not-enough-evidence') return 'thin';
  return 'writing';
}

/**
 * Pure: the items from the stored rows, every one ranked (sections: briefSections). `opps`: { keyword, page_url,
 * volume, impressions, position, action, acted?, priority?, later_until?, later_at? }; `briefs`: keyword → seo_briefs
 * row { id, status, suggestions_status, done_at?, opened_at?, generated_at? }; `drafts`: keyword → its brief's
 * seo_drafts row (a Set of keywords is read as drafts in status 'draft'); `views`: page → Google views (28 days);
 * `landing`: path → { visits, results }; `site`: { visits, results }. An opp's `page_read_at` is when a crawl last
 * read its own page (Later comes back early only on that, never on a crawl of another page).
 * @param {{ opps?: Array<Record<string, any>>, briefs?: Record<string, any>, drafts?: Set<string> | Map<string, any> | Record<string, any>,
 *   views?: Record<string, number>, landing?: Record<string, { visits: number, results: number }>, site?: { visits: number, results: number },
 *   now?: Date }} input
 */
export function briefItems({ opps = [], briefs = {}, drafts = {}, views = {}, landing = {}, site = { visits: 0, results: 0 }, now = new Date() }) {
  const draftOf = (k) => (drafts instanceof Set ? (drafts.has(k) ? { status: 'draft' } : null) : drafts instanceof Map ? drafts.get(k) ?? null : drafts[k] ?? null);
  const rateOf = (page) => {
    const own = page ? landing[pathOf(page)] : null;
    if (own && own.visits >= MIN_PAGE_VISITS) return { results: own.results, visits: own.visits, estimated: false };
    return { results: site.results, visits: site.visits, estimated: true };
  };
  // Owner decision 2026-10-25: a page is in ONE place, so a search whose draft went live sits under the address it went
  // live at (a new page published where an improved search already lives is that page's item).
  const liveAt = (k) => { const d = draftOf(k); return d?.status === 'published' ? d.published_url ?? null : null; };
  const groups = new Map();
  for (const o of opps) {
    const key = pageKey(liveAt(o.keyword) ?? o.page_url) ?? `new:${topicKey(o.keyword)}`;
    (groups.get(key) ?? groups.set(key, []).get(key)).push(o);
  }
  const items = [];
  for (const [key, list] of groups) {
    const page = key.startsWith('new:') ? null : key;
    const weight = (o) => Number(o.impressions ?? 0) || Number(o.volume ?? 0);
    const [lead, ...rest] = [...list].sort((a, b) => weight(b) - weight(a) || a.keyword.localeCompare(b.keyword));
    const rate = rateOf(page);
    const pageViews = page ? Number(views[page] ?? 0) : 0;
    const basis = pageViews > 0 ? 'views' : 'volume';
    const base = basis === 'views' ? pageViews : Number(lead.volume ?? 0);
    const worth = site.results < MIN_RESULTS ? base : rate.visits ? (base * rate.results) / rate.visits : 0;
    const brief = briefs[lead.keyword] ?? null;
    const draft = draftOf(lead.keyword);
    const at = (t) => (t ? new Date(t).getTime() : 0);
    // Owner decision 2026-10-25: Ready to publish is never Completed: a closed page whose draft is still Ready waits on
    // its publish (your turn).
    let stage = stageOf({ brief, draft, done: lead.acted === 'done' });
    if (isPublished(stage) && draft?.status === 'ready') stage = 'ready_to_publish';
    const building = stage === 'writing' && !draft;
    const published = isPublished(stage);
    // CVL-480 D32's rule closed it (its to-do or brief is done) with no published draft: nothing for Google to
    // measure, so it is Completed at once, on the day it closed.
    const closed = published && draft?.status !== 'published';
    const closedAt = closed ? Math.max(at(lead.acted_at), at(brief?.done_at)) : 0;
    items.push({
      page, keyword: lead.keyword, also: rest.map((o) => o.keyword), searches: list.length,
      views: page ? pageViews : null, volume: lead.volume ?? null, position: lead.position == null ? null : Number(lead.position),
      rate, basis, estimated: basis === 'volume' || rate.estimated,
      status: itemStatus(brief, Boolean(draft)), stage, briefId: brief?.id ?? null, draftId: draft?.id ?? null,
      ...(building ? { step: STEP[itemStage(brief)], briefStage: itemStage(brief) } : {}),
      ...(stage === 'ready_to_publish' ? { factsNeeded: factsNeeded(draft) } : {}),
      priority: lead.priority == null ? null : Number(lead.priority), building,
      later: !published && laterHidden(lead, lead.page_read_at, now), laterUntil: lead.later_until ? new Date(lead.later_until).toISOString() : null,
      // Owner decision 2026-10-25: a published page is never Older: it waits on Google, then it is Completed. A brief
      // being made is never older either.
      older: !published && !building && stage != null && isOlder({ brief, draft }, now),
      // Review f: one day format for every Completed row, YYYY-MM-DD (UTC) — the day it closed here; a verdict's is the
      // last day of its 28 days after (judgePublished), the same shape — so the list sorts on it as text.
      ...(closed ? { closed: true, doneAt: closedAt ? new Date(closedAt).toISOString().slice(0, 10) : null } : {}),
      worth: Math.round(worth * 10) / 10,
    });
  }
  items.sort((a, b) => b.worth - a.worth || (b.views ?? 0) - (a.views ?? 0) || a.keyword.localeCompare(b.keyword));
  return { items, pages: items.length, rankedBy: site.results < MIN_RESULTS ? 'views' : 'worth' };
}

/**
 * Pure (owner Q10): the list's parts. `items` = the first YOUR_TURN "your turn" items, then the ones being written,
 * then the best ideas into the places left (free until picked: Make brief), then briefs that did not finish (Try
 * again); `waitingTurn` = your-turn items past YOUR_TURN (they wait for a place); `published` = live and judged;
 * `ideas` = every item with no brief yet (`ideaRows` of them are on the list); `older` and `later` are out of the list
 * until opened or their day.
 * Owner decision 2026-10-25 (one Content briefs list, Completed as its final section): a published page is in exactly
 * one of `waiting` (live, measuring), `unmeasured` (live, but Google's numbers cannot judge it: no Search Console, or
 * none from before it went live — review d: never silent under "nothing to do"), `unchecked` (past the rows judged in
 * one read) and `completed` (its 28-day result is in, or D32's rule closed it with no published draft), newest first.
 */
export function briefSections(all) {
  const later = all.filter((i) => i.later);
  const shown = all.filter((i) => !i.later && !i.older);
  const turn = shown.filter((i) => isYourTurn(i.stage));
  const writing = shown.filter((i) => i.stage === 'writing');
  const ideas = shown.filter((i) => i.stage == null && !i.briefId);
  const ideaRows = ideas.slice(0, Math.max(0, YOUR_TURN - turn.length));
  const published = shown.filter((i) => isPublished(i.stage));
  const done = (i) => i.closed || i.stage !== 'live';
  const open = published.filter((i) => !done(i) && !i.unchecked);
  const unmeasurable = (i) => UNMEASURED.includes(i.worked?.state);
  return {
    items: [...turn.slice(0, YOUR_TURN), ...writing, ...ideaRows, ...shown.filter((i) => i.stage == null && i.briefId)], ideaRows: ideaRows.length, yourTurn: Math.min(turn.length, YOUR_TURN), waitingTurn: Math.max(0, turn.length - YOUR_TURN),
    building: writing.filter((i) => i.building).length, published, ideas,
    waiting: open.filter((i) => !unmeasurable(i)), unmeasured: open.filter(unmeasurable), unchecked: published.filter((i) => !done(i) && i.unchecked),
    completed: published.filter(done).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '') || a.keyword.localeCompare(b.keyword)),
    older: all.filter((i) => !i.later && i.older), later,
  };
}

/**
 * The stored rows the list stands on, for one market. Deploy gate: later_until / later_at (0479) must be applied
 * before this code is live. `q` is (sql, params) => rows. `slim` (the badge, the chain's places): the drafts' stage
 * columns only — no title, meta, H1, body or FAQ (factsNeeded is the list's alone).
 * HOW BIG (review j, 2026-10-25): one market's rows, by its key. The open ones are at most the chain's KEEP (500,
 * seo-flow-opportunities.mjs): each run drops the rest (saveOpportunities) and dropped rows are deleted after
 * DROPPED_KEEP_DAYS. What stays beyond them is what a person or the chain acted on (done, Not for us) or added by
 * hand, which the list must count. So no LIMIT here (one would hide pages and break the counts); instead only the
 * Content briefs screen reads the full list — the room's badge (every room open) is yourTurnCount and the Overview's
 * one button is topBriefOf, both on the slim read.
 */
async function briefInputs(q, ws, market, { slim = false } = {}) {
  // Later (CVL-482 3.4 review 1): page_read_at = when a crawl last read THIS item's page — the spider run page_types
  // keeps per page (run_id, 0311) joined to its seo_audit_runs row — read only for an item put off now (one PK probe).
  const found = await q(
    `select o.keyword, o.page_url, o.volume, o.impressions, o.position, o.action, o.acted, o.acted_at, o.priority, o.later_until, o.later_at,
            case when o.later_until > now() then (
              select max(r.finished_at) from page_types p join seo_audit_runs r on r.workspace_id = p.workspace_id and r.task_id = p.run_id and r.status = 'done'
               where p.workspace_id = o.workspace_id and p.path_key = public.cvl_page_path_key(coalesce(
                 (select b.page_url from seo_briefs b where b.workspace_id = o.workspace_id and b.location_code = o.location_code and b.keyword = o.keyword and b.locked_page), o.page_url))
            ) end as page_read_at
       from seo_opportunities o
      where o.workspace_id = $1 and o.location_code = $2 and o.action in ('improve', 'create') and o.dropped_at is null`, [ws, market]);
  // CVL-482 1.1: a brief locked to a page ("Refresh this page") sits under that page; one with no opportunity of its
  // own (a refresh made from the page's title) is that page's item.
  // Deploy gate: seo_briefs.locked_page is migration 0467; it must be applied before this code is live.
  const locked = new Map((await q(`select keyword, page_url from seo_briefs where workspace_id = $1 and location_code = $2 and locked_page`, [ws, market])).map((b) => [b.keyword, b.page_url]));
  const kept = found.filter((o) => o.acted !== 'off-target');
  const opps = [...kept.map((o) => (locked.has(o.keyword) ? { ...o, page_url: locked.get(o.keyword), action: 'improve' } : o)),
    ...[...locked].filter(([k]) => !found.some((o) => o.keyword === k)).map(([keyword, page_url]) => ({ keyword, page_url, volume: null, impressions: null, position: null, action: 'improve', acted: null }))];
  const keywords = opps.map((o) => o.keyword);
  const briefs = Object.fromEntries((await q(
    `select keyword, id, status, suggestions_status, done_at, opened_at, generated_at from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = any($3::text[])
        and coalesce(relevance ->> 'offTarget', 'false') <> 'true'`, [ws, market, keywords])).map((b) => [b.keyword, b]));
  // CVL-446 B4: a page that shipped (its to-do or its brief is done) is published: it waits on Google.
  const drafts = new Map((await q(
    `select id::text as id, source_ref, status, updated_at, published_at, published_url${slim ? '' : ', title, meta, h1, body, faq, confirmed_at'} from seo_drafts
      where workspace_id = $1 and source_kind = 'brief' and source_ref = any($2::text[])`, [ws, keywords])).map((d) => [d.source_ref, d]));
  // An off-target search (judged at brief time) is not a page to write: "won elsewhere" (Q26) is said once, not listed.
  const offRows = await q(
    `select keyword, relevance ->> 'message' as message from seo_briefs where workspace_id = $1 and location_code = $2 and coalesce(relevance ->> 'offTarget', 'false') = 'true'
      order by keyword`, [ws, market]);
  const off = new Set(offRows.map((b) => b.keyword));
  return {
    opps: opps.filter((o) => !off.has(o.keyword)), briefs, drafts, offRows,
    // CVL-482 3.4: "Not for us" = off-target by the owner's press (the brief's own relevance check is "won elsewhere").
    notForUs: found.filter((o) => o.acted === 'off-target' && !off.has(o.keyword)).map((o) => ({ keyword: o.keyword, page: o.page_url ?? null })),
  };
}

/** CVL-482 3.4: the "your turn" items of one market (after Later and Older), and how many are being made. */
export async function yourTurnOf(q, ws, market, now = new Date()) {
  const inp = await briefInputs(q, ws, market, { slim: true });
  const s = briefSections(briefItems({ ...inp, now }).items);
  return { yourTurn: s.yourTurn + s.waitingTurn, building: s.building, ideas: s.ideas };
}

/**
 * CVL-482 3.4 review 4, 7: the room's badge — the list's "your turn" count for ONE market (the room's), with the
 * list's cap, from the same rules (briefItems → briefSections) on the slim read, so badge and list never disagree.
 * Count-only: no draft text crosses the wire; every read is keyed (seo_opportunities and seo_briefs by their
 * (workspace_id, location_code, keyword) keys, seo_drafts by keyword under its workspace, page_types by its key).
 */
export async function yourTurnCount(q, ws, market, now = new Date()) {
  return briefSections(briefItems({ ...(await briefInputs(q, ws, market, { slim: true })), now }).items).yourTurn;
}

/** Owner Q13: this month's automatic briefs across the account, as the allowance counts them, plus those being made. */
export async function autoUsed(q, ws) {
  const [r] = await q(
    `select count(*) filter (where b.status = 'ready' and b.suggestions_status <> 'failed' and not b.free_build and b.generated_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC')::int as counted, -- 0516: a free rebuild is not counted
            count(*) filter (where b.status in ('queued', 'crawling') and not b.free_build)::int as building
       from seo_briefs b join workspaces w on w.id = b.workspace_id
      where b.auto and w.billing_account_id = (select billing_account_id from workspaces where id = $1)`, [ws]);
  return { counted: r?.counted ?? 0, building: r?.building ?? 0 };
}

/**
 * CVL-482 3.4 (owner Q10, Q13): what the chain's briefs step does in one market. `moving`: its own briefs still being
 * made (advanced, no new spend). `fresh`: the ideas it may start — only into free "your turn" places, only while this
 * month's automatic briefs stay within half the allowance (pricing v2), the highest priority first, one per page,
 * never one put off with Later or marked Not for us. Extra ideas stay free opportunity rows.
 */
export async function autoBriefPicks(q, ws, loc, { env = process.env, now = new Date() } = {}) {
  const t = await yourTurnOf(q, ws, loc, now);
  // Never one the owner set aside meanwhile (review 6): its opportunity marked Not for us, or put off with Later.
  const moving = (await q(
    `select b.keyword from seo_briefs b where b.workspace_id = $1 and b.location_code = $2 and b.auto
        and (b.status in ('queued', 'crawling') or (b.status in ('ready', 'not-enough-evidence') and b.suggestions_status = 'pending'))
        and not exists (select 1 from seo_opportunities o where o.workspace_id = b.workspace_id and o.location_code = b.location_code and o.keyword = b.keyword
                          and (o.acted = 'off-target' or o.later_until > now()))
      order by b.started_at nulls first, b.keyword limit ${YOUR_TURN}`, [ws, loc])).map((r) => r.keyword);
  const a = pricingV2On(env) ? await readAllowance(async (sql, p) => (await q(sql, p))[0] ?? null, ws, 'page_plans') : null;
  const limit = a?.lim == null ? null : Number(a.lim);
  const used = limit == null ? { counted: 0, building: 0 } : await autoUsed(q, ws);
  const slots = autoSlots({ yourTurn: t.yourTurn, building: t.building, autoUsed: used.counted + used.building, limit });
  const fresh = t.ideas.filter((i) => i.status === 'not-started')
    .sort((x, y) => (y.priority ?? -Infinity) - (x.priority ?? -Infinity) || x.keyword.localeCompare(y.keyword))
    .slice(0, slots).map((i) => i.keyword);
  return { moving, fresh, slots };
}

/**
 * CVL-482 3.4 review 2 and c: Live → Worked (Slice 2's verdict) for EVERY published row of the list, so a page past the
 * first 200 still reaches Completed. Coverage read once; a page still measuring is judged with no read; the rows whose
 * 28 days are over are read from Google's days in statements of `batch`, at most `max` a read (workedForMany). A row
 * past `max` is marked `unchecked` (said "Not checked yet", never "nothing to do"). `drafts`: keyword → its draft row.
 */
export async function judgePublished(run, ws, live, drafts, { batch = LIST_JUDGE, max = LIST_JUDGE_MAX } = {}) {
  if (!live.length) return;
  const verdicts = await workedForMany(run, ws, live.map((it) => drafts.get(it.keyword) ?? null), await gscCoverage(run, ws), { batch, max });
  live.forEach((it, i) => {
    if (verdicts[i] === undefined) { it.unchecked = true; return; }
    it.worked = verdicts[i];
    it.stage = stageOf({ done: true, worked: it.worked });
    // A verdict is Completed on the last day of its 28 days after (owner decision 2026-10-25).
    if (it.stage !== 'live') it.doneAt = it.worked?.to ?? null;
  });
}

/**
 * CVL-482 3.4 review 5: the chain's picks for one market AND the queueing of its new briefs, in ONE transaction under
 * the site's auto-briefs lock (pg_try_advisory_xact_lock; not taken → null, the run skips the market: another run is
 * picking). A new brief is inserted 'queued' with auto = true by that same statement, so a second run's picks see it
 * (being made, automatic) and its free places and half allowance are never counted twice. New briefs are admitted
 * only while the month's SEO content briefs hold them all (allowanceRefusal counts briefs being made). Answers
 * { moving, fresh } — fresh = the keywords this run queued, at most `n`.
 */
export async function queueAutoBriefs({ pool, q }, ws, loc, { env = process.env, now = new Date(), n = YOUR_TURN, refusal } = {}) {
  return inTransaction(pool, q, async (tq) => {
    const [lock] = await tq(`select pg_try_advisory_xact_lock(hashtext('auto-briefs:' || $1::text)) as ok`, [ws]);
    if (!lock?.ok) return null;
    // CVL-537: the account's briefs are counted and taken under its allowance lock, shared with make-brief.
    if (refusal) await lockAllowance(tq, ws, 'page_plans');
    const picks = await autoBriefPicks(tq, ws, loc, { env, now });
    const fresh = picks.fresh.slice(0, n);
    while (fresh.length && refusal && (await refusal(async (sql, p) => (await tq(sql, p))[0] ?? null, fresh.length))) fresh.pop();
    // The page as advance() would set it: the opportunity's, else the keyword map's.
    const queued = fresh.length ? (await tq(
      `insert into seo_briefs (workspace_id, location_code, keyword, page_url, status, build_id, locked_page, started_at, auto)
       select $1, $2, k, coalesce((select o.page_url from seo_opportunities o where o.workspace_id = $1 and o.location_code = $2 and o.keyword = k),
                                  (select coalesce(m.page_override, m.page_url) from seo_keyword_page_map m where m.workspace_id = $1 and m.location_code = $2 and m.keyword = k)),
              'queued', gen_random_uuid(), false, now(), true
         from unnest($3::text[]) as k
       on conflict (workspace_id, location_code, keyword) do nothing returning keyword`, [ws, loc, fresh])).map((r) => r.keyword) : [];
    return { moving: picks.moving, fresh: fresh.filter((k) => queued.includes(k)) };
  });
}

const slim = (i) => ({ keyword: i.keyword, page: i.page, stage: i.stage, briefId: i.briefId, draftId: i.draftId, ...(i.laterUntil ? { laterUntil: i.laterUntil } : {}) });

/** What the list ranks by: each page's Google views (28 days) and how its visits (and the site's) turn into results. */
async function rankInputs(run, ws) {
  const views = Object.fromEntries((await run(
    `select split_part(page, '?', 1) as page, sum(impressions)::int as views from gsc_page_day
      where workspace_id = $1 and search_type = 'web' and day > (select max(day) from gsc_page_day where workspace_id = $1) - 28
      group by 1`, [ws])).map((r) => [r.page, r.views]));
  const land = await run(
    `select entry_path as path, count(*)::int as visits, count(*) filter (where converted)::int as results from sessions
      where workspace_id = $1 and is_visit and not coalesce(likely_bot, false) and not coalesce(is_internal, false)
        and started_at >= now() - interval '56 days' group by entry_path`, [ws]);
  const landing = Object.fromEntries(land.map((r) => [r.path, { visits: r.visits, results: r.results }]));
  const site = land.reduce((s, r) => ({ visits: s.visits + r.visits, results: s.results + r.results }), { visits: 0, results: 0 });
  return { views, landing, site };
}

/**
 * Review g (2026-10-25): the Overview's "Open the top Content brief" — the list's first item, ranked as the list ranks
 * (rankInputs), from the slim read: no draft text, no Worked judging of published rows, no footer, no allowance.
 * `q` is (sql, params) => rows. Null when the list has no item.
 */
export async function topBriefOf(q, ws, market, now = new Date()) {
  const inp = await briefInputs(q, ws, market, { slim: true });
  const top = briefSections(briefItems({ ...inp, ...(await rankInputs(q, ws)), now }).items).items[0];
  return top ? { keyword: top.keyword, page: top.page, stage: top.stage } : null;
}

/** GET /seo/briefs — Content briefs, one item per page (read-time grouping of the stored per-search rows). */
export async function readBriefList(db, ws, { market }, env = process.env) {
  const run = (sql, params) => q(db, sql, params);
  const inp = await briefInputs(run, ws, market);
  const { items: all, pages, rankedBy } = briefItems({ ...inp, ...(await rankInputs(run, ws)) });
  // Only a page with a published draft has something for Google to measure; one D32 closed without one is Completed.
  await judgePublished(run, ws, all.filter((i) => i.stage === 'live' && !i.closed), inp.drafts);
  const s = briefSections(all);
  // CVL-482 2.1 (the list's footer): published briefs, how many the crawl confirmed live, how many Worked, too early.
  const after = await briefsAfter(run, ws, market);
  const side = (list) => ({ count: list.length, rows: list.slice(0, SIDE_ROWS) });
  const [a] = pricingV2On(env) ? [await readAllowance(async (sql, p) => (await run(sql, p))[0] ?? null, ws, 'page_plans')] : [null];
  const auto = a?.lim == null ? null : (await autoUsed(run, ws)).counted;
  return {
    // ideas: the ideas past those on the list ("M more ideas · free until you pick one").
    market, after, rankedBy, pages, items: s.items, more: s.waitingTurn, yourTurn: s.yourTurn, ideas: s.ideas.length - s.ideaRows,
    // Owner decision 2026-10-25: ONE list; its final section, Completed (`results`, the newest COMPLETED_MAX), and
    // `done` (all of them) come from these same sections, so the heading, the rows and every count agree.
    waiting: s.waiting, unmeasured: s.unmeasured, unchecked: s.unchecked, results: s.completed.slice(0, COMPLETED_MAX),
    older: side(s.older.map(slim)), later: side(s.later.map(slim)), notForUs: side(inp.notForUs),
    // Owner Q13: "N of M used · X automatic, Y yours" (pricing v2; null when briefs are not gated).
    allowance: a?.lim == null ? null : { used: Number(a.used), limit: Number(a.lim), auto, yours: Math.max(0, Number(a.used) - auto) },
    wonElsewhere: inp.offRows.length, done: s.completed.length,
    elsewhere: inp.offRows.slice(0, 3).map((r) => ({ keyword: r.keyword, message: r.message ?? null })),
  };
}
