// CVL-461 S11: every page a finding is on, with the value the crawler kept for it (GET /seo/audit/issue-pages,
// seo-audit-issue-pages.mjs), PAGE_SIZE at a time. `enabled: false` (seo_issue_pages_all off, no run, no answer
// yet) and the drawer keeps its sample list, as before.
//
// THE SAME PAGES THE COUNT COUNTS (pp972): a page set aside as deliberate (cart, checkout, account, thank-you,
// search; set-aside.js — only while the count sets them aside, `setAside`), a link check's page that says only bot
// walls (seo-audit-noise.mjs trueIssues), or one cleared by a later re-check (`cleared`, withRecheck) is not listed.
import * as React from 'react';
import { setAsideByAddress } from '../../../set-aside';
import { botWalledOnly } from '../../../../../../seo-audit-noise.mjs';

const OFF = { enabled: false, pages: [], next: null, loading: false, failed: false };

/** { enabled, pages: [{ url, value? }], next, loading, failed, more() } for one finding of one stored run. */
export function useIssuePages(ws, runId, issueId, cleared = [], { setAside = false, siteUrl = null } = {}) {
  const [state, setState] = React.useState(OFF);
  // Every reset (another finding, or new rules to filter by) is a new generation; an answer from an older one is
  // dropped, a "Show more" still in flight included.
  const generation = React.useRef(0);
  const gone = React.useMemo(() => new Set(cleared), [cleared.join('\n')]); // eslint-disable-line react-hooks/exhaustive-deps
  const load = React.useCallback(async (offset, keep, mine) => {
    if (!ws || !runId || !issueId) return;
    setState((s) => ({ ...s, loading: true, failed: false }));
    let body = null;
    try {
      const q = new URLSearchParams({ ws, run: String(runId), issue: String(issueId), offset: String(offset) });
      const res = await fetch(`/seo/audit/issue-pages?${q.toString()}`);
      body = res.ok ? await res.json() : null;
    } catch { body = null; }
    // An answer for another finding, or for the list before a reset, is dropped.
    if (generation.current !== mine) return;
    if (!body?.enabled || body.issueId !== issueId) {
      // A later page that did not load keeps what is shown, and says so; a first page that did not, the samples.
      setState((s) => (offset > 0 ? { ...s, loading: false, failed: true } : OFF));
      return;
    }
    const fresh = (body.pages ?? []).filter((p) => !(setAside && setAsideByAddress(p.url)) && !gone.has(p.url)
      && !botWalledOnly(issueId, p.value, siteUrl));
    // Nothing left to show on this page and more to come: read on, rather than a list of only a button.
    if (keep.length + fresh.length === 0 && body.next != null) { void load(body.next, [], mine); return; }
    setState({ enabled: true, pages: [...keep, ...fresh], next: body.next ?? null, loading: false, failed: false });
  }, [ws, runId, issueId, gone, setAside, siteUrl]);
  React.useEffect(() => {
    generation.current += 1;
    setState(OFF);
    void load(0, [], generation.current);
  }, [load]);
  const more = () => { if (state.next !== null && !state.loading) void load(state.next, state.pages, generation.current); };
  return { ...state, more };
}
