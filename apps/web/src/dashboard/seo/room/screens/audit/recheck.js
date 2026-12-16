// CVL-388 (owner bug 2026-10-22): "Check again — I press it and nothing happens, just a pop up below."
// The re-check of an issue's pages, as the drawer shows it: what this tab pressed (`pending`, kept above the
// drawer so closing it loses nothing) read together with the audit read's newest run. The read is the truth: a
// list re-check (source 'list') carries the pages it read (summary.run.config.listUrls) and what it still found
// (summary.issues), so a reload shows the last answer too. Pure; IssueDrawer.jsx draws it.
import { fmtTime, pathOf } from '../../format';

const flaggedBy = (run, issueId) => new Set((run?.summary?.issues ?? [])
  .filter((i) => String(i.issueId ?? i.id) === String(issueId)).flatMap((i) => i.samples ?? []));
// The pages a list run reads: stamped on the row when it starts (seo-actions-audit.mjs), then the crawler's own.
const readBy = (run) => (Array.isArray(run?.summary?.run?.config?.listUrls) ? run.summary.run.config.listUrls : []);
/** Round 3: the press's own run, found by its pages and its start (a minute's grace for the two clocks). */
export function foundAfter(pending, runs) {
  return runs.find((r) => r?.source === 'list' && Date.parse(r.startedAt) >= pending.at - 60_000
    && readBy(r).some((u) => pending.urls.includes(u))) ?? null;
}
const NOT_FOUND = 'No answer came back, and no check of these pages started. Nothing changed on your site.';
const NONE_READ = 'None of these pages answered the re-check, so nothing changed.';
/** Review #1465 (2): a re-check not confirmed in 10 minutes is said, never "Checking…" forever. */
export const RECHECK_DEADLINE_MS = 10 * 60_000;
const UNCONFIRMED = { kind: 'failed', reason: null, started: true, unconfirmed: true };
const late = (since, now) => Number.isFinite(since) && now - since > RECHECK_DEADLINE_MS;

/**
 * null (never re-checked), or one of
 *   { kind: 'checking', urls }                         pressed, or the re-check is running
 *   { kind: 'result', at, fixed: [url], still: [url] } the re-check's answer for this issue's pages
 *   { kind: 'failed', reason, started, unconfirmed? }  it could not start, did not finish, or was not confirmed in time
 * `pending` is what this tab pressed (issue-actions.js): sending, started (runId, at), refused, or settled (its
 * answer kept, so a later run never turns it back into "Checking…").
 * @param {{ issueId?: string, samples?: string[] } | null} issue
 * `recheckRun` is the newest list run, read from its own row (the audit read's recheckRun): a press is settled from it even
 * when a newer full crawl is already the latest run (#1465 review).
 * @param {{ pending?: any, latest?: any, recheckRun?: any, now?: number }} at
 */
export function recheckState(issue, { pending = null, latest = null, recheckRun = null, now = Date.now() } = {}) {
  if (!issue) return null;
  if (pending?.phase === 'settled') return pending.state;
  if (pending?.phase === 'sending') return { kind: 'checking', urls: pending.urls };
  if (pending?.phase === 'refused') return { kind: 'failed', reason: pending.reason, started: false };
  // Round 3 (#1465): a press with no answer in 30 s may still have made a run. A list run of these pages that
  // started after the press is that run; none after two reads, and it did not start.
  if (pending?.phase === 'unanswered') {
    const found = foundAfter(pending, [latest, recheckRun]);
    if (found) return recheckState(issue, { pending: { ...pending, phase: 'started', runId: found.taskId }, latest, recheckRun, now });
    return pending.polls >= 2 ? { kind: 'failed', reason: NOT_FOUND, started: false } : { kind: 'checking', urls: pending.urls, unanswered: true };
  }
  const own = pending?.runId ? [latest, recheckRun].find((r) => r?.source === 'list' && r.taskId === pending.runId) ?? null : null;
  // No press here: the newest list run, or (round 3) the re-check row when a newer crawl that has not finished is latest.
  const fallback = !pending && recheckRun?.source === 'list' && (latest?.status !== 'done' || Date.parse(recheckRun.startedAt) > Date.parse(latest.startedAt)) ? recheckRun : null;
  const list = own ?? (latest?.source === 'list' ? latest : fallback);
  const ours = Boolean(own);
  // Pressed here, and the read has not caught up with that run yet.
  if (pending?.phase === 'started' && !ours) return late(pending.at, now) ? UNCONFIRMED : { kind: 'checking', urls: pending.urls };
  if (!list) return null;
  const read = readBy(list);
  const samples = issue.samples ?? [];
  // Without a press here, the newest re-check counts for this issue only if it read one of its pages.
  if (!ours && !read.some((u) => samples.includes(u))) return null;
  if (list.status === 'failed') return { kind: 'failed', reason: list.summary?.reason ?? list.summary?.run?.error ?? null, started: true };
  if (list.status !== 'done') {
    return late(ours ? pending.at : Date.parse(list.startedAt), now) ? UNCONFIRMED : { kind: 'checking', urls: ours ? pending.urls : read.filter((u) => samples.includes(u)) };
  }
  const flagged = flaggedBy(list, issue.issueId);
  const urls = (ours ? pending.urls : samples).filter((u) => read.length === 0 || read.includes(u));
  // CVL-461 S9: a re-check that read other pages but none of these says so — never "fixed" for pages it did not read.
  if (urls.length === 0) return { kind: 'failed', reason: NONE_READ, started: true };
  return { kind: 'result', at: list.finishedAt ?? null, fixed: urls.filter((u) => !flagged.has(u)), still: urls.filter((u) => flagged.has(u)) };
}

/** "/demo", "/a and /b", "/a, /b, /c and 2 more". */
export function pagesLine(urls) {
  const p = urls.map(pathOf);
  if (p.length <= 1) return p[0] ?? '';
  if (p.length <= 3) return `${p.slice(0, -1).join(', ')} and ${p[p.length - 1]}`;
  return `${p.slice(0, 3).join(', ')} and ${p.length - 3} more`;
}

/**
 * The drawer's words for a re-check: { title, text, tone, retry }. A crawl of one page took 13 and 15 seconds on
 * 2026-10-22 (spider run stamps); the drawer reads the audit again every few seconds while it runs.
 */
export function recheckWords(state) {
  if (!state) return null;
  if (state.kind === 'checking' && state.unanswered) {
    return { tone: 'waiting', title: 'No answer yet — it may still be running', text: 'The SEO service has not answered for 30 seconds. We keep looking for the check of these pages; this updates by itself.' };
  }
  if (state.kind === 'checking') {
    const one = state.urls.length === 1;
    return {
      tone: 'waiting',
      title: `Checking ${one ? pathOf(state.urls[0]) : `${state.urls.length} pages`} now…`,
      text: `The crawler is opening ${one ? 'this page' : 'these pages'} again and reading ${one ? 'it' : 'them'} fresh. `
        + `${one ? 'One page takes' : 'This takes'} about a minute. You can close this: the answer shows here, and the list updates by itself.`,
    };
  }
  if (state.kind === 'failed' && state.unconfirmed) {
    return { tone: 'failed', retry: true, title: 'We could not confirm the re-check', text: 'It has not answered in 10 minutes. Nothing changed on your site. Try again.' };
  }
  if (state.kind === 'failed') {
    return {
      tone: 'failed',
      retry: true,
      title: state.started ? 'The check did not finish' : 'The check did not start',
      text: state.reason ? `${state.reason}${/[.!?]$/.test(state.reason) ? '' : '.'}` : 'Nothing changed on your site. Try again in a minute.',
    };
  }
  const at = state.at ? ` Checked again at ${fmtTime(state.at)}.` : '';
  if (state.still.length === 0) {
    return { tone: 'fixed', title: `Fixed on ${pagesLine(state.fixed)}: the check no longer finds this problem.`, text: `${at.trim()} It is off the list.`.trim() };
  }
  const fixed = state.fixed.length ? ` Fixed on ${pagesLine(state.fixed)}.` : '';
  return {
    tone: 'still',
    title: `Still found on ${pagesLine(state.still)}.`,
    text: `${at.trim()}${fixed} Once your change is live on the site, press Check again.`.trim(),
  };
}
