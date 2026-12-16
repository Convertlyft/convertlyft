import { adminFetch } from './api.js';

// The Calibration tab (CVL-388 S12b, the Do-line check's weekly review): the page's pure logic. Every number comes from the server's payload;
// label and colour travel together (voice.md).

const pct = (v) => `${Number((v * 100).toFixed(1))}%`;

/** "1 dispute · 2 waiting for you · 1 on an older version" — from the server's counts, never typed here. */
export function queueLine(counts) {
  if (!counts) return '';
  const old = counts.old ? ` · ${counts.old} on an older version` : '';
  return `${counts.disputes} dispute${counts.disputes === 1 ? '' : 's'} · ${counts.waiting} waiting for you${old}`;
}

/** Our check's answer with its confidence, or a dash for the confidence when none came back. */
export function answerText(r) {
  if (!r?.answerLabel) return 'not asked';
  return `${r.answerLabel} (${r.answerConfidence === null || r.answerConfidence === undefined ? '—' : `${Math.round(r.answerConfidence * 100)}%`})`;
}

const WHY = {
  too_few: 'too few checked answers yet',
  over_target: 'wrong too often at every floor',
  no_human: 'no row confirmed by a person yet',
};

/** What owners read for this group, and why: the worded line only when it is proven. */
export function groupState(g) {
  if (g?.live) return { label: `Worded line, floor ${Math.round(g.floor * 100)}%`, color: 'success' };
  return { label: `Playbook line: ${WHY[g?.reason] ?? 'not proven'}`, color: 'default' };
}

/** "0 wrong of 12 shown · at most 22% wrong (target 2%)" — the error rate as its counts and its bound. */
export function errorLine(g) {
  if (!g) return '';
  const bound = g.upper95 === null || g.upper95 === undefined ? '' : ` · at most ${pct(g.upper95)} wrong (target ${pct(g.target)})`;
  return `${g.wrong} wrong of ${g.shown} shown${bound}`;
}

export function loadCalibration({ fetchImpl } = {}) {
  return adminFetch('/api/admin/calibration', { fetchImpl });
}

/** A person's label on one item; answers with the refreshed tab. */
export function saveLabel(id, label, { fetchImpl, cookie } = {}) {
  return adminFetch('/api/admin/calibration', { method: 'POST', body: { id, label }, fetchImpl, cookie });
}
