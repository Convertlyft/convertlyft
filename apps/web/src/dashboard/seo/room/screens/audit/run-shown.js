// S1a (owner ruling 2026-10-15 Q7): a list re-check is never the crawl Site audit opens on.
// CVL-388 S3: neither is a 0-page run, a crawl still running or one that failed. The read
// (seo-sql.mjs SEO_AUDIT_SQL) sends `full`, the newest full crawl (seo-full-crawl.mjs), whenever the
// newest run is not one; that is the one shown, and the newer run is named beside it.
import { auditTruth, isFullCrawl } from '../../../../../../seo-full-crawl.mjs';
import { fmtDate, fmtTime } from '../../format.js';
import { withSetAside } from '../../../set-aside.js'; // .js: the SEO server loads this file too (CVL-500 B)

/** What the newer run is, for the note beside the full crawl. */
function kindOf(run) {
  // CVL-388 (2026-10-22): a re-check still running is not one that "ran".
  if (run.source === 'list') return run.status === 'posted' ? 'list-running' : 'list';
  if (run.status === 'failed') return 'failed';
  if (run.status !== 'done') return 'running';
  return 'empty';
}

/** { shown, recheck, newer }: the run Site audit renders, the newer run beside it (or null), and what that one is. */
export function auditRunShown(data) {
  const latest = data?.latest ?? null;
  const full = data?.full ?? null;
  // CVL-444 S2 (seo_digest_audit_truth, read by the server into `setAside`): the pages What to do sets aside
  // as deliberate (cart, checkout, account, thank-you, search) are not counted here either.
  const truth = data?.setAside === true ? (run) => withSetAside(run) : (run) => run;
  // pp972: the list, the tile and the counts read the crawl's true issues (seo-audit-noise.mjs trueRun).
  if (!latest || isFullCrawl(latest) || !full) return { shown: truth(auditTruth(latest)), recheck: null, newer: null };
  // A re-check of listed pages clears what it no longer finds on them (withRecheck).
  return { shown: truth(auditTruth(full, latest)), recheck: latest, newer: kindOf(latest) };
}

export function newerRunLine(newer, run, cleared = 0, fewer = 0) {
  const when = run?.finishedAt ?? run?.startedAt;
  const at = when ? `${fmtDate(when)}, ${fmtTime(when)}` : 'just now';
  // pp972: "off the list" only for an issue gone from every page; one left on some pages is "on fewer pages".
  const off = cleared ? ` It no longer finds ${cleared === 1 ? '1 issue' : `${cleared} issues`} on the pages it read, so ${cleared === 1 ? 'that is' : 'those are'} off the list below.` : '';
  const less = fewer ? ` ${fewer === 1 ? '1 issue is' : `${fewer} issues are`} now on fewer pages.` : '';
  if (newer === 'list-running') return 'A re-check of listed pages is running now. This is your last full crawl; the list updates by itself when the re-check is done.';
  if (newer === 'list') return `A re-check of listed pages ran ${at}.${off}${less} This is your last full crawl; the re-check is in History.`;
  if (newer === 'empty') return `The crawl of ${at} read no pages, so this is still your last full crawl. Check the address and that the site lets crawlers in, then crawl again.`;
  return 'A new crawl is running. This is your last full crawl until it finishes.';
}

/** [gone from every page, still on some pages] among the issues a re-check cleared pages of. */
export function clearedCounts(run) {
  const left = new Set((run?.summary?.issues ?? []).map((i) => String(i.issueId ?? i.id)));
  const ids = [...new Set((run?.summary?.cleared ?? []).map((c) => String(c.issueId)))];
  return [ids.filter((id) => !left.has(id)).length, ids.filter((id) => left.has(id)).length];
}
