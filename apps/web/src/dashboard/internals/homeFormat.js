// How Home writes a number, a date and a long path (app audit 2026-09-30, Home
// brief rules 2–3). Pure: pinned by apps/web/tests/home-format.test.ts.
//
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
// tile; the full figure goes in the hover and the accessible name. Tables, lists
// and sentences always print the full number.

const EN = new Intl.NumberFormat('en-US');
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', minimumFractionDigits: 1, maximumFractionDigits: 1 });
const COMPACT_AXIS = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

export const fullNumber = (n) => EN.format(Number(n) || 0);
export const tileNumber = (n) => (Math.abs(Number(n)) < 100000 ? fullNumber(n) : COMPACT.format(Number(n)));
export const axisNumber = (n) => (Math.abs(Number(n)) < 10000 ? fullNumber(n) : COMPACT_AXIS.format(Number(n)));

/** A share or a delta: a whole percent, and "<1%" for one that would round to 0. */
export function wholePct(ratio) {
  const p = Number(ratio) * 100;
  return p > 0 && p < 0.5 ? '<1%' : `${Math.round(p)}%`;
}

// L10: every formatter is made once. `toLocaleString`/`toLocaleDateString` with
// options build a new Intl formatter on every call, and Home labels every day of
// every chart (a CPU profile of warm room switches, 2026-10-14).
const RATE = [1, 2].map((d) => new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));

/* [removed when published: a note that named a real site or a private business detail] */
export function ratePct(ratio) {
  const p = Number(ratio) * 100;
  return `${RATE[p >= 1 ? 0 : 1].format(p)}%`;
}

// Dates. The server buckets days in the site's report zone and sends them as YYYY-MM-DD, so
// these read the calendar date as written (UTC parse) and never re-zone it.
const DAY_MS = 86_400_000;
const at = (iso) => new Date(`${iso}T00:00:00Z`);
const DATE_FMT = new Map();
const fmt = (iso, opts) => {
  const key = JSON.stringify(opts);
  let f = DATE_FMT.get(key);
  if (!f) DATE_FMT.set(key, (f = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...opts })));
  const d = at(iso);
  // As toLocaleDateString did: an unreadable date prints, it does not throw (format() would).
  return Number.isNaN(d.getTime()) ? 'Invalid Date' : f.format(d);
};

export const shiftIso = (iso, n) => new Date(at(iso).getTime() + n * DAY_MS).toISOString().slice(0, 10);
export const dayLabel = (iso) => fmt(iso, { month: 'short', day: 'numeric' });
export const weekdayLabel = (iso) => fmt(iso, { weekday: 'short', month: 'short', day: 'numeric' });
/** Whole days from `a` to `b`, both YYYY-MM-DD. */
export const daysBetween = (a, b) => Math.round((at(b) - at(a)) / DAY_MS);

/** "Sep 24–30", "Aug 28–Sep 3", "Dec 30, 2025–Jan 5, 2026", or one day "Oct 1". */
export function span(from, to) {
  if (!from || !to) return '';
  if (from === to) return dayLabel(from);
  if (from.slice(0, 4) !== to.slice(0, 4)) {
    return `${fmt(from, { month: 'short', day: 'numeric', year: 'numeric' })}–${fmt(to, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  }
  if (from.slice(0, 7) === to.slice(0, 7)) return `${dayLabel(from)}–${Number(to.slice(8, 10))}`;
  return `${dayLabel(from)}–${dayLabel(to)}`;
}

// A long path keeps BOTH ends, because the end of a product path is what tells
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
// paths on the same list; the head always reaches one word past what this path
// shares with any of them. Cuts land on word edges where that costs little.
const SEP = /[-/_.]/;
const lcp = (a, b) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  return i;
};

export function cutMiddle(path, max, siblings = []) {
  const full = String(path ?? '');
  if (full.length <= max) return full;
  const shared = Math.max(0, ...siblings.filter((s) => s !== full).map((s) => lcp(full, s)));
  // One word past the shared part, at most 8 characters of it.
  let minHead = 0;
  if (shared > 0) {
    let e = shared + 1;
    while (e < full.length && e < shared + 8 && !SEP.test(full[e])) e += 1;
    minHead = Math.max(e, shared + 3);
  }
  const budget = max - 1; // the ellipsis takes one
  // No room for a tail after the word that tells near-twins apart: keep the word.
  if (minHead && budget - minHead < 4) {
    if (minHead <= budget) return `${full.slice(0, minHead)}…`;
    // Not even the shared head fits. Drop it: keep the first folder and the
    // end, from the word that differs, when that fits; else that word onward.
    let from = shared;
    while (from > 0 && !SEP.test(full[from - 1])) from -= 1;
    const folder = (full.match(/^\/[^/]+\//) ?? [''])[0];
    const room = budget - folder.length;
    if (full.length - from <= room) {
      let start = full.length - room;
      for (let j = start; j <= Math.min(start + 6, from); j += 1) {
        if (SEP.test(full[j - 1])) {
          start = j;
          break;
        }
      }
      return `${folder}…${full.slice(start)}`;
    }
    return `…${full.slice(from, from + max - 2)}…`;
  }
  let head = Math.max(minHead, Math.ceil(budget * 0.62));
  // End the head just after a separator when one is within 5 characters back.
  for (let j = head; j > Math.max(head - 5, minHead, 1); j -= 1) {
    if (SEP.test(full[j - 1])) {
      head = j;
      break;
    }
  }
  let start = full.length - (budget - head);
  // Start the tail just after a separator when one is within 8 characters on,
  // [removed when published: a note that named a real site or a private business detail]
  for (let j = start; j < Math.min(start + 8, full.length - 1); j += 1) {
    if (SEP.test(full[j - 1])) {
      start = j;
      break;
    }
  }
  return `${full.slice(0, head)}…${full.slice(start)}`;
}

const REGION = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;

/** An ISO country code as its English name; "Unknown" for anything that is not one. */
export function countryName(code) {
  if (!code || !/^[A-Za-z]{2}$/.test(code) || !REGION) return 'Unknown';
  try {
    return REGION.of(code.toUpperCase()) ?? 'Unknown';
  } catch {
    return 'Unknown';
  }
}

/** QA-012: a read refused for time ({ refused: 'too_slow' }), said the same in every room. CVL-863: here, beside `span`,
 *  so Home (in the dashboard chunk) says it without loading analyticsModel (a room's module; the signed-in budget). */
export const tooSlowLine = (from, to) => `There are too many visits in ${span(from, to)} to load quickly. Nothing is lost.`;

/** CVL-921 S11: "1,234 likely-bot visits", or null for none or no answer (the /bots read). */
export const botVisits = (n) => (Number(n) > 0 ? `${fullNumber(Number(n))} likely-bot ${Number(n) === 1 ? 'visit' : 'visits'}` : null);

/* [removed when published: a note that named a real site or a private business detail] */
export const idleVisits = (n) => (Number(n) > 0 ? `${fullNumber(Number(n))} ${Number(n) === 1 ? 'visit' : 'visits'} with no activity` : null);

/** CVL-921 S11: Traffic's header sentence on what is left out, the bots counted once /bots has answered. CVL-926: then
 *  the counted visits with no activity. */
export const botsLine = (n, idle) => {
  const left = botVisits(n) ? `Internal visits and ${botVisits(n)} are left out.` : 'Internal visits are left out.';
  return idleVisits(idle) ? `${left} ${idleVisits(idle)} ${Number(idle) === 1 ? 'is' : 'are'} counted.` : left;
};

/** How many day labels to skip between two printed ones, so they stay apart. */
export function tickEvery(count, narrow) {
  const most = narrow ? 4 : 8;
  return [1, 2, 3, 5, 7, 10, 14, 30, 60].find((s) => Math.ceil(count / s) <= most) ?? 90;
}
