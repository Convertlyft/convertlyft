// CVL-388 (owner-approved 2026-10-22, after the Site audit drawer fix): a running run is named by its TYPE — seo_audit_runs.source =
// 'list' is a re-check of listed pages (0199; seo-full-crawl.mjs isFullCrawl reads the same column), never by how
// many pages it reads: a full crawl of one page is still a crawl. The pages a re-check reads ride its row from the
// press (seo-actions-audit.mjs run-list-audit), then the crawler's own config.
import { countOf } from './room/format';

export const isRecheck = (run) => run?.source === 'list';

/** "Rechecking 1 page…", "Rechecking 3 pages…"; "Crawling" for a crawl of the site. */
export function runningLabel(run) {
  if (!isRecheck(run)) return 'Crawling';
  const urls = run?.summary?.run?.config?.listUrls;
  return Array.isArray(urls) && urls.length ? `Rechecking ${countOf(urls.length, 'page')}…` : 'Rechecking listed pages…';
}
