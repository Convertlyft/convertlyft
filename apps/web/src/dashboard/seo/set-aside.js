// CVL-444 S2: THE PAGES SET ASIDE AS DELIBERATE, one rule for Site audit and the weekly digest (What to do).
// A crawl problem on the cart, a checkout, an account page, a thank-you page or the site's search results is
// usually there on purpose (owner Q4, #6), so it is not counted against the site. Decided by the address only
// (packages/db/src/insight/page-intent.ts deliberateKind): the model's "this noindex looks deliberate" waits for
// S29's floor, and Arabic pages for S3. Both readers count an issue the same way from the same pages, so a
// to-do's "Show me" lands on a card with the same page count.
import { deliberateKind } from '../../../../../packages/db/src/insight/page-path.mjs'; // plain JS: the SEO server reads this too (CVL-500 B)

const urlOf = (r) => (typeof r === 'string' ? r : typeof r?.url === 'string' ? r.url : null);

/** Whether a page's crawl problems are set aside by its address. */
export const setAsideByAddress = (url) => Boolean(url && deliberateKind(url));

/**
 * One issue less the pages set aside: its samples (and evidence) without them, and its page count less them.
 * When the samples are every page it is on, the count is what is left; otherwise the crawler's count less the
 * set-aside samples (the rest are not seen here). `setAside` says how many. Null when nothing is left.
 */
export function issueLessSetAside(issue) {
  const samples = Array.isArray(issue?.samples) ? issue.samples : [];
  const reported = Math.max(0, Number(issue?.pageCount) || 0);
  const aside = samples.filter((s) => setAsideByAddress(urlOf(s)));
  if (aside.length === 0) return issue;
  const kept = samples.filter((s) => !aside.includes(s));
  const pageCount = samples.length >= reported ? kept.length : Math.max(0, reported - aside.length);
  if (pageCount === 0) return null;
  const gone = new Set(aside.map(urlOf));
  const evidence = issue.evidence && typeof issue.evidence === 'object'
    ? Object.fromEntries(Object.entries(issue.evidence).filter(([p]) => !gone.has(p))) : issue.evidence;
  return { ...issue, samples: kept, pageCount, setAside: aside.length, ...(evidence === undefined ? {} : { evidence }) };
}

/** A run whose issues are counted less the pages set aside (an issue on set-aside pages only is gone). */
export function withSetAside(run) {
  if (!run?.summary || !Array.isArray(run.summary.issues)) return run;
  return { ...run, summary: { ...run.summary, issues: run.summary.issues.map(issueLessSetAside).filter(Boolean) } };
}
