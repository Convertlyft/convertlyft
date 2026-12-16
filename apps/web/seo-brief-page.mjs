// CVL-482 1.1 (owner Q2, 2026-10-24): "Refresh this page" — a content brief LOCKED to the page that lost views.
//   - The press names the page (the Overview's move, the room, cvl_seo_make_brief page_url); it must be on the site's
//     own domain (seo-page-done.mjs ownPageOf, the one rule both doors use).
//   - With no search to plan for, the brief takes the page's own title from the newest full crawl as its topic.
//   - seo_briefs.locked_page (0467) keeps page_url fixed across every rebuild (seo-flow-briefs.mjs advance).
//   - The brief names the searches that lost the page the most views: last 28 days against the 28 before, from the
//     stored Search Console days (seo_gsc_query_day). Without stored search days it says the page's own loss only.
// Briefs stay unique per (site, market, search): a locked brief IS that search's brief, on the named page. A search
// whose brief is already locked to another page is refused with the reason, never moved.
import { ownPageOf } from './seo-page-done.mjs';
import { FULL_CRAWL_SQL } from './seo-full-crawl.mjs';
import { spiderPageFacts } from './seo-spider-client.mjs';
import { lostByPage, LOST_SEARCHES } from './seo-moves.mjs';
import { marketOf } from './seo-room-reads.mjs';
import { norm } from './seo-flow-text.mjs';

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const q = async (db, sql, params) => rowsOf(await db.query(sql, params));
const pathOf = (url) => { try { return new URL(url).pathname || '/'; } catch { return String(url ?? ''); } };

/** The pressed page as stored (the address without its fragment), or the refusal a press answers with. */
export async function pressedPage(db, ws, url) {
  const [w] = await q(db, `select site_url from workspaces where id = $1`, [ws]);
  const own = ownPageOf(w?.site_url ?? '', url);
  if (own.error === 'bad_url') return { refused: { _status: 400, error: 'bad_url', reason: 'Name the page by its full address, starting with https://' } };
  if (own.error) return { refused: { _status: 400, error: 'not_own_domain', reason: `The page must be on your own site${own.site ? ` (${own.site})` : ''}.` } };
  return { page: own.url.split('#')[0] };
}

/**
 * The page's title as the newest full crawl read it, as a search: the part before a " | Brand" or " - Brand" tail
 * when that leaves two words or more. null when no crawl has read the page.
 */
export async function pageTopic(db, ws, page, { spider = { spiderPageFacts }, env = process.env } = {}) {
  const [audit] = await q(db, `select task_id from seo_audit_runs where workspace_id = $1 and ${FULL_CRAWL_SQL} and task_id is not null order by finished_at desc nulls last limit 1`, [ws]);
  if (!audit) return null;
  const facts = await spider.spiderPageFacts(env, { ws, runId: audit.task_id, url: page }).catch(() => null);
  const title = String(facts?.title ?? '').trim();
  const head = title.split(/\s[|–—-]\s/)[0];
  return norm(head.split(/\s+/).length >= 2 ? head : title) || null;
}

/** The refusal when this search's brief is locked to another page; null when the press may lock it here. */
export function lockedElsewhere(brief, page, keyword) {
  // Deploy gate: brief.locked_page is seo_briefs.locked_page, migration 0467 (applied before this code is live).
  if (!brief?.locked_page || brief.page_url === page) return null;
  return { _status: 409, error: 'locked_to_another_page', reason: `The brief for “${keyword}” is already locked to ${pathOf(brief.page_url)}. Open that brief from Content briefs instead.` };
}

/**
 * What the page lost: its Google views in the last 28 days and the 28 before (gsc_page_day), and the searches that
 * lost it the most (top LOST_SEARCHES). `searches` is null when no search day of the page is stored: say the page's
 * loss only. null without Search Console days.
 */
export async function pageLoss(db, ws, page) {
  const [last] = await q(db, `select max(day)::text as day from gsc_page_day where workspace_id = $1 and search_type = 'web'`, [ws]);
  if (!last?.day || !page) return null;
  const key = String(page).split('?')[0];
  const [p] = await q(db,
    `select coalesce(sum(impressions) filter (where day > $2::date - 28), 0)::int as views,
            coalesce(sum(impressions) filter (where day <= $2::date - 28), 0)::int as before,
            array_agg(distinct page) as raw -- the stored addresses (with any ?query), which lostByPage matches as they are
       from gsc_page_day where workspace_id = $1 and search_type = 'web' and day > $2::date - 56 and day <= $2::date and split_part(page, '?', 1) = $3`,
    [ws, last.day, key]);
  const lost = await lostByPage(db, ws, p?.raw?.length ? p.raw : [key], last.day);
  return { views: p?.views ?? 0, before: p?.before ?? 0, to: last.day, searches: lost[key] ? lost[key].slice(0, LOST_SEARCHES) : null };
}

/**
 * GET /seo/brief with the page lock: `page` reads the brief locked to that page (whatever its search); a keyword read
 * of a locked brief says so too. Either way a locked brief carries `locked: true` and `lost` (pageLoss). A page with
 * no locked brief yet answers status 'none' with the page, so the room offers to make it.
 */
export async function readBriefLocked(db, ws, p, readBrief) {
  const page = typeof p?.page === 'string' && p.page ? p.page : null;
  let keyword = p?.keyword;
  if (page) {
    const market = await marketOf(db, ws, p.market);
    // Deploy gate: seo_briefs.locked_page is migration 0467; it must be applied before this code is live.
    const [b] = await q(db, `select keyword from seo_briefs where workspace_id = $1 and location_code = $2 and locked_page and page_url = $3 order by updated_at desc limit 1`, [ws, market, page]);
    if (!b) {
      return { keyword: norm(keyword) || null, market, status: 'none', page, locked: true, lost: await pageLoss(db, ws, page),
        topUrls: [], checklist: [], groups: null, suggestions: null, generatedAt: null };
    }
    keyword = b.keyword;
  }
  const out = await readBrief(db, ws, { ...p, keyword });
  if (!out?.briefId) return out;
  // Deploy gate: seo_briefs.locked_page is migration 0467; it must be applied before this code is live.
  const [l] = await q(db, `select locked_page from seo_briefs where workspace_id = $1 and id = $2`, [ws, out.briefId]);
  return l?.locked_page ? { ...out, locked: true, lost: await pageLoss(db, ws, out.page) } : { ...out, locked: false };
}
