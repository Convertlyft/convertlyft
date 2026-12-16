// CVL-519: the Site reviews page's logic, from /connect/reviews as it answers (packages/db/src/site-reviews.ts)
// and the seat on screen. Pure, so the page draws exactly what the server says and the tests read it here.
import { REVIEWS } from '../../../../../packages/db/src/owner-words';
import { CONNECT_BASE } from './channels-logic';
import { mayUse } from './seat';

export const fill = (t, v) => t.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? `{${k}}`));

/** The page re-reads while a review is waiting or being made, and never otherwise. */
export const REVIEWS_POLL_MS = 15_000;
export const needsPolling = (reviews) => (reviews ?? []).some((r) => r.status === 'queued' || r.status === 'making');

/** The count's lines (G3, G6), from the server's allowance as it is. */
export function capLines(a) {
  if (!a) return null;
  return {
    made: fill(REVIEWS.capLine, { made: a.made, limit: a.limit }),
    left: fill(REVIEWS.left, { left: a.left }),
    kept: a.kept > 0 ? fill(REVIEWS.kept, { kept: a.kept }) : null,
    resets: fill(REVIEWS.resets, { day: a.resetsOn }),
  };
}

/** Why this seat cannot make a review now, or null when it can (G7: owner or "Use AI & paid scans"). */
export function makeBlocked(allowance, seat) {
  if (!mayUse(seat, 'ai_spend')) return REVIEWS.needsRight;
  if (allowance && allowance.left <= 0) return fill(REVIEWS.noneLeft, { day: allowance.resetsOn });
  return null;
}

const dayOf = (d) => d.toISOString().slice(0, 10);
const addDays = (day, n) => dayOf(new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000));

/** Presets in whole UTC days, all ending yesterday at the latest (the server's rule). */
export function presets(now = new Date()) {
  const yesterday = addDays(dayOf(now), -1);
  const firstThis = `${dayOf(now).slice(0, 8)}01`;
  const lastPrev = addDays(firstThis, -1);
  return [
    { key: 'last7', label: REVIEWS.presets.last7, from: addDays(yesterday, -6), to: yesterday },
    { key: 'last30', label: REVIEWS.presets.last30, from: addDays(yesterday, -29), to: yesterday },
    { key: 'lastMonth', label: REVIEWS.presets.lastMonth, from: `${lastPrev.slice(0, 8)}01`, to: lastPrev },
  ];
}

/** One list row as the page shows it. */
export function rowView(r) {
  return {
    id: r.id,
    kind: REVIEWS.kinds[r.kind] ?? r.kind,
    dates: fill(REVIEWS.dates, { from: r.from, to: r.to }),
    state: REVIEWS.states[r.status] ?? r.status,
    ready: r.status === 'ready',
    busy: r.status === 'queued' || r.status === 'making',
    pages: r.status === 'ready' && r.pages ? fill(REVIEWS.pages, { n: r.pages }) : null,
    note: r.status === 'failed' ? [r.reason, REVIEWS.failedNote].filter(Boolean).join(' ') : r.status === 'skipped' ? r.reason ?? null : null,
  };
}

/** The download (or, with view, the open-in-a-tab) door: the PDF itself from our own address, checked for this member
 *  (CVL-519, owner 4 Nov: never a Storage link or its token). */
export const fileHref = (ws, id, view = false) =>
  `${CONNECT_BASE}/connect/reviews/file?${new URLSearchParams({ ws, id, ...(view ? { view: '1' } : {}) })}`;
