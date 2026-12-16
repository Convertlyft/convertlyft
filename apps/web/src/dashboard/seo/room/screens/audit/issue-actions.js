// CVL-388 (owner bug 2026-10-22): the drawer's two presses that take time — "Check again" and "Write the fix" —
// held ABOVE the drawer, so closing and opening it keeps what is happening and what came back. While a re-check
// runs, the audit is read again every few seconds (the read is what moves the run on: seo-audit-poll.mjs runs on
// GET /seo/audit), so the answer lands in the drawer and the list by itself.
// Review #1465: kept per workspace; a re-check's answer is settled once seen (a later run never undoes it); the
// poll stops when nothing waits, and after 10 minutes at most (recheck.js RECHECK_DEADLINE_MS); a call that throws
// is said, with Try again. Round 2: settled from the re-check's own row (recheckRun), only this workspace's entries;
// a press that hangs is given up after 30 s; a running list run found on reload polls only while its pages' issue is open.
import * as React from 'react';
import { roomAction } from '../../api';
import { seoAction } from '../../../seoApi';
import { visibleInterval } from '../../../../internals/visible-interval';
import { issueTitle } from '../../../copy-table';
import { RECHECK_DEADLINE_MS, foundAfter, recheckState } from './recheck';
import { sendFunnelStep, verdictOf } from '../../../../internals/fix-funnel-track';

const CHECK_POLL_MS = 5_000;
const SEND_TIMEOUT_MS = 30_000;
const issueKey = (issue) => String(issue?.issueId ?? issue?.title ?? '');
const NO_ANSWER = 'The SEO service did not answer. Nothing changed on your site.';

export function useIssueActions({ ws, latest, recheckRun = null, open = null, refresh }) {
  const [checks, setChecks] = React.useState({});
  const [fixes, setFixes] = React.useState({});
  const [now, setNow] = React.useState(() => Date.now());
  const refreshRef = React.useRef(refresh);
  refreshRef.current = refresh;
  const tickRef = React.useRef(null);
  const keyOf = (issue) => `${ws}|${issueKey(issue)}`;
  const stateOf = (entry) => recheckState({ issueId: entry.issueId, samples: entry.urls }, { pending: entry, latest, recheckRun, now });

  // Settle each re-check once its answer (or its deadline) is seen.
  React.useEffect(() => {
    const live = Object.entries(checks).filter(([k, e]) => k.startsWith(`${ws}|`) && (e.phase === 'started' || e.phase === 'unanswered'));
    // An unanswered press whose run a read found becomes that run's press (so a later crawl never loses it).
    const found = live.filter(([, e]) => e.phase === 'unanswered').map(([k, e]) => [k, foundAfter(e, [latest, recheckRun])]).filter(([, r]) => r);
    const done = live.map(([k, e]) => [k, stateOf(e)]).filter(([, st]) => st && st.kind !== 'checking');
    // CVL-461 S5 — the fix funnel: each press's answer, once (it settles here exactly once).
    for (const [k, st] of done) void sendFunnelStep('recheck_verdict', ws, { issue: checks[k]?.issueId, ...verdictOf(st) });
    if (found.length || done.length) {
      setChecks((c) => ({ ...c, ...Object.fromEntries(found.map(([k, r]) => [k, { ...c[k], phase: 'started', runId: r.taskId }])),
        ...Object.fromEntries(done.map(([k, st]) => [k, { ...c[k], phase: 'settled', state: st }])) }));
    }
  }); // every render: cheap, and settles the moment a read lands

  const mine = Object.entries(checks).filter(([k]) => k.startsWith(`${ws}|`)).map(([, e]) => e);
  // Found on a reload (nothing pressed here): polled only while the drawer is open on one of the pages it reads.
  // Round 3: the re-check row too, while a newer crawl that has not finished is the latest run.
  const run = latest?.source === 'list' ? latest : latest?.status !== 'done' && recheckRun?.source === 'list' ? recheckRun : null;
  const listed = run?.summary?.run?.config?.listUrls ?? [];
  const reloadedRun = !checks[keyOf(open)] && run?.status === 'posted' && (open?.samples ?? []).some((u) => listed.includes(u))
    && now - Date.parse(run.startedAt) <= RECHECK_DEADLINE_MS;
  const waiting = mine.some((e) => ['sending', 'started', 'unanswered'].includes(e.phase)) || reloadedRun;
  // Each read while a press is unanswered is counted: two with no run for these pages, and it did not start.
  const tick = () => { setNow(Date.now()); setChecks((c) => (Object.values(c).some((e) => e.phase === 'unanswered')
    ? Object.fromEntries(Object.entries(c).map(([k, e]) => [k, e.phase === 'unanswered' ? { ...e, polls: (e.polls ?? 0) + 1 } : e])) : c)); refreshRef.current?.(); };
  tickRef.current = tick;
  React.useEffect(() => (waiting ? visibleInterval(() => tickRef.current?.(), CHECK_POLL_MS) : undefined), [waiting]);

  const checkAgain = async (issue, urls) => {
    const k = keyOf(issue);
    const pressedAt = Date.now();
    setChecks((c) => ({ ...c, [k]: { phase: 'sending', urls, issueId: issue.issueId } }));
    let r = { status: 0, body: null };
    const gaveUp = new AbortController();
    const timer = setTimeout(() => gaveUp.abort(), SEND_TIMEOUT_MS);
    // CVL-461 S9: every affected page, through the crawler's re-check when seo_recheck_v2 is on; else the list crawl.
    try { r = await seoAction('recheck-issue', ws, { urls, issueId: issue.issueId }, { signal: gaveUp.signal }); } catch { /* said below */ } finally { clearTimeout(timer); }
    const started = r.status === 200 && r.body?.status === 'started' && r.body.taskId;
    // Round 3: given up after 30 s is not "did not start" — the request may have reached the server.
    const unanswered = !started && gaveUp.signal.aborted;
    setNow(Date.now());
    setChecks((c) => ({ ...c, [k]: started ? { phase: 'started', urls, issueId: issue.issueId, runId: r.body.taskId, at: pressedAt }
      : unanswered ? { phase: 'unanswered', urls, issueId: issue.issueId, at: pressedAt, polls: 0 }
        : { phase: 'refused', urls, issueId: issue.issueId, reason: r.body?.reason ?? NO_ANSWER } }));
    if (started || unanswered) refreshRef.current?.();
    return Boolean(started || unanswered); // CVL-482 3.6: the button's own pressed state (a refusal is said below it)
  };

  const writeFix = async (issue, pageUrl) => {
    const k = `${keyOf(issue)}|${pageUrl}`;
    setFixes((f) => ({ ...f, [k]: { phase: 'writing' } }));
    let r = { ok: false, reason: NO_ANSWER };
    try { r = await roomAction('draft-from-issue', ws, { issueId: issue.issueId ?? issue.title, pageUrl, title: issueTitle(issue) }); } catch { /* said below */ }
    setFixes((f) => ({ ...f, [k]: r.ok
      ? { phase: 'done', written: r.body?.written ?? {}, draftId: r.body?.draftId ?? null }
      : { phase: 'refused', reason: r.reason ?? 'Nothing was written.' } }));
    return r.ok;
  };

  return {
    checkAgain,
    writeFix,
    recheckOf: (issue) => recheckState(issue, { pending: checks[keyOf(issue)] ?? null, latest, recheckRun, now }),
    fixOf: (issue, pageUrl) => fixes[`${keyOf(issue)}|${pageUrl}`] ?? null,
  };
}
