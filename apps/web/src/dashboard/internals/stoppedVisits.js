// CVL-889 S5 — "WHO STOPPED HERE?": a funnel step's door into Visits, decided without a DOM. Pinned by
// apps/web/tests/stopped-visits-889.test.ts.
//
// The door carries the funnel's own steps, the step and the device (#/sessions?stop=&steps=&fdevice=, on the funnel's
// days). Visits then counts it with the very /funnel read the Funnels page made (funnelUrl of the same steps: the same
// request, the same answer), so the two numbers are one; and lists the visits from /funnel-stopped, which takes them
// from the funnel's own chain (in order, each under the device it started on). Visits' did / did-not filters cannot
// say this: they have no order, and a page type, a section or an extra event is no filter there.

import { stepName } from './eventNames';
import { funnelPayload, funnelUrl } from './funnelReads';
import { fullNumber } from './homeFormat';
import { FUNNEL_WORDS } from '../../../../../packages/db/src/owner-words';

const DEVICES = { phones: 'started on a phone', computers: 'started on a computer' };
const MAX_STEPS = 6;

/** The door's link from step `at` (1-based) of a funnel: Visits on the funnel's days, with its step pair and device. */
export function stoppedHref(ws, from, to, rows, device, at) {
  const q = new URLSearchParams({ range: 'custom', from, to, stop: String(at), steps: JSON.stringify(funnelPayload(rows)) });
  if (Object.hasOwn(DEVICES, device)) q.set('fdevice', device);
  return `#/sessions?ws=${encodeURIComponent(ws)}&${q}`;
}

/** A step as /funnel takes it, back as the rows funnelUrl takes (only the keys it carries). */
const rowOf = (s) => ({
  event: s.event,
  ...(s.path ? { path: s.path } : {}),
  ...(s.match ? { match: s.match } : {}),
  ...(s.method ? { method: s.method } : {}),
  ...(s.page_type ? { pageType: s.page_type } : {}),
  ...(Array.isArray(s.or) ? { or: s.or } : {}),
});

/** The step pair a Visits link carries ({ at, rows, device }), or null when the link has none or cannot be trusted. */
export function stoppedFrom(params) {
  if (params?.stop == null) return null;
  const at = Number(params.stop);
  let steps;
  try {
    steps = JSON.parse(params.steps ?? '');
  } catch {
    return null;
  }
  if (!Array.isArray(steps) || steps.length > MAX_STEPS || !steps.every((s) => typeof s?.event === 'string' && s.event)) return null;
  if (!Number.isInteger(at) || at < 1 || at >= steps.length) return null;
  const device = params.fdevice ?? 'all';
  if (device !== 'all' && !Object.hasOwn(DEVICES, device)) return null;
  return { at, rows: steps.map(rowOf), device };
}

/** The count's read: the Funnels page's own /funnel request for these steps, days and device. */
export const stoppedCountUrl = (ws, from, to, s) => funnelUrl(ws, from, to, s.rows, s.device);

/** The list's first page (server.mjs /funnel-stopped); the next pages add &cursor=. */
export function stoppedUrl(ws, from, to, s) {
  const q = new URLSearchParams({ ws, from, to, steps: JSON.stringify(funnelPayload(s.rows)), at: String(s.at) });
  if (s.device !== 'all') q.set('device', s.device);
  return `/funnel-stopped?${q}`;
}

const lower1 = (t) => t.charAt(0).toLowerCase() + t.slice(1);
/** "Visits that saw a product page and did not go on to add to cart", in the funnel's own step words. */
export function stoppedTitle(s) {
  const a = stepName(s.rows[s.at - 1]);
  const b = stepName(s.rows[s.at]);
  const who = s.device === 'all' ? '' : `, ${DEVICES[s.device]}`;
  return `Visits that ${a.did ?? lower1(a.text)} and did not go on to ${b.to}${who}`;
}

/** The count from /funnel's answer: { n, line }, n null when Funnels could not count it (its own reason). */
export function stoppedCount(body, at) {
  if (!body) return null;
  if (body.refused) {
    const line = body.refused === 'too_big' ? FUNNEL_WORDS.tooBig : body.refused === 'archived' ? body.line : FUNNEL_WORDS.tooSlow;
    return { n: null, line };
  }
  const n = Math.max((body.steps?.[at - 1] ?? 0) - (body.steps?.[at] ?? 0), 0);
  const head = `${fullNumber(n)} ${n === 1 ? 'visit' : 'visits'} stopped here.`;
  // Review #2508 (BL): a count from the days stored overnight (funnel_daily) and the list read now can part: a visit
  // marked since (a likely bot, one of the owner's own) is in one and not the other. Said, not hidden.
  if (body.stored) return { n, line: `${head} ${FUNNEL_WORDS.storedDays} ${FUNNEL_WORDS.stoppedListNow}` };
  return { n, line: `${head} This is Funnels' own count: each visit in order, from the day it started.` };
}

/** The list's header: how many it shows, and that days it could not read are left out. */
export function stoppedHeader(shown, complete, unreadDays) {
  const n = shown.toLocaleString('en-US');
  if (!complete) return `Showing the newest ${n}`;
  return unreadDays > 0 ? `Showing all ${n} that could be read` : `Showing all ${n}`;
}

const dayWords = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
/** The days the list could not read in time, named: never a silent gap. */
export function unreadLine(unread) {
  if (!unread?.length) return null;
  const days = [...unread].map((u) => u.day).sort().map(dayWords);
  const named = days.length === 1 ? days[0] : `${days.slice(0, -1).join(', ')} and ${days.at(-1)}`;
  return `${named} could not be read in time, so ${days.length === 1 ? 'its' : 'their'} visits are not listed. The count above includes them.`;
}
