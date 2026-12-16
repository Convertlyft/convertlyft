// CVL-446 (owner 2026-10-22: "74 content briefs" and "12 drafts" in the SEO room that never went down). What
// happens to an SEO to-do after it is first suggested, for every site the same way:
//   kept     — the chain's re-run upserts it on (site, market, search): its created_at is the day it was first
//              suggested, so the room's "new since your last visit" counts only searches that are new.
//   dropped  — a search the chain no longer suggests is marked dropped_at (every read hides it), not deleted, so
//              when it comes back it is not new again. Dropped rows go after DROPPED_KEEP_DAYS.
//   done     — its page shipped: a draft published for a page that exists (improve), or a new page the crawl found
//              live with the draft's title and H1 (create). The opportunity reads acted = 'done' and the brief
//              done_at: both leave the badge and the open Content briefs list.
// A draft is published by hand (Mark published, cvl_seo_draft_publish: published_via 'manual') or by a finished
// crawl that found its page live and CHANGED to the draft (published_via 'crawl'): the draft's title and H1 both,
// on a page that did not read that way when the draft was made (page_before). A draft with no record of its page
// at draft time is never published by the crawl; Mark published still works for it. Migration 0455.
// `q` is (sql, params) => rows, as the chain's and the room's.

export const DROPPED_KEEP_DAYS = 180;
/** Bounds: one statement never deletes more than this, and one crawl checks at most this many drafts. */
export const DELETE_BATCH = 500;
export const DELETE_BATCHES = 20;
export const DRAFTS_PER_CRAWL = 200;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Whitespace folded, case folded: the only normalising a live-page match allows. */
export const normText = (s) => String(Array.isArray(s) ? s[0] ?? '' : s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** A page address as one key: host without www, path without a trailing slash, the query kept, the #fragment not. */
export function urlKey(url) {
  try {
    const u = new URL(String(url));
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : '/';
    return `${u.hostname.toLowerCase().replace(/^www\./, '')}${path}${u.search}`;
  } catch {
    return null;
  }
}

/**
 * ONE own-domain rule for both doors (the room's Mark published, cvl_seo_draft_publish, cvl_seo_draft's page_url):
 * http(s) on the site's own host, www folded. A subdomain is refused: the crawl reads the site's own host, so a
 * page elsewhere could never be confirmed. A port, a user name or a password is refused too.
 * Answers { url } (the address as parsed) or { error: 'bad_url' | 'not_own_domain', site }.
 */
export function ownPageOf(siteUrl, url) {
  const host = (h) => h.toLowerCase().replace(/^www\./, '');
  let site = null;
  try { site = siteUrl ? host(new URL(String(siteUrl).includes('://') ? String(siteUrl) : `https://${siteUrl}`).hostname) : null; } catch { site = null; }
  let u;
  try { u = new URL(String(url ?? '').trim()); } catch { return { error: 'bad_url', site }; }
  if (!/^https?:$/.test(u.protocol) || u.port || u.username || u.password) return { error: 'bad_url', site };
  if (!site || host(u.hostname) !== site) return { error: 'not_own_domain', site };
  return { url: u.toString() };
}

/** CVL-482: a site template's " | Brand" — the separators whose LAST one may start one trailing segment of the title. */
const TITLE_SEPS = [' | ', ' – ', ' — ', ' - ', ' · '];
/** The page title as the draft's: itself, or without the part after its last separator (normalised already). */
const titleReads = (pageTitle, title) => {
  if (pageTitle === title) return true;
  const at = Math.max(...TITLE_SEPS.map((s) => pageTitle.lastIndexOf(s)));
  return at > 0 && pageTitle.slice(0, at).trim() === title;
};

/** The crawled page reads as the draft: the same title (or it plus one trailing brand segment) AND the same H1, both
 *  non-empty. Exact after normText; the H1 never strips. */
export function liveMatch(draft, page) {
  const title = normText(draft?.title);
  const h1 = normText(draft?.h1);
  return Boolean(title && h1 && page && titleReads(normText(page.title), title) && normText(page.h1) === h1);
}

/** What the page was when the draft was made: page_before, or no page at all for a brief draft with no page. */
export function pageBeforeOf(d) {
  if (d?.page_before) return d.page_before;
  return d?.source_kind === 'brief' && d.page_url == null ? { missing: true } : null;
}

/** A brief's own page as the brief read it (own_facts), for a new draft's page_before. null = not known. */
export function pageBeforeOfBrief(b) {
  if (b?.page_url == null) return { missing: true };
  const own = b.own_facts;
  return own ? { title: own.title ?? null, h1: (Array.isArray(own.h1) ? own.h1[0] : own.h1) ?? null } : null;
}

/** The crawl saw the draft's page shipped: it reads as the draft now, and did not when the draft was made. */
export function shipped(d, page) {
  if (!liveMatch(d, page)) return false;
  const before = pageBeforeOf(d);
  if (!before) return false;
  return Boolean(before.missing) || normText(before.title) !== normText(page.title) || normText(before.h1) !== normText(page.h1);
}

/** SQL: a position's band (rounded to a whole place), 0 = not in the top 100 / no position. */
const BAND = (p) => `(case when ${p} is null or round(${p}) > 100 then 0 when round(${p}) <= 3 then 1 when round(${p}) <= 10 then 2 when round(${p}) <= 50 then 3 else 4 end)`;

/** B1: the chain's opportunities step for one market. `rows` are unique by keyword. */
export async function saveOpportunities(q, ws, loc, rows) {
  await q(
    `insert into seo_opportunities (workspace_id, location_code, keyword, page_url, action, kind, priority, volume, difficulty, intent, position,
            impressions, reason, evidence_date, updated_at)
     select $1, $2, r.keyword, r."pageUrl", r.action, r.kind, r.priority, r.volume, r.difficulty, r.intent, r.position, r.impressions, r.reason,
            r."evidenceDate"::date, now()
       from jsonb_to_recordset($3::jsonb) as r(keyword text, "pageUrl" text, action text, kind text, priority numeric, volume int, difficulty int,
            intent text, position numeric, impressions int, reason text, "evidenceDate" text)
     on conflict (workspace_id, location_code, keyword) do update set page_url = excluded.page_url,
       action = case when seo_opportunities.acted is not null then seo_opportunities.action else excluded.action end,
       kind = excluded.kind, priority = excluded.priority, volume = excluded.volume, difficulty = excluded.difficulty, intent = excluded.intent,
       position = excluded.position, impressions = excluded.impressions, reason = excluded.reason, evidence_date = excluded.evidence_date,
       -- CVL-482 3.4: an item put off with Later comes back early when its ranking REALLY moves (deploy gate: 0479):
       -- 3+ places (Worked's rule, seo-brief-live.mjs ENOUGH.positionMove) or into another band (1–3, 4–10, 11–50,
       -- 51–100, out — seo-room-dashboard.mjs BANDS), never Google's average position wobbling by a fraction.
       later_until = case when abs(seo_opportunities.position - excluded.position) >= 3
                            or ${BAND('seo_opportunities.position')} <> ${BAND('excluded.position')}
                          then null else seo_opportunities.later_until end,
       dropped_at = null, updated_at = now()`,
    [ws, loc, JSON.stringify(rows.map((r) => ({ ...r, difficulty: r.difficulty == null ? null : Math.round(r.difficulty) })))]);
  // Rows the run no longer yields, unless the owner added or acted on them: hidden, and their first day kept.
  await q(
    `update seo_opportunities set dropped_at = now() where workspace_id = $1 and location_code = $2 and not added_by_user and acted is null
        and dropped_at is null and not (keyword = any($3::text[]))`, [ws, loc, rows.map((r) => r.keyword)]);
  for (let i = 0; i < DELETE_BATCHES; i++) {
    const gone = await q(
      `delete from seo_opportunities where workspace_id = $1 and location_code = $2 and keyword in (
         select keyword from seo_opportunities where workspace_id = $1 and location_code = $2 and dropped_at < now() - interval '${DROPPED_KEEP_DAYS} days'
          limit ${DELETE_BATCH}) returning keyword`, [ws, loc]);
    if (gone.length < DELETE_BATCH) break;
    await pause(100); // the rest after a breath; past DELETE_BATCHES they wait for the next run
  }
}

/**
 * B4: a brief draft's page is done. An improve to-do (or a brief for a page that exists) closes once the draft is
 * published; a create to-do (a brief with no page) only once `live` — the crawl found the new page matching.
 * Every market's row for the search; an off-target or already-done row is left alone. Answers what it closed.
 */
export async function closeDraft(q, ws, draft, { live }) {
  if (draft?.source_kind !== 'brief') return { brief: false, opportunities: 0 };
  const keyword = draft.source_ref;
  const opps = await q(
    `update seo_opportunities set acted = 'done', acted_at = now()
      where workspace_id = $1 and keyword = $2 and coalesce(acted, '') not in ('off-target', 'done') and dropped_at is null
        and (action = 'improve' or ($3::boolean and action = 'create')) returning keyword`, [ws, keyword, Boolean(live)]);
  const briefs = await q(
    `update seo_briefs set done_at = now() where workspace_id = $1 and keyword = $2 and done_at is null and (page_url is not null or $3::boolean)
      returning keyword`, [ws, keyword, Boolean(live)]);
  return { brief: briefs.length > 0, opportunities: opps.length };
}

const DRAFT_COLS = `id::text as id, status, title, h1, page_url, published_url, published_at, published_via, source_kind, source_ref, page_before`;

/**
 * B3: publish one of this site's drafts. Idempotent: an already-published draft at the same address is left as it
 * is (changed: false). `url` null keeps the address it has (or its page's). null when the site holds no such draft.
 * @param {(sql: string, params: unknown[]) => Promise<any[]>} q
 * @param {string} ws
 * @param {{ draftId: unknown, url?: string | null, via: 'manual' | 'crawl' }} p
 */
export async function publishDraft(q, ws, { draftId, url = null, via }) {
  const [d] = await q(`select ${DRAFT_COLS} from seo_drafts where workspace_id = $1 and id::text = $2`, [ws, String(draftId ?? '')]);
  if (!d) return null;
  const at = url ?? d.published_url ?? d.page_url ?? null;
  let row = d;
  const changed = !(d.status === 'published' && at === d.published_url);
  if (changed) {
    // CVL-482 2.1: the crawl's publish IS the page seen live (confirmed_at); a hand publish at a new address waits for
    // the next crawl's read-back (seo-brief-live.mjs). Deploy gate: confirmed_at is migration 0474.
    [row] = await q(`update seo_drafts set status = 'published', published_url = $3, published_at = now(), published_via = $4, updated_at = now(),
                            confirmed_at = case when $4 = 'crawl' then now() end
                      where workspace_id = $1 and id::text = $2 returning ${DRAFT_COLS}`, [ws, d.id, at, via]);
  }
  const closed = await closeDraft(q, ws, row, { live: via === 'crawl' });
  return { draft: row, changed, closed };
}

/**
 * B3 + B4, after a crawl lands: each draft that is not finished — not yet published, or a brief draft whose to-do
 * is still open — is held against this crawl's pages (status 200, indexable). A draft with an address is held
 * against the page at that address; a new-page draft with none (page_before missing) against every page, and only
 * ONE page reading as the draft counts (none or several: nothing). shipped() publishes it (via 'crawl', at that
 * page's address) and closes its to-do; anything less leaves it alone.
 * At most DRAFTS_PER_CRAWL a crawl, in a rotation: the waiting drafts in id order, from (finished crawls × the cap)
 * round, so each crawl takes the next window and every waiting draft is checked within ⌈waiting / cap⌉ crawls.
 * `rows` loads the crawl's rows, and only when a draft is waiting, so a site with none reads nothing from the crawler.
 */
export async function publishShippedDrafts(q, ws, rows) {
  const drafts = await q(
    `with w as (
       select d.id, row_number() over (order by d.id) - 1 as n, count(*) over () as total
         from seo_drafts d where d.workspace_id = $1
          and (coalesce(d.published_url, d.page_url) is not null or (d.source_kind = 'brief' and d.page_url is null))
          and (d.status <> 'published' or (d.source_kind = 'brief' and (
               exists (select 1 from seo_briefs b where b.workspace_id = d.workspace_id and b.keyword = d.source_ref and b.done_at is null)
            or exists (select 1 from seo_opportunities o where o.workspace_id = d.workspace_id and o.keyword = d.source_ref and o.dropped_at is null
                          and o.action in ('improve', 'create') and coalesce(o.acted, '') not in ('off-target', 'done')))))),
     turn as (select count(*)::bigint as k from seo_audit_runs where workspace_id = $1 and status = 'done')
     select ${DRAFT_COLS.replace(/(^|, )/g, '$1d.')} from seo_drafts d join w on w.id = d.id, turn
      where ((w.n - (turn.k * ${DRAFTS_PER_CRAWL}) % w.total) + w.total) % w.total < ${DRAFTS_PER_CRAWL}`, [ws]);
  if (drafts.length === 0) return { checked: 0, published: 0 };
  const byUrl = new Map();
  for (const r of await rows()) {
    if ((r?.statusCode ?? 200) !== 200 || r.indexable === false) continue;
    const k = urlKey(r.url);
    if (k && !byUrl.has(k)) byUrl.set(k, r);
  }
  let published = 0;
  for (const d of drafts) {
    let at = d.published_url ?? d.page_url;
    let page = at ? byUrl.get(urlKey(at)) : null;
    if (!at) {
      if (!pageBeforeOf(d)?.missing) continue;
      const found = [...byUrl.values()].filter((r) => liveMatch(d, r));
      if (found.length !== 1) continue;
      [page] = found;
      at = page.url;
    }
    if (!shipped(d, page)) continue;
    if (d.status === 'published') {
      await closeDraft(q, ws, d, { live: true });
      await q(`update seo_drafts set confirmed_at = now() where workspace_id = $1 and id::text = $2 and confirmed_at is null`, [ws, d.id]); // CVL-482 2.1 (0474)
    }
    else { await publishDraft(q, ws, { draftId: d.id, url: at, via: 'crawl' }); published++; }
  }
  return { checked: drafts.length, published };
}
