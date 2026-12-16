// The question lives in the page address. This file turns the address into a
// state object and back, so a copied link reopens the exact same question and
// the browser's Back button undoes one cut at a time. The moves at the end are
// every change a click or a terminal command makes to a question, written once.
import { DIM, DIMENSIONS, MEASURES } from './defs.js';
import { valueLabel } from './format.js';

export const RANGES = [['today', 'Today so far', 0], ['1d', 'Yesterday', 1], ['7d', 'Last 7 days', 7], ['14d', 'Last 14 days', 14], ['28d', 'Last 28 days', 28], ['90d', 'Last 90 days', 90], ['180d', 'Last 180 days', 180], ['365d', 'Last 365 days', 365]];
// Any whole number of days back works too ("45d"), up to MAX_DAYS: the presets are only shortcuts.
export const MAX_DAYS = 1095;
// "today" is today up to now: one day long, still filling, never compared and never fixed (live.js window, format.js asOf).
export const TODAY = 'today';
export const isToday = (r) => r === TODAY;
export const rangeDays = (r) => {
  if (isToday(r)) return 1;
  const d = Number(/^(\d{1,4})d$/.exec(String(r))?.[1]);
  return d >= 1 && d <= MAX_DAYS ? d : undefined;
};
export const rangeLabel = (r) => RANGES.find(([k]) => k === r)?.[1] || (rangeDays(r) === 1 ? 'Yesterday' : `Last ${rangeDays(r)} days`);
/** The dates of a question in words: "Last 7 days", or "7 days to 2026-11-10" when the days are fixed. */
export const rangeText = (st) => (st.to ? `${rangeDays(st.range)} days to ${st.to}` : rangeLabel(st.range));
// [removed when published: a note that named a real site or a private business detail]
export const defaultRange = (src) => (src === 'live' ? '7d' : '28d');

// src is where the answer comes from: the invented sample, or the live database (then ws is the site).
// `to` fixes the last day (YYYY-MM-DD, UTC) instead of "ending yesterday"; open.user is the user opened in the sheet.
// Both make a link exact, so the page never shows them in a plain address: it seals them (see sealed()).
export const DEFAULTS = { src: 'sample', ws: null, range: '28d', to: null, measure: 'users', group: [], filters: [], grain: 'day', compare: false, sort: null, all: false, open: null, rev: true };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/, USER_ID = /^[\w.:-]{1,100}$/;
const realDay = (d) => DAY_TEXT.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);
/** True when the question names something a plain address must not carry: fixed days or an opened user. */
export const sealed = (st) => !!(st.to || st.open?.user);

/** Hours suit up to 7 days, weeks need at least 14, a single day is read by the hour. */
export function fitGrain(grain, range) {
  const d = rangeDays(range);
  if (d === 1) return 'hour';
  if (grain === 'hour' && d > 7) return 'day';
  if (grain === 'week' && d < 14) return 'day';
  return grain;
}

const parseFilter = (text) => {
  const [dim, op, ...rest] = text.split(':');
  return { dim, op: op === 'not' ? 'not' : 'is', value: rest.join(':') };
};
const writeFilter = (f) => `${f.dim}:${f.op}:${f.value}`;

/** `hash` defaults to the page address; the local program and the terminal pass their own. */
export function readState(dimKeys, measureKeys, hash = location.hash) {
  const q = hash.indexOf('?');
  const p = new URLSearchParams(q < 0 ? '' : hash.slice(q + 1));
  const known = (f) => dimKeys.includes(f.dim) && f.value !== '';
  const st = structuredClone(DEFAULTS);

  if (p.get('src') === 'live') st.src = 'live';
  if (UUID.test(p.get('ws') || '')) st.ws = p.get('ws').toLowerCase();
  st.range = rangeDays(p.get('range')) ? p.get('range') : defaultRange(st.src);
  if (realDay(p.get('to') || '')) st.to = p.get('to');
  if (measureKeys.includes(p.get('m'))) st.measure = p.get('m');
  st.group = [...new Set(p.getAll('g'))].filter((k) => dimKeys.includes(k)).slice(0, 2);
  st.filters = p.getAll('f').map(parseFilter).filter(known);
  if (['hour', 'day', 'week'].includes(p.get('grain'))) st.grain = p.get('grain');
  st.grain = fitGrain(st.grain, st.range);
  st.compare = p.get('cmp') === '1' && !isToday(st.range);
  if (isToday(st.range)) st.to = null;
  st.all = p.get('all') === '1';
  st.rev = p.get('rev') !== '0'; // revenue is read unless a question says rev=0 (CVL-994, Orch 1 Dec)

  const sort = p.get('sort');
  if (sort) {
    const [key, dir] = sort.split('.');
    st.sort = { key, dir: dir === 'asc' ? 'asc' : 'desc' };
  }
  if (p.get('open') === '1') {
    const t = (p.get('ot') || '').split('-').map(Number);
    const n = Number(p.get('on'));
    st.open = {
      filters: p.getAll('o').map(parseFilter).filter(known),
      t: t.length === 2 && t.every((x) => Number.isFinite(x) && x > 0) ? t : null,
      n: p.has('on') && Number.isFinite(n) ? n : null,
      who: p.get('ow') === 'converted' ? 'converted' : null, // only the users who converted
      user: USER_ID.test(p.get('ou') || '') ? p.get('ou') : null,
    };
  }
  return st;
}

/** Any address (or bare query text) as a question, with unknown fields and measures dropped. */
export const parse = (hash) => readState(DIMENSIONS.map((d) => d.key), MEASURES.map((m) => m.key), String(hash ?? ''));

export function toHash(st) {
  const p = new URLSearchParams();
  if (st.src === 'live') { p.set('src', 'live'); if (st.ws) p.set('ws', st.ws); }
  if (st.range !== defaultRange(st.src)) p.set('range', st.range);
  if (st.to) p.set('to', st.to);
  if (st.measure !== DEFAULTS.measure) p.set('m', st.measure);
  for (const g of st.group) p.append('g', g);
  for (const f of st.filters) p.append('f', writeFilter(f));
  if (st.grain !== 'day') p.set('grain', st.grain);
  if (st.compare) p.set('cmp', '1');
  if (st.sort) p.set('sort', `${st.sort.key}.${st.sort.dir}`);
  if (st.all) p.set('all', '1');
  if (st.rev === false) p.set('rev', '0');
  if (st.open) {
    p.set('open', '1');
    if (st.open.n != null) p.set('on', st.open.n);
    for (const f of st.open.filters) p.append('o', writeFilter(f));
    if (st.open.t) p.set('ot', st.open.t.join('-'));
    if (st.open.who) p.set('ow', st.open.who);
    if (st.open.user) p.set('ou', st.open.user);
  }
  const qs = p.toString();
  return `#/workbench${qs ? `?${qs}` : ''}`;
}

// ---- moves ----
// Each move takes a question and returns the next one; nothing here reads data or
// touches the page. The screen's clicks and the terminal's commands call the same
// moves, so "only", "reset" or "live" mean the same thing wherever they come from.
// Moves that change who is counted close the users sheet; a measure, a compare or a
// grouping does not change the users behind the open number, so the sheet stays.
const bad = (message) => Object.assign(new Error(message), { code: 400 });
const fresh = (src, ws = null) => ({ ...structuredClone(DEFAULTS), src, ws: src === 'live' ? ws : null, range: defaultRange(src) });

export const MOVES = {
  // "Only X" replaces any earlier pick on that field; "Also keep X" adds X to the values kept (A or B);
  // "Exclude X" takes X out of the values kept, or, when X is the only one kept or none is, adds it to the list left out.
  only: (st, dim, value) => ({ ...st, filters: [...st.filters.filter((f) => f.dim !== dim), { dim, op: 'is', value: String(value) }], open: null }),
  also: (st, dim, value) => ({ ...st, filters: [...st.filters.filter((f) => !(f.dim === dim && f.value === String(value))), { dim, op: 'is', value: String(value) }], open: null }),
  exclude(st, dim, value) {
    value = String(value);
    const kept = st.filters.filter((f) => f.dim === dim && f.op === 'is');
    if (kept.some((f) => f.value === value) && kept.length > 1) return { ...st, filters: st.filters.filter((f) => !(f.dim === dim && f.value === value)), open: null };
    return { ...st, filters: [...st.filters.filter((f) => !(f.dim === dim && (f.op === 'is' || f.value === value))), { dim, op: 'not', value }], open: null };
  },
  // "is A or B" and "is not A or B" switch into each other with every value kept.
  flip(st, dim, op) {
    const to = op === 'is' ? 'not' : 'is';
    const moved = st.filters.filter((f) => f.dim === dim && f.op === op).map((f) => ({ ...f, op: to }));
    return { ...st, filters: [...st.filters.filter((f) => f.dim !== dim), ...moved], open: null };
  },
  // With an operator, the filters on that field with it; with a field only, all its filters; with nothing, every filter.
  drop: (st, dim = null, op = null) => ({ ...st, filters: dim == null ? [] : st.filters.filter((f) => !(f.dim === dim && (!op || f.op === op))), open: null }),
  // `dims` becomes the grouping. With `toggle`, one field is added (keeping the last two) or taken away, as a click does.
  group(st, dims, toggle = false) {
    const list = (Array.isArray(dims) ? dims : [dims]).filter((k) => k !== 'none');
    const group = !toggle ? [...new Set(list)].slice(0, 2) : st.group.includes(list[0]) ? st.group.filter((k) => k !== list[0]) : [...st.group, list[0]].slice(-2);
    return { ...st, group, sort: null, all: false };
  },
  // Switching between sample and live starts a clean question: the two do not share every field.
  source: (st, src, ws = st.ws) => fresh(src === 'live' ? 'live' : 'sample', ws),
  site: (st, ws) => (st.src === 'live' ? { ...st, ws, filters: [], open: null } : fresh('live', ws)),
  reset: (st) => fresh(st.src, st.ws),
  range(st, range) {
    if (!rangeDays(range)) throw bad(`Use a whole number of days such as 45d, or one of: ${RANGES.map(([k]) => k).join(', ')}.`);
    return { ...st, range, open: null };
  },
  measure(st, key) {
    if (!MEASURES.some((m) => m.key === key)) throw bad(`No measure called "${key}". Use one of: ${MEASURES.map((m) => m.key).join(', ')}.`);
    return { ...st, measure: key };
  },
  compare(st, on) {
    on = on === true || on === 'on';
    if (on && isToday(st.range)) throw bad('Today so far is not complete, so it is not compared with an earlier period. Pick whole days (wb range 1d) to compare.');
    return { ...st, compare: on };
  },
  // The table's order: a measure (users, rate, …), the first group's values (group) or the change (change), high to low
  // unless asc. The screen's column headings make the same move.
  sort(st, key, dir = 'desc') {
    const k = key === 'group' ? 'g0' : key === 'change' ? 'delta' : key;
    if (!MEASURES.some((m) => m.key === k) && k !== 'g0' && k !== 'delta') throw bad(`Sort by a measure (${MEASURES.map((m) => m.key).join(', ')}), group or change.`);
    if (dir !== 'asc' && dir !== 'desc') throw bad('Sort high to low (desc) or low to high (asc).');
    if (k === 'g0' && !st.group.length) throw bad('There is no group to sort by: group first (wb group <field>).');
    if (k === 'delta' && !st.compare) throw bad('There is no change to sort by: compare first (wb compare on).');
    return { ...st, sort: { key: k, dir } };
  },
  // Fix the days to end on `day` (YYYY-MM-DD), or let them roll again with nothing.
  fix(st, day = null) {
    if (day != null && !realDay(String(day))) throw bad('Fix the days with a last day as YYYY-MM-DD, or nothing to let them roll.');
    if (day != null && isToday(st.range)) throw bad('Today so far always ends now, so it cannot be fixed. Pick whole days first (wb range 1d).');
    return { ...st, to: day ?? null };
  },
  // The whole question from text, on the same source and site. The range stays unless the text names one.
  show(st, text = '') {
    const qs = String(text).replace(/^.*\?/, ''), asked = parse(`#/workbench?${qs}`);
    return { ...asked, src: st.src, ws: st.ws, range: /(^|&)range=/.test(qs) ? asked.range : st.range, to: /(^|&)to=/.test(qs) ? asked.to : st.to };
  },
};

/** Apply one move by name. Unknown moves are refused; the result always has a grain that fits its range. */
export function move(st, name, ...args) {
  if (!Object.hasOwn(MOVES, name)) throw bad(`No move called "${name}".`);
  const next = MOVES[name](st, ...args);
  const today = isToday(next.range) ? { compare: false, to: null } : {};
  return { ...next, ...today, grain: fitGrain(next.grain, next.range) };
}

/** The question in plain words: its dates, its grouping and its filters, one per field and operator as on screen ("Device is Mobile or Tablet"). */
export function describe(st) {
  const label = (k) => DIM[k]?.label || k, cuts = new Map();
  for (const f of st.filters) (cuts.get(`${f.dim}:${f.op}`) || cuts.set(`${f.dim}:${f.op}`, { ...f, values: [] }).get(`${f.dim}:${f.op}`)).values.push(f.value);
  return [rangeText(st), st.group.length && `grouped by ${st.group.map(label).join(' and ')}`,
    ...[...cuts.values()].map((c) => `${label(c.dim)} ${c.op === 'is' ? 'is' : 'is not'} ${c.values.map((v) => valueLabel(v, c.dim)).join(' or ')}`)].filter(Boolean).join(' · ');
}
