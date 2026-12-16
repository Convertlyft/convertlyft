import { adminFetch } from './api.js';

// The Judgements tab (bug-hardening R5): the page's pure logic. Every number comes from the
// server's payload; label and colour travel together (voice.md).

/** The estimate's confidence as a percentage, or a dash when none was sent. */
export function confidenceText(c) {
  return c === null || c === undefined ? '—' : `${Math.round(c * 100)}%`;
}

/** "2 of 3 judged · 1 right · 1 wrong" — from the server's counts, never typed here. */
export function countsLine(counts) {
  if (!counts) return '';
  return `${counts.judged} of ${counts.total} judged · ${counts.right} right · ${counts.wrong} wrong`;
}

/** Right / Wrong / Not judged for one row, with its MUI colour. */
export function verdict(row) {
  if (row?.truth === null || row?.truth === undefined) return { label: 'Not judged', color: 'default' };
  return row.truth === row.predicted ? { label: 'Right', color: 'success' } : { label: 'Wrong', color: 'error' };
}

/** CVL-626 B3: what a brief question was about, in the tab's words. */
export const BRIEF_KIND_WORDS = Object.freeze({ 'brief:blank': 'Blanked sentence', 'brief:fabrication': 'Kept fact', 'brief:competitor': 'Top page' });

const path = (view, scope) => {
  const q = [scope === 'briefs' ? 'scope=briefs' : null, view === 'all' ? 'view=all' : null].filter(Boolean).join('&');
  return `/api/admin/judgements${q ? `?${q}` : ''}`;
};

export function loadJudgements(view, { scope, fetchImpl } = {}) {
  return adminFetch(path(view, scope), { fetchImpl });
}

/** Set the true answer of one judgement (an error owner, or with scope 'briefs' a brief answer); answers with the refreshed list. */
export function saveTruth(id, truth, { view, scope, fetchImpl, cookie } = {}) {
  return adminFetch(path(view, scope), { method: 'POST', body: scope === 'briefs' ? { scope, id, truth } : { id, truth }, fetchImpl, cookie });
}
