// The cvl_seo_serp research task, its serp_id read and its this_site, out of seo-research-door.mjs (500-line ceiling).
//
// CVL-621: a result Google answers through its redirect keeps its place, by the site its breadcrumb names (url null),
// or unresolved when nothing names it; never google.com. CVL-853 (owner 8 Nov, "Breadcrumb now + task"): the live
// answer takes each address its breadcrumb names in full (url_from: breadcrumb) and queues the same search in task
// mode once; the same call with serp_id reads that page for free and stores its real addresses.
// No provider import here (seo-money-boundary): the door passes in the paid calls and the reserve, and buys only from run.
import { addressRows } from './seo-brief-serp.mjs';
import { siteFields } from './seo-serp-site.mjs';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const bad = (reason) => ({ _status: 400, error: 'bad_request', reason });
const keywordOf = (v) => {
  const k = String(v ?? '').trim().toLowerCase();
  return k && k.length <= 120 ? k : null;
};

/** CVL-621: says how many results Google answered through its redirect (the site named, the page not), or could not be read. */
export function redirectNote(organic) {
  const siteOnly = organic.filter((r) => r.url == null && r.domain).length;
  const unresolved = organic.filter((r) => r.unresolved).length;
  if (!siteOnly && !unresolved) return {};
  const parts = [
    siteOnly ? `${siteOnly} result(s) came through Google's redirect: the site is named from the result, the page address is not` : null,
    unresolved ? `${unresolved} result(s) came through Google's redirect with nothing naming the site, so they are marked unresolved` : null,
  ].filter(Boolean);
  return { redirect_note: `${parts.join('; ')}.` };
}

/** One organic row of a results page as answered (live or task page). */
const serpRow = (r) => ({
  position: r.position, url: r.url ?? null, domain: r.domain ?? null, ...(r.fromCrumb ? { url_from: 'breadcrumb' } : {}),
  ...(r.unresolved ? { unresolved: true } : {}), title: r.title ?? null, description: r.description ?? null,
});
const SERP_PENDING_NOTE = 'Google answered some results through its redirect, so their url is null. The same search is queued for a page with every address, usually ready within a few minutes: call cvl_seo_serp again with the same arguments and this serp_id. That read is free.';

export const SERP_TASK = {
  evidence: 'indexed', localised: true,
  question: (a) => {
    const keyword = keywordOf(a.keyword);
    if (!keyword) throw new Error('A search of 1 to 120 characters is required, so nothing was bought.');
    const device = a.device == null ? 'desktop' : String(a.device);
    if (device !== 'desktop' && device !== 'mobile') throw new Error('device is desktop or mobile, so nothing was bought.');
    return { keyword, device };
  },
  async buy(ctx, q, _site, { serpTask, liveSerp }) {
    const want = { keyword: q.keyword, locationCode: q.location_code, languageCode: q.language_code, device: q.device };
    const out = await liveSerp(ctx, want);
    // CVL-621: a result Google answered through its redirect keeps its place, by the site its breadcrumb names
    // (url null), or unresolved when nothing names it; never google.com. CVL-853: its address is the breadcrumb's
    // when that names the whole path (url_from: breadcrumb); the breadcrumb itself is never answered.
    const organic = addressRows(out.organic.filter((r) => isNum(r.position))).map(serpRow);
    // CVL-853: a row still without its address → queue the task page; the same call with serp_id reads it for free.
    let task = {};
    let taskCost = 0;
    if (organic.some((r) => !r.url)) {
      try {
        const posted = await serpTask.post(ctx, want);
        taskCost = isNum(posted.costUsd) ? posted.costUsd : 0;
        task = { serp_id: posted.taskId, serp_status: 'pending', serp_note: SERP_PENDING_NOTE };
      } catch {
        task = { serp_note: 'The page with every address could not be queued; the addresses here are what the live page named. refresh: true buys the search again.' };
      }
    }
    const features = (out.features ?? []).filter((f) => typeof f?.type === 'string');
    return {
      costUsd: (isNum(out.costUsd) ? out.costUsd : 0) + taskCost,
      answer: {
        organic,
        questions: out.questions.filter((x) => typeof x === 'string'),
        // Backlog 70: the page's other blocks, read off the provider's answer and nothing else.
        features,
        feature_types: [...new Set(features.map((f) => f.type))],
        ads: features.filter((f) => f.type === 'paid').length,
        ...(organic.length < 10 ? { organic_note: `The first page held ${organic.length} organic result(s); the other places were taken by the blocks in features.` } : {}),
        ...redirectNote(organic),
        ...task,
      },
    };
  },
};

/**
 * CVL-853: the task page queued with a stored results page, read by its serp_id (free). Only this workspace's own
 * answer for this same search names it; anything else is refused before the provider is asked. Done is stored,
 * so later reads carry the real addresses; pending and failed leave the live answer as it was.
 * @param deps { q, configured, serpTask, dfsCtx }
 */
export async function serpById({ q, configured, serpTask, dfsCtx }, ws, key, id) {
  if (!/^[\w-]{1,64}$/.test(id)) return bad('serp_id is the id an earlier answer gave, so nothing was read.');
  const [hit] = await q(`select result, fetched_at from seo_research_results where workspace_id = $1 and tool = 'cvl_seo_serp'
                           and args_key = $2 and result->>'serp_id' = $3`, [ws, key, id]);
  if (!hit) return bad('That serp_id is not one this site got for this search (same keyword, country, language and device), so nothing was read.');
  let result = hit.result;
  if (result.serp_status === 'pending' && configured) {
    const got = await serpTask.read(dfsCtx, id);
    if (got.serp) {
      const { redirect_note: _old, ...rest } = result;
      result = { ...rest, organic: got.serp.organic.filter((r) => isNum(r.position)).map(serpRow), serp_status: 'done', serp_note: 'The organic results are the queued page, with its own addresses.' };
      await q(`update seo_research_results set result = $4::jsonb where workspace_id = $1 and tool = 'cvl_seo_serp' and args_key = $2 and result->>'serp_id' = $3`,
        [ws, key, id, JSON.stringify(result)]);
    } else if (got.failed) {
      result = { ...result, serp_status: 'failed', serp_note: `The queued page did not come back (${got.failed}), so the live answer stands. refresh: true buys the search again.` };
    }
  }
  return { hit, result };
}

/**
 * Blind eval 2026-10-13: models asked "where does my site sit on this page?"
 * and inferred it from the list. The SERP answer says so, from this
 * workspace's own domain, at read time — so a stored answer carries it too.
 */
export async function withThisSite(q, ws, stored) {
  if (!Array.isArray(stored.organic)) return stored;
  // CVL-621: an answer stored before the fix carries Google's redirect as url and google.com as domain: read
  // through the same resolver, so no stored page ever says google.com ranks (it says unresolved).
  const organic = stored.organic.map((r) => ({ ...r, ...siteFields(r) }));
  const answer = { ...stored, organic, ...redirectNote(organic) };
  const [w] = await q(`select site_url from workspaces where id = $1`, [ws]);
  let domain = null;
  try { domain = w?.site_url ? new URL(w.site_url).hostname.replace(/^www\./, '') : null; } catch { domain = null; }
  if (!domain) return answer;
  const mine = answer.organic.find((r) => typeof r.domain === 'string' && r.domain.replace(/^www\./, '') === domain);
  return { ...answer, this_site: mine ? { domain, position: mine.position, url: mine.url } : { domain, position: null } };
}
