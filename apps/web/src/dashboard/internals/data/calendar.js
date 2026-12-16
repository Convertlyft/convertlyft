// Calendar and daily-array mechanics for whichever workspace is on screen.
//
// [removed when published: a note that named a real site or a private business detail]
// one workspace's baked numbers, a hardcoded six-entry tenant roster and a
// DEFAULT_WS pointing at a specific account. That made onboarding a customer a
// code edit, silently redirected any workspace missing from the array, and gave
// the whole platform a favourite tenant. The roster now comes from
// `/workspaces`, and nothing here knows any workspace's name.
//
// Nothing is baked. A workspace with no data yet renders zeros, which is what it
// honestly has.
import { zoneDay } from '../reportZone';

const MS_DAY = 86_400_000;

// Where a calendar starts when the server has not said yet. A trailing window
// belongs to nobody in particular — the previous fallback was one workspace's
// first tracked day, which for every other tenant was an arbitrary date. At least
// as wide as the widest preset (60 days; the default, route.js DEFAULT_RANGE, is 7),
// so the first paint never calls a preset clamped while /summary is still on its way.
export const FALLBACK_WINDOW_DAYS = 60;

const localIso = (dt) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
};

export function fallbackStartIso(days = FALLBACK_WINDOW_DAYS) {
  return zoneDay(Date.now() - (days - 1) * MS_DAY);
}

// Today as YYYY-MM-DD in the site's report zone (K3) — the day the server counts it as, whatever the
// device's own zone.
export const todayIso = () => zoneDay(Date.now());

// The site's first day is the day it was added, which the roster answers as
// `firstDay` (workspaces.created_at, in the site's report zone — no event of a site can come
// before it; frame.js frameSite). Null until the roster has answered. It is a
// date the numbers start from, NOT a claim that tracking went live, so the range
// built on it says "Since Aug 8" and nothing on the page says "since live"
// (MVP-LAUNCH S7: a date nobody measured is never presented as one that was).

// Build a calendar: day count, labels, ranges, and index math from `startIso`
// through `endIso` (the site's today when not given; the server buckets days in
// the site's report zone, and todayIso is that zone's day).
//
// Two calendars are built from this. The page's calendar starts at the site's
// first day (above) and drives the range menu and every room. Home's own
// calendar starts at the /summary payload's `dataStart` and ends at its window's
// end, because Home's daily arrays are exactly that long.
//
// Without a start the calendar is a trailing window so ranges and charts keep
// working, but it says so (`startKnown`) and offers no "Since" range — that
// range would print the window's first day as if it were the site's.
/**
 * @param {string | null} dataStart  first day, YYYY-MM-DD
 * @param {boolean} [startKnown]     whether that is the site's own first day
 * @param {string | null} [endIso]   last day, YYYY-MM-DD; today when omitted
 */
export function calendarOf(dataStart, startKnown = Boolean(dataStart), endIso = null) {
  const startIso = dataStart || fallbackStartIso();
  const [y, m, d] = startIso.split('-').map(Number);
  const startMs = new Date(y, m - 1, d).getTime();
  const [ey, em, ed] = (endIso ?? '').split('-').map(Number);
  const [ty, tm, td] = todayIso().split('-').map(Number);
  const endMs = endIso ? new Date(ey, em - 1, ed).getTime() : new Date(ty, tm - 1, td).getTime();
  const days = Math.max(1, Math.round((endMs - startMs) / MS_DAY) + 1);
  const labels = Array.from({ length: days }, (_, i) =>
    new Date(y, m - 1, d + i).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
  );
  // `days` per range = how many trailing entries of the daily arrays fall inside
  // it; `back` shifts the window's end that many days before today.
  const ranges = [
    { key: 'today', label: `Today (${labels[days - 1]})`, days: 1 },
    { key: 'yesterday', label: 'Yesterday', days: 1, back: 1 },
    { key: '7d', label: 'Last 7 days', days: 7 },
    { key: '14d', label: 'Last 14 days', days: 14 },
    { key: '30d', label: 'Last 30 days', days: 30 },
    { key: '60d', label: 'Last 60 days', days: 60 },
    ...(startKnown ? [{ key: 'live', label: `Since ${labels[0]}`, days }] : []),
  ];
  // Resolve the active range to [start, end] indices into the daily arrays,
  // clamped so a range survives switching to a shorter-lived workspace.
  // `clamped` is true when the requested window didn't fully fit this workspace.
  const windowOf = (rangeKey, custom) => {
    if (rangeKey === 'custom' && custom) {
      const end = Math.max(0, Math.min(custom.end, days - 1));
      return {
        start: Math.max(0, Math.min(custom.start, end)),
        end,
        clamped: custom.end > days - 1 || custom.start < 0,
      };
    }
    const r = ranges.find((x) => x.key === rangeKey) ?? ranges[ranges.length - 1];
    const end = Math.max(0, days - 1 - (r.back ?? 0));
    return {
      start: Math.max(0, end - r.days + 1),
      end,
      clamped: r.key !== 'live' && r.days + (r.back ?? 0) > days,
    };
  };
  // Calendar date (YYYY-MM-DD) of a daily-array index, device-local.
  const dateOfIndex = (i) => localIso(new Date(y, m - 1, d + i));
  return { startIso, startKnown, days, labels, ranges, windowOf, dateOfIndex };
}

/**
 * Whether a room knows the window it is about to read. Until the site's first
 * day is known the calendar is a stand-in, and a read of it is thrown away the
 * moment the real first day arrives — Analytics read /analytics and Search
 * Console twice for that, Paths, Sessions and Funnels their own route (PR #361,
 * then the 2026-10-05 follow-up; tests/e2e/window-reads.pw.mjs). Every room that
 * reads a dated window gates its read on this one rule.
 *
 * `rosterStatus` is the escape hatch: the first day comes from the roster
 * (/workspaces) since PR #359, so once the roster has answered, ok or failed,
 * waiting longer gains nothing. It used to be /summary's status, which off Home
 * stays 'loading' for good since #359, so a roster without a first day (a data
 * service older than #359) or a failed one left the room waiting forever.
 */
export const windowReady = (cal, rosterStatus) =>
  Boolean(cal?.startKnown) || rosterStatus === 'ok' || rosterStatus === 'failed';

const isoShift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * MS_DAY).toISOString().slice(0, 10);
const PRESET_DAYS = { today: [0, 0], yesterday: [1, 1], '7d': [6, 0], '14d': [13, 0], '30d': [29, 0] };

/**
 * What Home asks /summary for, as a query string ('' = the server's default,
 * the last 60 days). Presets ask for their own dates; Since asks from the site's
 * first day, and asks for nothing until that day is known rather than guess it;
 * a custom range asks for exactly its dates. The server validates and clamps
 * (summaryWindow in apps/web/summary-sql.mjs) and echoes what it read.
 */
export function summaryQuery(rangeKey, { fromIso, toIso, firstDay, today }) {
  const q = (from, to) => `from=${from}&to=${to}`;
  if (PRESET_DAYS[rangeKey]) {
    const [back, end] = PRESET_DAYS[rangeKey];
    return q(isoShift(today, -back), isoShift(today, -end));
  }
  if (rangeKey === 'live') return firstDay ? q(firstDay, today) : '';
  if (rangeKey === 'custom') return fromIso && toIso ? q(fromIso, toIso) : '';
  return ''; // '60d' and anything unknown: the default window
}

const fmtDay = (iso, withYear) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  });

/** The dates a /summary window covers, in words: "Aug 6 – Oct 4", "Oct 1", or
 *  "Dec 20, 2025 – Jan 10, 2026" when it crosses a year. */
export function coverageLabel(win) {
  if (!win?.from || !win?.to) return '';
  if (win.from === win.to) return fmtDay(win.from, false);
  const years = win.from.slice(0, 4) !== win.to.slice(0, 4);
  return `${fmtDay(win.from, years)} – ${fmtDay(win.to, years)}`;
}

/**
 * What the numbers on Home say they cover. A preset keeps its name ("Last 30
 * days", "Since Aug 8"), and says when the site is younger than it — the same
 * words the range button uses. Anything else is named by the dates /summary
 * actually read, so the label can never claim a day the numbers do not cover.
 */
export function rangeLabelFor(rangeKey, cal, win) {
  const r = rangeKey !== 'custom' ? cal.ranges.find((x) => x.key === rangeKey) : null;
  if (!r) return coverageLabel(win);
  const w = cal.windowOf(rangeKey);
  return w.clamped ? `${r.label} (only ${w.end - w.start + 1}d tracked)` : r.label;
}

/** The payload's window as indices into Home's own calendar (dataStart..window end). */
export function homeWindow(homeCal, win) {
  const idx = (iso) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${homeCal.startIso}T00:00:00Z`)) / MS_DAY);
  const clamp = (i) => Math.max(0, Math.min(homeCal.days - 1, i));
  return { start: clamp(idx(win.from)), end: clamp(idx(win.to)) };
}

// Home's channel and device tiles (2026-10-13): /summary's per-day `channels` and
// `devices` (apps/web/channel-sql.mjs CHANNEL_CODES / DEVICE_CODES, the Analytics
// channel table's own expression) → the daily array each one becomes.
export const CHANNEL_SERIES = {
  paid: 'channelPaid',
  direct: 'channelDirect',
  organic_search: 'channelOrganic',
  social: 'channelSocial',
  campaign: 'channelCampaign',
  llm_referral: 'channelAi',
  referral: 'channelReferral',
  email: 'channelEmail',
  ai_referral: 'channelAgents',
  unknown: 'channelUnrecorded',
};
export const DEVICE_SERIES = { phone: 'devicePhone', desktop: 'deviceDesktop', unrecorded: 'deviceUnrecorded' };
const SERIES_NAMES = [...Object.values(CHANNEL_SERIES), ...Object.values(DEVICE_SERIES), 'channelOther'];

// Everything else: the visits that are not paid, direct or organic search.
const restOf = (sessions, ch) => sessions - ch.paid - ch.direct - ch.organic_search;

// Replace today's slot (last index) with fresh numbers from /live, which counts
// today by the same channels and devices (live-sql.mjs). A /live without that
// split (a server older than it) patches nothing: today stays as /summary gave
// it, rather than mixing fresh visits with old channel counts or a made-up 0.
export function patchDaily(daily, live) {
  if (!live || !live.channels || !live.devices) return daily;
  const rep = (arr, v) => {
    const copy = [...arr];
    copy[copy.length - 1] = v;
    return copy;
  };
  const out = {
    ...daily,
    visitors: rep(daily.visitors, live.visitors),
    sessions: rep(daily.sessions, live.sessions),
    conversions: rep(daily.conversions, live.conversions),
    events: rep(daily.events, live.events),
    channelOther: rep(daily.channelOther, restOf(live.sessions, live.channels)),
  };
  for (const [code, name] of Object.entries(CHANNEL_SERIES)) out[name] = rep(daily[name], live.channels[code]);
  for (const [code, name] of Object.entries(DEVICE_SERIES)) out[name] = rep(daily[name], live.devices[code]);
  return out;
}

// /summary returns one row per day — pivot into the column arrays the charts eat.
// Lives here rather than in Dashboard.jsx, which polish-guard holds under 500 lines.
export function shapeSummary(raw) {
  const rows = raw.daily ?? [];
  const g = (k) => rows.map((r) => r[k]);
  const sessions = g('sessions');
  const split = (group, map) => Object.fromEntries(Object.entries(map).map(([code, name]) => [name, rows.map((r) => r[group][code])]));
  return {
    name: raw.name,
    at: raw.at,
    dataStart: raw.dataStart,
    // The site's first day, the window /summary actually read (what every label
    // on Home names), and the first day of the daily arrays (calendar.js).
    firstDay: raw.firstDay ?? null,
    window: raw.window ?? null,
    // The site's day it was read on, and whether purchases are tracked and how
    // many visits ordered in the window (summary-sql.mjs). Null from a server
    // that does not send them: unknown, never a guess.
    today: raw.today ?? null,
    purchase: raw.purchase ?? null,
    workspaces: raw.workspaces ?? [],
    totals: raw.totals,
    pages: (raw.pages ?? []).map((p, i) => ({ id: i + 1, ...p })),
    countries: raw.countries ?? [],
    countrySightings: Number(raw.countrySightings ?? 0),
    // CVL-921 S19: the figures /summary estimated (a sketch, not a count), by name: 'pages.visitors', 'countries', …
    estimated: Array.isArray(raw.estimated) ? raw.estimated : [],
    daily: {
      sessions,
      visitors: g('visitors'),
      conversions: g('conversions'),
      events: g('events'),
      ...split('channels', CHANNEL_SERIES),
      ...split('devices', DEVICE_SERIES),
      channelOther: rows.map((r) => restOf(r.sessions, r.channels)),
      // CVL-388 S10: From Google, only when the server sent it (an older one did not: unmeasured, never 0).
      ...(rows.length && rows.every((r) => typeof r.google === 'number') ? { google: g('google') } : {}),
      // CVL-484: per channel series, the visits that came back carried forward from it (counted as direct), only when
      // the server sent them (summary-sql.mjs cameBack, under CVL_CHANNEL_THIS_VISIT).
      ...(rows.length && rows.every((r) => r.cameBack) ? { cameBack: Object.fromEntries(Object.entries(CHANNEL_SERIES)
        .map(([code, name]) => [name, rows.map((r) => r.cameBack[code] ?? 0)])) } : {}),
    },
  };
}

// The shape every consumer expects, with nothing in it. Used until /summary
// answers, after it fails, and on every page but Home (frame.js) — for EVERY
// workspace, with no tenant special-cased. The name and the first day are the
// roster's (/workspaces), which the frame always has.
// L10: one empty pages list for every empty view, so the header's memoised Search
// is not re-rendered by a fresh [] while Home has no summary yet. Frozen: shared.
const NO_PAGES = Object.freeze([]);

export function emptyView(wsId, workspaces = []) {
  const row = workspaces.find((w) => w.id === wsId);
  return {
    name: row?.name ?? 'this workspace',
    at: null,
    firstDay: row?.firstDay ?? null,
    window: null,
    dataStart: null,
    today: null,
    purchase: null,
    workspaces,
    totals: { visitors: 0, sessions: 0, conversions: 0, events: 0 },
    daily: {
      sessions: [], visitors: [], conversions: [], events: [],
      ...Object.fromEntries(SERIES_NAMES.map((name) => [name, []])),
    },
    pages: NO_PAGES,
    countries: [],
    countrySightings: 0,
    estimated: [],
  };
}
