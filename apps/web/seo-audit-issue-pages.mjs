// CVL-461 S11 — EVERY AFFECTED PAGE, WITH ITS VALUE.
//
// GET /seo/audit/issue-pages?ws=&run=<seo_audit_runs.id>&issue=<id>&offset=<n>
//
// Site audit's drawer listed at most 10 sample pages and no values. This pages through every page the crawl stored
// the finding on (the crawler's issue-pages door), PAGE_SIZE a read, each with the value the crawler kept for it
// there (S22 evidence; spider `value`), for "Now: <value>". A page with no kept value says nothing — never invented.
//
//   -> { enabled: true, issueId, total, offset, pages: [{ url, value? }], next: <offset> | null }
//   -> { enabled: false } while seo_issue_pages_all is off: the drawer keeps its sample list, as before.
import { SpiderError, hasSpiderCredentials, spiderCall } from './seo-spider-client.mjs';
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

export const ISSUE_PAGES_ALL_FLAG = 'seo_issue_pages_all';
export const PAGE_SIZE = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISSUE_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

export function createAuditIssuePagesRoute({ pool, env, isFlagOn }) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };
  return async function handleIssuePages(res, ws, params) {
    if (!(isFlagOn && await isFlagOn(pool, ISSUE_PAGES_ALL_FLAG))) return json(res, 200, { enabled: false });
    const runId = params.get('run') ?? '';
    const issueId = params.get('issue') ?? '';
    const offset = Math.max(0, Math.trunc(Number(params.get('offset') ?? 0)) || 0);
    if (!UUID_RE.test(runId)) return json(res, 400, { error: 'bad_run' });
    if (!ISSUE_ID_RE.test(issueId)) return json(res, 400, { error: 'bad_query', field: 'issue' });
    // The run is this workspace's own row; the crawler is asked under the workspace's tenant.
    const { rows } = await pool.query('select task_id, provider from seo_audit_runs where id = $1 and workspace_id = $2', [runId, ws]);
    const run = rows[0];
    if (!run?.task_id || run.provider !== 'spider') return json(res, 404, { error: 'not_found' });
    if (!hasSpiderCredentials(env)) return json(res, 503, { error: 'crawler_not_configured' });
    let out;
    try {
      const qs = new URLSearchParams({ runId: String(run.task_id), issueId, limit: String(PAGE_SIZE), offset: String(offset) });
      out = await spiderCall(env, `/api/crawl/issue-pages?${qs.toString()}`, { ws, timeoutMs: 30_000 });
    } catch (error) {
      if (error instanceof SpiderError && error.status === 404) return json(res, 404, { error: 'not_found' });
      return json(res, 502, { error: 'crawler_unavailable', reason: 'The crawler did not hand back these pages just now. Nothing about the site was concluded from that.' });
    }
    const total = Number(out?.total ?? 0);
    const pages = (Array.isArray(out?.rows) ? out.rows : [])
      .filter((r) => typeof r?.url === 'string')
      .map((r) => (typeof r.value === 'string' && r.value !== '' ? { url: r.url, value: r.value } : { url: r.url }));
    const next = offset + pages.length < total && pages.length > 0 ? offset + pages.length : null;
    return json(res, 200, { enabled: true, issueId, total, offset, pages, next });
  };
}
