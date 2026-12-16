// PT13 (Page types epic, F-Q9): the held-back footer's "N pages not counted — Sort them →" line,
// its link and the footer's [Show it/them] words. Kept OUT of heldBack.js on purpose: heldBack.js is
// reached from the dashboard's entry chunk (insightActions → chanceCount), and this is read only by
// What to do (WhatToDo.jsx, a lazy room), so it and the page-type words it needs load with that room.
// Pure: no fetch, no JSX. Pinned by apps/web/tests/what-to-do-not-counted.test.ts.
//
// Its words are said here rather than imported from pageTypesCopy.js: that file is the Page types
// room's own chunk, and What to do importing it would add a preload to the dashboard entry chunk.

import { ROOMS } from '../../../../../packages/db/src/owner-words';

const plural = (n, one, many) => (n === 1 ? one : many);

/** F-Q9: the route key of the Page types room (its Needs you lane is on top, `?lane=needs_you`). */
export const PAGE_TYPES_ROUTE = 'page-types';
export const SORT_THEM = 'Sort them →';
export const SORT_THEM_LABEL = `Sort them: open the Needs you lane in ${ROOMS.pageTypes.menu}`;
const notCountedText = (n) => `${Number(n).toLocaleString('en-US')} ${plural(n, 'page', 'pages')} not counted`;

/**
 * The footer's lines with the not-counted line added (before the "numbers disagreed" line), when
 * the run counted any. Needs-you pages whose findings no page type judged; the count is the run's own.
 * @param {{ kind: string }[]} lines footerLines(run)
 * @returns {{ kind: string, text: string, pages?: string[], more?: number, action?: { label: string, ariaLabel: string, page: string, params: Record<string, string> } }[]}
 */
export function withNotCounted(lines, run) {
  const b = run?.suppressedBreakdown;
  const n = Number(b?.notCounted?.n) || 0;
  if (n <= 0) return lines;
  const pages = b.notCounted.pages ?? [];
  const line = {
    kind: 'not_counted',
    pages,
    more: Math.max(0, n - pages.length),
    action: { label: SORT_THEM, ariaLabel: SORT_THEM_LABEL, page: PAGE_TYPES_ROUTE, params: { lane: 'needs_you' } },
    text: `${notCountedText(n)} — ${plural(n, 'it needs', 'they need')} a page type from you.`,
  };
  const at = lines.findIndex((l) => l.kind === 'disagreed');
  return at < 0 ? [...lines, line] : [...lines.slice(0, at), line, ...lines.slice(at)];
}

/** A plain left click on the footer's link stays in the app; with a modifier or another button it
 *  is the browser's (new tab, new window). */
export const plainClick = (e) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** The [Show them] toggle's words for a line of `n` pages. */
export function showToggle(n, open) {
  return `${open ? 'Hide' : 'Show'} ${plural(n, 'it', 'them')}`;
}
