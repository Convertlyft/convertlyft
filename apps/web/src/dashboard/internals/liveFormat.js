// HOW LIVE WRITES A NUMBER, A TIME AND A PLACE (redesign, audit 2026-09-30).
//
// Numbers are en-US (owner decision 2026-10-01): headline cards are compact
// (24.7K) with the full number on hover, rows and hover text are full
// [removed when published: a note that named a real site or a private business detail]
// /session format their times in the site's report zone (K2), so they are read
// and written in that zone (reportZone.js) in any browser's zone — a London
// browser used to see every age four hours wrong.

import { zoneDay, zoneIso } from './reportZone';

/** How often Live polls, and the sidebar badge with it — one cadence, so the
 *  count beside "Live" never lags the page it names. The server caches
 *  /events-recent for the same 10 seconds (server.mjs). L4: 5 s → 10 s, and a
 *  poll of a quiet site is a 304 (an ETag on both reads). */
export const LIVE_POLL_MS = 10_000;

const EN = 'en-US';
const DAY_MS = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const missing = (n) => n === null || n === undefined || !Number.isFinite(Number(n));

/* [removed when published: a note that named a real site or a private business detail] */
export function fullNumber(n) {
  if (missing(n)) return '—';
  return Number(n).toLocaleString(EN, { maximumFractionDigits: 2 });
}

/* [removed when published: a note that named a real site or a private business detail] */
export function compactNumber(n) {
  if (missing(n)) return '—';
  const x = Number(n);
  const sign = x < 0 ? '-' : '';
  const a = Math.abs(x);
  const r1 = (v) => Math.round(v * 10) / 10;
  if (r1(a) < 1000) return sign + fullNumber(r1(a));
  for (const [unit, div] of [['K', 1e3], ['M', 1e6], ['B', 1e9]]) {
    const v = r1(a / div);
    if (v < 1000 || unit === 'B') return `${sign}${v.toLocaleString(EN, { maximumFractionDigits: 1 })}${unit}`;
  }
  return '—';
}

/** A ratio as a whole percent. A real but tiny share never rounds to a false 0%. */
export function percent(ratio) {
  if (missing(ratio)) return '—';
  const p = Number(ratio) * 100;
  if (p > 0 && p < 1) return '<1%';
  return `${Math.round(p)}%`;
}

/* [removed when published: a note that named a real site or a private business detail] */
export function duration(ms) {
  if (missing(ms)) return '—';
  const s = Math.round(Number(ms) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

const monthDay = (day) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`;

/** "17:46:34", the site's time. */
export const siteClock = (ms) => zoneIso(ms).slice(11, 19);
/** "17:46", the site's time. */
export const siteShortClock = (ms) => zoneIso(ms).slice(11, 16);
/** "Oct 1, 17:46:34", the site's time — what hovering a relative time shows. */
export const siteStamp = (ms) => `${monthDay(zoneDay(ms))}, ${siteClock(ms)}`;

/** Whether two instants fall on the same calendar day in the site's zone. */
export const sameSiteDay = (a, b) => zoneDay(a) === zoneDay(b);

/**
 * How long ago, relative time first: "42s ago", "12 min ago", "1 h 3 min ago"
 * (same day for the site), "Yesterday, 21:05", then "Sep 29, 03:03". A time slightly
 * ahead of our clock is "Just now", never a negative age.
 */
export function visitAge(ms, now) {
  const s = (now - ms) / 1000;
  if (s < 1) return 'Just now';
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (sameSiteDay(ms, now)) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min ago`;
  if (sameSiteDay(ms, now - DAY_MS)) return `Yesterday, ${siteShortClock(ms)}`;
  return `${monthDay(zoneDay(ms))}, ${siteShortClock(ms)}`;
}

/** The same age inside a sentence: "Last visit yesterday, 21:05". */
export const ageInSentence = (ms, now) => {
  const a = visitAge(ms, now);
  return /^(Yesterday|Just)/.test(a) ? a[0].toLowerCase() + a.slice(1) : a;
};

/** Where the list reaches back to: "15:33 today", "yesterday, 21:05", "Sep 28". */
export function backTo(ms, now) {
  if (sameSiteDay(ms, now)) return `${siteShortClock(ms)} today`;
  if (sameSiteDay(ms, now - DAY_MS)) return `yesterday, ${siteShortClock(ms)}`;
  return monthDay(zoneDay(ms));
}

/**
 * A long quiet, as packages/db/src/watch-rules.ts says it, so the page and the
 * alarm word the same silence the same way: whole hours to two days, then days.
 */
export function quietFor(hours) {
  const whole = Math.floor(hours);
  if (whole <= 48) return `${whole} ${whole === 1 ? 'hour' : 'hours'}`;
  return `${Math.floor(whole / 24)} days`;
}

let regions = null;
/* [removed when published: a note that named a real site or a private business detail] */
export function countryName(code) {
  if (!code) return null;
  try {
    regions ??= new Intl.DisplayNames([EN], { type: 'region' });
    return regions.of(code) ?? code;
  } catch {
    return code;
  }
}

/** "1 page view" / "2 page views" — a word agrees with its number. */
export const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many);
