// LIVE LISTS VISITS, NOT TRACKER EVENTS (redesign, audit 2026-09-30, 02-now/live).
//
// [removed when published: a note that named a real site or a private business detail]
// 8 visits. Here the /events-recent rows are folded into one row per visit,
// keyed on the visit id so a visit updates where it is instead of jumping, and
// described in plain words. Scrolls, page leaves and vitals reports are folded
// into the visit; only what mattered gets a chip.
//
// "Here now" is the sidebar badge's own rule (liveStaleness.js peopleNow): a
// real visit with an event in the last NOW_MINUTES. Bots never become rows.

import { eventTime, NOW_MINUTES } from './liveStaleness';
import { duration, plural } from './liveFormat';
import { ACTIONS, STUCK } from '../../../../../packages/db/src/owner-words';

/** The list never holds more than this many visits, whatever the traffic. */
export const VISIT_CAP = 50;

const BOT_KEY = 'bot_filtered';
const ERROR_KEYS = ['exception', 'resource_error'];

/** Visit chips, in this order: the semantic colour travels with its label. */
const KINDS = [
  ['exception', 'broken', STUCK.exception],
  ['resource_error', 'broken', 'Something failed to load'],
  ['contact_click', 'win', ACTIONS.contact_click],
  ['rageclick', 'warn', STUCK.rageclick],
  ['dead_click', 'warn', STUCK.dead_click],
  ['dead_swipe', 'warn', STUCK.dead_swipe],
];

/**
 * The payload's real events as visits, newest first.
 *
 * An error row carries `err: { aside, why }` from the server (the Errors room's
 * rule, events-recent-sql.mjs). An error with no such answer is the site's —
 * counted as a real failure, never guessed away (analyticsInsights.js).
 *
 * @param {Array<Record<string, any>> | null | undefined} events newest first, as served
 * @param {number} now
 */
export function groupVisits(events, now) {
  const cutoff = now - NOW_MINUTES * 60_000;
  const by = new Map();
  (events ?? []).forEach((e, i) => {
    if (!e || e.key === BOT_KEY || !e.session) return;
    const ms = eventTime(e);
    if (Number.isNaN(ms)) return;
    if (!by.has(e.session)) by.set(e.session, []);
    by.get(e.session).push({ ...e, ms, i });
  });
  const visits = [];
  for (const [id, es] of by) {
    // Served newest first, so within one second the higher index is the older event.
    es.sort((a, b) => a.ms - b.ms || b.i - a.i);
    const last = es[es.length - 1];
    const newestWith = (field) => [...es].reverse().find((e) => e[field]);
    const keys = new Set(es.map((e) => e.key));
    const errors = es.filter((e) => ERROR_KEYS.includes(e.key));
    const siteErrors = new Set(errors.filter((e) => !e.err?.aside).map((e) => e.key));
    const aside = errors.find((e) => e.err?.aside);
    visits.push({
      id,
      firstMs: es[0].ms,
      lastMs: last.ms,
      path: newestWith('path')?.path ?? null,
      country: newestWith('country')?.country ?? null,
      pageViews: es.filter((e) => e.key === 'pageview').length,
      clicks: es.filter((e) => e.key === 'autocapture').length,
      durationMs: last.ms - es[0].ms,
      keys: [...keys],
      siteErrors: [...siteErrors],
      asideErr: aside && siteErrors.size === 0 ? { key: aside.key, why: aside.err.why ?? null } : null,
      here: last.ms >= cutoff,
    });
  }
  return visits.sort((a, b) => b.lastMs - a.lastMs || (a.id < b.id ? -1 : 1));
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * visit: then "Left the page" or "Scrolled" when that is what we saw, and
 * nothing at all when it is not — an error alone is left to its chip.
 */
export function didSummary(v) {
  const parts = [];
  if (!v.pageViews && !v.clicks) {
    if (v.keys.includes('pageleave')) parts.push('Left the page');
    else if (v.keys.includes('scroll')) parts.push('Scrolled');
  }
  if (v.pageViews) parts.push(`${v.pageViews} ${plural(v.pageViews, 'page view')}`);
  if (v.clicks) parts.push(`${v.clicks} ${plural(v.clicks, 'click')}`);
  if (v.durationMs > 0) parts.push(duration(v.durationMs));
  return parts.join(' · ');
}

/** The chips a visit earns: only what mattered, an error only when it is the site's. */
export function visitChips(v) {
  return KINDS.filter(([key]) => (ERROR_KEYS.includes(key) ? v.siteErrors.includes(key) : v.keys.includes(key)))
    .map(([key, sev, label]) => ({ key, sev, label }));
}

const hasSiteError = (v, key) => (key ? v.siteErrors.includes(key) : v.siteErrors.length > 0);

/** At most four filters, counting visits. */
const FILTERS = {
  contact: { sev: 'win', test: (v) => v.keys.includes('contact_click') },
  broken: { sev: 'broken', test: (v) => hasSiteError(v) },
  friction: { sev: 'warn', test: (v) => ['rageclick', 'dead_click', 'dead_swipe'].some((k) => v.keys.includes(k)) },
};

/** Which kinds of site error the visits in view hit: [page error, failed load]. */
const errorKinds = (visits) => [visits.some((v) => hasSiteError(v, 'exception')), visits.some((v) => hasSiteError(v, 'resource_error'))];

function filterLabel(key, visits) {
  if (key === 'contact') return 'Clicked to contact';
  if (key === 'friction') return 'Rage or dead clicks';
  const [x, r] = errorKinds(visits);
  if (x && !r) return 'Page error';
  if (r && !x) return 'Something failed to load';
  return 'Page error or failed load';
}

/** The active filter as a sentence: "Showing visits that hit a page error". */
export function filterLine(key, visits) {
  if (key === 'contact') return 'Showing visits that clicked to contact';
  if (key === 'friction') return 'Showing visits with rage or dead clicks';
  const [x, r] = errorKinds(visits);
  if (x && !r) return 'Showing visits that hit a page error';
  if (r && !x) return 'Showing visits where something failed to load';
  return 'Showing visits that hit a page error or a failed load';
}

/** Whether a visit belongs under a filter (null = all visits). */
export const matchesFilter = (v, key) => !key || Boolean(FILTERS[key]?.test(v));

/**
 * "All visits · 8", then each filter whose count is above zero. A chosen
 * filter stays on screen at 0 — it no longer clears itself when its kind
 * leaves the window.
 */
export function filterChips(visits, active) {
  const chips = [{ key: null, label: 'All visits', n: visits.length, sev: null }];
  for (const [key, F] of Object.entries(FILTERS)) {
    const n = visits.filter(F.test).length;
    if (n > 0 || active === key) chips.push({ key, label: filterLabel(key, visits), n, sev: F.sev });
  }
  return chips;
}

/**
 * The list holding still while the pointer is over it or a visit is open.
 * Held visits keep their places and still update in place; a held visit that
 * has left the payload stays as it was last seen (`known`), so the row under
 * the pointer never moves or vanishes. New visits wait behind the pill.
 *
 * @template {{ id: string }} V
 * @param {string[] | null} heldIds the order on screen when the hold began
 * @param {V[]} visits the newest read
 * @param {Map<string, V>} known the last version of every visit shown
 * @returns {{ shown: V[], waiting: V[] }}
 */
export function holdOrder(heldIds, visits, known) {
  if (!heldIds) return { shown: visits, waiting: [] };
  const byId = new Map(visits.map((v) => [v.id, v]));
  const held = new Set(heldIds);
  return {
    shown: heldIds.flatMap((id) => {
      const v = byId.get(id) ?? known.get(id);
      return v ? [v] : [];
    }),
    waiting: visits.filter((v) => !held.has(v.id)),
  };
}

/**
 * The capped list: the newest VISIT_CAP visits, and how many more people are
 * here now than the rows show ("and 600 more people on the site now").
 *
 * @param {Array<{ here: boolean }>} visits newest first
 * @param {number} hereNow the page's people-on-the-site-now count
 */
export function capVisits(visits, hereNow) {
  const rows = visits.length > VISIT_CAP ? visits.slice(0, VISIT_CAP) : visits;
  const shownHere = rows.filter((v) => v.here).length;
  return { rows, morePeople: Math.max(0, hereNow - shownHere), capped: visits.length > VISIT_CAP };
}
