// WHAT COUNTS AS YOUR RESULT (owner rulings 15 Nov, to-do 10 and Q-S10): the panel's read, its words and its one
// save path. The read is GET /connect/results/counting (apps/connect-server/lib/result-counting-routes.ts); the write
// is PATCH /api/workspaces/<id> with `results` (the archived route production serves, as the report time zone), which
// decides who may change it and what can be counted. This module turns its answers into sentences. Pinned by
// apps/web/tests/what-counts-panel.test.ts.
import { ACTIONS, RESULTS, WHAT_COUNTS, aOrAn } from '../../../../../packages/db/src/owner-words';
import { CONNECT_BASE } from './channels-logic';

/** The panel's read, shared by the panel, Setup's line and the Settings row (one request, one answer). */
export const countingUrl = (ws) => (ws ? `${CONNECT_BASE}/connect/results/counting?ws=${ws}` : null);

/** What a listed key reads as: our tag's own in Traffic's words (ACTIONS), the site's own as it sends it. */
export const choiceName = (key) => ACTIONS[key] ?? key;

/** A key that counts only by a rule (CVL-1042), with where: "Viewed any page, only on /settings/connections". */
export function ruleName({ key, rule }) {
  const where = (rule?.patterns ?? []).join(' or ');
  return where ? WHAT_COUNTS.onlyOn.replace('{name}', choiceName(key)).replace('{paths}', where) : choiceName(key);
}

/** How many times it was sent in the window. */
export function timesLine(n) {
  if (!n) return WHAT_COUNTS.notSent;
  if (n === 1) return WHAT_COUNTS.once;
  return WHAT_COUNTS.times.replace('{n}', n.toLocaleString('en-US'));
}

/** A WHAT_COUNTS sentence with {a result} filled in by the site's type ("an enquiry"; unknown: "a sale or enquiry"). */
export const withResult = (words, siteType) => words.replace('{a result}', aOrAn((RESULTS[siteType] ?? RESULTS.unknown).one));

/** The answer as it reads after a save the server took: `counting` from its answer, each choice marked to match. */
export function afterSave(kept, counting) {
  if (!kept) return kept;
  const now = new Set(counting);
  return {
    ...kept,
    counting,
    choices: (kept.choices ?? []).map((c) => (now.has(c.key) ? { ...c, counts: true, suggested: false } : { ...c, counts: false })),
  };
}

/**
 * `body` is { count: [keys] } or { stop: key }. { ok: true, counting } on 200, else { ok: false, message }. Never throws.
 */
export async function saveResults(ws, body, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(`/api/workspaces/${ws}`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ results: body }),
    });
  } catch {
    return { ok: false, message: WHAT_COUNTS.notSaved };
  }
  const answer = await res.json().catch(() => null);
  if (res.status === 200 && Array.isArray(answer?.counting)) return { ok: true, counting: answer.counting };
  if (res.status === 401) return { ok: false, message: WHAT_COUNTS.signedOut };
  if (res.status === 403) return { ok: false, message: WHAT_COUNTS.readOnly };
  return { ok: false, message: WHAT_COUNTS.notSaved };
}
