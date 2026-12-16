/**
 * Dates, times and stated windows in a sentence `cvl_check_claim` is asked
 * about — kept out of `check-claim.ts`, which already carries the figure rules.
 *
 * A date or a time-of-day is not a figure. "Visitors were 45 on October 10"
 * used to be refused because `10` was read as a figure numeral and no figure
 * was 10. Now every date is lifted out of the sentence before figures are
 * matched, and checked against the window the receipts were measured over.
 * A time of day ("10:30", "10am") is lifted out and not checked: no receipt
 * says what hour a sentence may mention.
 *
 * A stated window ("last month", "the last 7 days") is checked against the
 * LENGTH of the receipt window, with a day of slack either side because a
 * window may be written inclusive or exclusive of its last day.
 */
import type { ClaimReceipt } from './check-claim';

export interface Window {
  /** Epoch ms of the first day, or null for an open-ended window. */
  from: number | null;
  to: number;
  fromText: string | null;
  toText: string;
  /** The comparison window the receipt's report carried, not the one counted. */
  previous?: boolean;
}

/** "in September": a claim that the figure covers that month. */
export interface MonthPeriod {
  text: string;
  month: number;
  year: number | null;
}

export interface DateSpan {
  text: string;
  /** Candidate calendar days (UTC epoch ms at midnight); more than one when
   *  the year is unstated or the order of `10/09` is ambiguous. */
  candidates: (years: readonly number[]) => number[];
  /** A month with no day ("October 2026") covers the whole month. */
  wholeMonth: boolean;
}

export interface WindowPhrase {
  text: string;
  /** Inclusive bounds, in days, a receipt window must fall inside. */
  minDays: number;
  maxDays: number;
  /** "this week" and kin: the calendar unit so far, which the receipt window must be. */
  current?: 'week' | 'month' | 'quarter' | 'year';
}

const DAY = 86_400_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const ORD = '(?:st|nd|rd|th)?';
const WEEKDAY = '(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\\.?\\s+';
const DASH = '\\s*(?:[–—-]|to|through|until)\\s*';

/**
 * Blind eval 2026-10-13: models wrote "5–11 Oct", "Mon 5 – Sun 11 Oct" and
 * "Oct 5–11", and the bare first day was read as a figure. Both ends are dates.
 */
const RANGES: Array<{ re: RegExp; ends: (m: RegExpMatchArray) => [number, number, string, string] }> = [
  {
    re: new RegExp(`\\b(?:${WEEKDAY})?(\\d{1,2})${ORD}${DASH}(?:${WEEKDAY})?(\\d{1,2})${ORD}\\s+(?:of\\s+)?${MONTH}(?:,?\\s+(\\d{4}))?\\b`, 'gi'),
    ends: (m) => [Number(m[1]), Number(m[2]), m[3] ?? '', m[4] ?? ''],
  },
  {
    re: new RegExp(`\\b${MONTH}\\s+(\\d{1,2})${ORD}${DASH}(\\d{1,2})${ORD}(?:,?\\s+(\\d{4}))?\\b`, 'gi'),
    ends: (m) => [Number(m[2]), Number(m[3]), m[1] ?? '', m[4] ?? ''],
  },
];

/**
 * "the 7-day window", "a 30-day period": a stated window LENGTH, checked like
 * "the last 7 days". Nothing else with a unit word is lifted — "999
 * month-over-month" or "9 days to convert" keep their numeral, which is then
 * checked as a figure (independent review of #616).
 */
const HYPHEN_WINDOW_RE = /\b(\d+)-(hour|day|week|month|quarter|year)\s+(?:window|period|span|stretch|lookback)\b/gi;

/** "in September", "during October 2026" — a whole month stated as the period. */
const PERIOD_RE = new RegExp(`\\b(?:in|during|for|over|throughout|across)\\s+(?:the\\s+month\\s+of\\s+)?${MONTH}(?:\\s+(\\d{4}))?\\b(?!\\s*\\d)`, 'gi');

const monthIndex = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase());
const utcDay = (y: number, m: number, d: number) => Date.UTC(y, m, d);

function dayOf(text: string): number | null {
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00Z` : text);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return utcDay(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** A match's first three groups, '' where a group did not take part. */
type Groups = [string, string, string, string];

const PATTERNS: Array<{ re: RegExp; build: (m: Groups) => Omit<DateSpan, 'text'> }> = [
  // 2026-10-10, 2026-10-10T08:00:00Z
  {
    re: /\b(\d{4})-(\d{2})-(\d{2})(?:[T ][\d:.]+Z?)?/g,
    build: (m) => ({ candidates: () => [utcDay(+m[1], +m[2] - 1, +m[3])], wholeMonth: false }),
  },
  // October 10, Oct 10th, October 10, 2026
  {
    re: new RegExp(`\\b${MONTH}\\s+(\\d{1,2})${ORD}(?:,?\\s+(\\d{4}))?\\b`, 'gi'),
    build: (m) => ({ candidates: (ys) => (m[3] ? [+m[3]] : ys).map((y) => utcDay(y, monthIndex(m[1]), +m[2])), wholeMonth: false }),
  },
  // 10 October, 10th of Oct 2026
  {
    re: new RegExp(`\\b(\\d{1,2})${ORD}\\s+(?:of\\s+)?${MONTH}(?:,?\\s+(\\d{4}))?\\b`, 'gi'),
    build: (m) => ({ candidates: (ys) => (m[3] ? [+m[3]] : ys).map((y) => utcDay(y, monthIndex(m[2]), +m[1])), wholeMonth: false }),
  },
  // October 2026
  {
    re: new RegExp(`\\b${MONTH}\\s+(\\d{4})\\b`, 'gi'),
    build: (m) => ({ candidates: () => [utcDay(+m[2], monthIndex(m[1]), 1)], wholeMonth: true }),
  },
  // 10/09/2026 — either order, since the sentence does not say which. The
  // year is required: "3/5 steps" is a fraction, not a date.
  {
    re: /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g,
    build: (m) => ({
      candidates: () => [utcDay(+m[3], +m[1] - 1, +m[2]), utcDay(+m[3], +m[2] - 1, +m[1])],
      wholeMonth: false,
    }),
  },
];

/** Times of day: lifted out of the sentence, never checked. */
const TIME_RE = /\b\d{1,2}(?::\d{2}){1,2}\s*(?:am|pm)?(?:\s*(?:utc|gmt))?\b|\b\d{1,2}\s*(?:am|pm)\b/gi;

const UNIT_DAYS: Record<string, [number, number]> = {
  hour: [1 / 24, 1 / 24],
  day: [1, 1],
  week: [7, 7],
  month: [28, 31],
  quarter: [89, 92],
  year: [365, 366],
};
const WINDOW_RE = /\b(?:in\s+)?(?:the\s+)?(?:last|past|previous|prior)\s+(?:(\d+)\s+)?(hour|day|week|month|quarter|year)s?\b|\b(yesterday|today)\b/gi;

/** Blank `text` out of `sentence`, keeping every other character in place. */
const blank = (sentence: string, text: string) => sentence.replace(text, ' '.repeat(text.length));

/**
 * Lift dates, times and stated windows out of a sentence. Returns them, and
 * the sentence with each one blanked so its digits are not read as figures.
 */
export function liftTimeSpans(sentence: string): {
  rest: string;
  dates: DateSpan[];
  windows: WindowPhrase[];
  periods: MonthPeriod[];
} {
  let rest = sentence;
  const periods: MonthPeriod[] = [];
  for (const m of rest.matchAll(PERIOD_RE)) {
    if (/(^|\s)may\b/.test(m[0])) continue;
    periods.push({ text: m[0], month: monthIndex(m[1] ?? ''), year: m[2] ? Number(m[2]) : null });
  }
  for (const p of periods) rest = blank(rest, p.text);
  const dates: DateSpan[] = [];
  for (const { re, ends } of RANGES) {
    for (const m of rest.matchAll(re)) {
      const [first, last, month, year] = ends(m);
      for (const day of [first, last]) {
        dates.push({ text: m[0], candidates: (ys) => (year ? [+year] : ys).map((y) => utcDay(y, monthIndex(month), day)), wholeMonth: false });
      }
      rest = blank(rest, m[0]);
    }
  }
  for (const { re, build } of PATTERNS) {
    for (const m of rest.matchAll(re)) {
      // Lower-case "may" is the verb ("conversion may 2x"), not the month.
      if (/(^|\s)may\b/.test(m[0])) continue;
      const built = build([m[0], m[1] ?? '', m[2] ?? '', m[3] ?? '']);
      dates.push({ text: m[0], ...built });
    }
    for (const d of dates) rest = blank(rest, d.text);
  }
  const windows: WindowPhrase[] = [];
  for (const m of rest.matchAll(WINDOW_RE)) {
    const n = m[1] ? Number(m[1]) : 1;
    const [lo, hi] = m[3] ? [0, 1] : UNIT_DAYS[(m[2] ?? '').toLowerCase()] ?? [0, 0];
    // A day of slack either side: a window may be written inclusive or
    // exclusive of its last day, and both are the same window. CVL-527 (review of #1696): "yesterday" and "today"
    // are one day exactly, never a two-day window (phraseMatches reads whole days inclusively for them).
    windows.push({ text: m[0].trim(), minDays: Math.max(0, n * lo - 1), maxDays: m[3] ? 1 : n * hi + 1 });
  }
  // CVL-527 (review of #1696, rounds 5–6): "this week" is the calendar week so far (UTC, Monday first): the receipt
  // window runs from its first day to about now; so for this month, quarter and year. "This morning" matches none.
  for (const m of rest.matchAll(/\bthis\s+(week|month|quarter|year|morning|afternoon|evening)\b/gi)) {
    const unit = m[1]!.toLowerCase();
    windows.push(unit === 'week' || unit === 'month' || unit === 'quarter' || unit === 'year'
      ? { text: m[0].trim(), minDays: 0, maxDays: Infinity, current: unit }
      : { text: m[0].trim(), minDays: Infinity, maxDays: -Infinity });
  }
  for (const m of rest.matchAll(HYPHEN_WINDOW_RE)) {
    const n = Number(m[1]);
    const [lo, hi] = UNIT_DAYS[(m[2] ?? '').toLowerCase()] ?? [0, 0];
    windows.push({ text: m[0].trim(), minDays: Math.max(0, n * lo - 1), maxDays: n * hi + 1 });
  }
  for (const w of windows) rest = blank(rest, w.text);
  for (const m of rest.matchAll(TIME_RE)) rest = blank(rest, m[0]);
  return { rest, dates, windows, periods };
}

function windowFrom(raw: unknown, previous = false): Window | null {
  if (raw === null || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.to !== 'string') return null;
  const to = dayOf(o.to);
  if (to === null) return null;
  const from = typeof o.from === 'string' ? dayOf(o.from) : null;
  return { from, to, fromText: typeof o.from === 'string' ? o.from : null, toText: o.to, ...(previous ? { previous } : {}) };
}

/** Every window the receipts were measured over: the query's own `from`/`to`,
 *  a `window` object in the query, and the `window` the answer carried. */
export function windowsOf(receipts: readonly ClaimReceipt[]): Window[] {
  const out: Window[] = [];
  for (const r of receipts) {
    // Blind eval 2026-10-13: the comparison window the report carried is a
    // window the sentence may name too ("against 28 Sep – 4 Oct").
    const sources: Array<[unknown, boolean]> = [
      [r.query, false], [r.query?.window, false], [r.figures?.window, false],
      [r.query?.previous_window, true], [r.figures?.previous_window, true],
    ];
    for (const [raw, previous] of sources) {
      const w = windowFrom(raw, previous);
      if (w && !out.some((o) => o.from === w.from && o.to === w.to)) out.push(w);
    }
  }
  return out;
}

/** CVL-880: the day each backlink snapshot was taken (cvl_seo_backlinks `snapshots[].takenOn`), as a one-day window.
 *  For a stated DATE only: a snapshot is a reading on its day, not a period a phrase like "the last 7 days" can name. */
export function snapshotDays(receipts: readonly ClaimReceipt[]): Window[] {
  return receipts.flatMap((r) => (Array.isArray(r.figures?.snapshots) ? r.figures.snapshots as unknown[] : []).flatMap((row) => {
    const day = (row as Record<string, unknown> | null)?.takenOn;
    const w = typeof day === 'string' ? windowFrom({ from: day, to: day }) : null;
    return w ? [w] : [];
  }));
}

const yearsOf = (w: Window) => [...new Set([new Date(w.from ?? w.to).getUTCFullYear(), new Date(w.to).getUTCFullYear()])];

/** Does this date fall inside at least one receipt window? */
export function dateInWindows(span: DateSpan, windows: readonly Window[]): boolean {
  return windows.some((w) =>
    span.candidates(yearsOf(w)).some((day) => {
      const last = span.wholeMonth ? Date.UTC(new Date(day).getUTCFullYear(), new Date(day).getUTCMonth() + 1, 0) : day;
      return last >= (w.from ?? -Infinity) && day <= w.to;
    }),
  );
}

/** Does a stated window match the length of at least one receipt window? An
 *  open-ended window has no length, so nothing matches it. */
/** The UTC start of the calendar unit containing `now`. */
function unitStart(unit: NonNullable<WindowPhrase['current']>, now: Date): number {
  const [y, mo, d] = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()];
  if (unit === 'week') return Date.UTC(y, mo, d - ((now.getUTCDay() + 6) % 7));
  if (unit === 'month') return Date.UTC(y, mo, 1);
  if (unit === 'quarter') return Date.UTC(y, mo - (mo % 3), 1);
  return Date.UTC(y, 0, 1);
}

export function phraseMatches(phrase: WindowPhrase, windows: readonly Window[], now: Date = new Date()): boolean {
  return windows.some((w) => {
    if (w.from === null) return false;
    // The unit so far: from its first day (a day of slack) to about now (two days of data lag).
    if (phrase.current) return Math.abs(w.from - unitStart(phrase.current, now)) <= DAY && w.to >= now.getTime() - 2 * DAY && w.to <= now.getTime() + DAY;
    const days = (w.to - w.from) / DAY;
    // Inclusive and exclusive readings of the same `to` differ by one day. CVL-527 (review of #1696): "yesterday" or
    // "today" over whole days (to written YYYY-MM-DD) is read inclusively, so 25–26 Oct is two days.
    const wholeDays = /^\d{4}-\d{2}-\d{2}$/.test(w.toText) && phrase.maxDays === 1;
    return (wholeDays ? [days + 1] : [days, days + 1]).some((d) => d >= phrase.minDays && d <= phrase.maxDays);
  });
}

/** "between 2026-09-10 and 2026-10-10" — the receipt's own window, for a
 *  corrected sentence. Only when exactly one bounded window is in play. */
export function windowWords(windows: readonly Window[]): string | null {
  const counted = windows.filter((w) => !w.previous);
  const only = counted.length === 1 ? counted[0] : undefined;
  if (!only || only.fromText === null) return null;
  return `between ${only.fromText.slice(0, 10)} and ${only.toText.slice(0, 10)}`;
}

/** Does a stated month match a receipt window that IS that month (a day of
 *  slack either end)? A window that merely overlaps it is a different period:
 *  "Visitors were 74 in September" about 13 Sep – 12 Oct is refused. */
export function periodMatches(period: MonthPeriod, windows: readonly Window[]): boolean {
  return windows.some((w) => {
    if (w.from === null) return false;
    return (period.year !== null ? [period.year] : yearsOf(w)).some((y) => {
      const first = utcDay(y, period.month, 1);
      const last = utcDay(y, period.month + 1, 0);
      return Math.abs((w.from as number) - first) <= DAY && Math.abs(w.to - last) <= DAY;
    });
  });
}
