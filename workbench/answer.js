// The Answer module: the one place a question becomes an answer.
//
// A source (sample.js or live.js) only counts: for a question it has been told
// it can answer, it returns raw counts (totals, groups, activity per time bucket,
// the users behind an open number) and the list of fields it knows. Everything
// else is done here, once, for both sources: checking the cuts against that list,
// the time buckets, the chart lines, the table, its sort and the user list. So
// the screen, the terminal and the notebook can never disagree about a number.
//
// There are two reads, and only two: answer(question, page) and values(question,
// field). Each is kept for a minute, in memory only, and a read still running
// is shared by everyone who asks for it meanwhile.
import { DIM, DIMENSIONS, MEASURES, NO_CURRENCY } from './defs.js';
import { DAY, HOUR } from './data.js';
import { parse, toHash } from './state.js';
import * as F from './format.js';
import { parseSteps, stepLabel, stepText } from './funnel.js';

const STEP = { hour: HOUR, day: DAY, week: 7 * DAY };
const LINES = 4; // chart lines before the rest fold into "Other"
const KEEP = 60000, MAX_KEPT = 60;
// A funnel step that keeps fewer than 5% of the step before is said to be thin, and the funnel says what it found.
const THIN = 0.05;
const MEASURE_KEYS = MEASURES.map((m) => m.key);
const oops = (code, message) => Object.assign(new Error(message), { code });
/** The HTTP status an API error is answered with: its own code when that is one (400–599), else 502. A timeout's code is 23 and a failed lookup's is a word; neither is a status, and sending one crashes the server. */
export const statusOf = (err) => (Number.isInteger(err?.code) && err.code >= 400 && err.code <= 599 ? err.code : 502);

/**
 * Raw counts in, every measure out. Revenue is kept per currency and never added across currencies: byCurrency holds
 * [currency, amount, orders], and the average order (aov) is a currency's amount over its orders. USD first, then by
 * code, and the revenue whose currency could not be read (NO_CURRENCY, CVL-1061) last.
 */
const curRank = (c) => (c === 'USD' ? 0 : c === NO_CURRENCY ? 2 : 1);
export function bundle(x) {
  const users = Number(x?.users || 0), converted = Number(x?.converted || 0);
  const byCurrency = [...(x?.byCurrency || [])].map(([c, v, n]) => [c, Number(v), Number(n || 0)]).sort((a, b) => curRank(a[0]) - curRank(b[0]) || a[0].localeCompare(b[0]));
  const one = byCurrency.length === 1 ? byCurrency[0] : null;
  return {
    users, visits: Number(x?.visits || 0), events: Number(x?.events || 0), converted, rate: users ? converted / users : null,
    revenue: one ? one[1] : byCurrency.length ? null : 0, currency: one ? one[0] : byCurrency.length ? 'mixed' : null,
    aov: one && one[2] ? one[1] / one[2] : null,
    currencies: byCurrency.map((c) => c[0]), byCurrency,
  };
}

/** The label of the row that holds the purchases no counted user made, so a table's revenue adds up to the product's total. */
export const GAP_ROW = 'Not in a counted visit (bots, internal, unattributed)';

/** The sort in force: the one asked for if it fits this table, else the default. Revenue sorts by one currency, never across. */
export function sortOf(view, currencies = []) {
  const grouped = view.group.length > 0;
  let key = view.sort?.key;
  if ((key === 'revenue' || key === 'aov') && currencies.length) key = `${key === 'aov' ? 'aov' : 'rev'}:${currencies[0]}`;
  const ok = key && ((MEASURE_KEYS.includes(key)) || (/^(rev|aov):/.test(key) && currencies.includes(key.slice(4))) || (key === 'delta' && view.compare)
    || (grouped ? key === 'g0' || (key === 'g1' && view.group.length > 1) : key === '_t'));
  return ok ? { key, dir: view.sort.dir } : grouped ? { key: 'users', dir: 'desc' } : { key: '_t', dir: 'asc' };
}

/** Sorts a table in place by the sort in force and returns that sort. */
export function sortTable(table, view, currencies = []) {
  const sort = sortOf(view, currencies), dir = sort.dir === 'asc' ? 1 : -1;
  const rank = (key, v) => { const order = DIM[key]?.order; return order ? order.indexOf(v) : v; };
  const read = (r) => {
    if (sort.key === '_t') return r.t.from;
    if (sort.key === 'g0' || sort.key === 'g1') { const j = Number(sort.key[1]); return rank(view.group[j], r.values[j]); }
    if (sort.key === 'delta') return r.prev ? F.change(view.measure, F.num(view.measure, r.m), F.num(view.measure, r.prev)) : null;
    if (sort.key.startsWith('rev:')) return r.m.byCurrency.find(([c]) => c === sort.key.slice(4))?.[1] ?? null;
    if (sort.key.startsWith('aov:')) { const x = r.m.byCurrency.find(([c]) => c === sort.key.slice(4)); return x && x[2] ? x[1] / x[2] : null; }
    return F.num(sort.key, r.m);
  };
  table.sort((a, b) => {
    const x = read(a), y = read(b);
    if (x == null || y == null) return (x == null) - (y == null); // empty values last, either way
    return (typeof x === 'string' ? x.localeCompare(y, 'en', { numeric: true }) : x - y) * dir;
  });
  return sort;
}

/**
 * Checks a question against what a source can answer. A cut the source cannot make is
 * taken out and reported, never silently ignored: numbers that ignore a visible cut
 * would be wrong under it. The answer then carries the question it really answered.
 */
export function checkQuestion(st, source) {
  const has = new Set(source.fields), dropped = [], label = (k) => DIM[k]?.label || k;
  const name = source.name === 'live' ? 'live' : 'sample';
  const keep = (f, what) => has.has(f.dim) || (dropped.push({ what, dim: f.dim, text: `${label(f.dim)} is not on ${name} data yet, so ${what === 'group' ? 'the grouping by it' : 'that filter'} was removed.` }), false);
  const group = st.group.filter((dim) => keep({ dim }, 'group'));
  const filters = st.filters.filter((f) => keep(f, 'filter'));
  let measure = st.measure;
  if (!source.measures.includes(measure)) {
    dropped.push({ what: 'measure', key: measure, text: `${MEASURES.find((m) => m.key === measure).label} is not on ${name} data yet, so the chart shows users.` });
    measure = 'users';
  }
  const open = st.open && { ...st.open, filters: st.open.filters.filter((f) => keep(f, 'filter')) };
  // Revenue is read unless the question says rev=0; a revenue measure or sort asks for it whatever rev says.
  const rev = st.rev !== false || measure === 'revenue' || measure === 'aov' || /^(revenue|aov|rev:|aov:)/.test(st.sort?.key ?? '');
  return { view: { ...st, group, filters, measure, open, rev }, dropped };
}

/** The headline as plain data: what the terminal prints and what a script reads. */
export function plain(a) {
  const flat = (m) => ({ users: m.users, visits: m.visits, events: m.events, converted: m.converted, rate: m.rate, revenue: Object.fromEntries(m.byCurrency) });
  const v = a.view, grouped = v.group.length > 0;
  return {
    question: a.question, source: a.source, sample: a.source === 'sample', site: a.site?.name || null, unit: 'user', range: v.range, fixed_to: v.to, group: v.group, filters: v.filters, compare: v.compare, measure: v.measure, revenue_read: a.revenueRead,
    dropped: a.dropped, total: flat(a.total), before: a.prev ? flat(a.prev) : null,
    before_from: a.prev ? new Date(a.beforeFrom).toISOString() : null, before_to: a.prev ? new Date(a.from).toISOString() : null,
    // CVL-994 A8: a group's values sit apart from the figures (a group by converted is Yes/No, the figure a count).
    rows: a.table.map((r) => ({ ...(grouped ? { group_values: Object.fromEntries(v.group.map((k, j) => [k, r.values[j]])) } : { period: r.gap ? r.label : r.t.full }), ...flat(r.m), ...(v.compare ? { before: r.prev ? flat(r.prev) : null } : {}) })),
    // The number open on screen, if any: the terminal sees the same users the sheet lists.
    open: v.open && a.drill ? { count: a.drill.count, clicked: v.open.n, filters: v.open.filters, who: v.open.who, user: v.open.user, from: new Date(a.drill.from).toISOString(), to: new Date(a.drill.to).toISOString() } : null,
    other_flag: a.series.find((se) => se.other)?.flag || null,
    matched: a.total.users, in_range: a.inRange, from: new Date(a.from).toISOString(), to: new Date(a.to).toISOString(), ms: a.ms,
    // A site that counts its own days: their zone, where they were read from, and why when that was the slower way. Null: whole UTC days.
    days: a.days,
    as_of: a.asOf, // CVL-994 A5: complete through, the days and zone, where and when it was read
    first_day: a.firstDay ? new Date(a.firstDay).toISOString() : null, // set when the period before has no users
  };
}

export function createAnswers(sources) {
  const kept = new Map(); // read key -> { at, p, done }

  /**
   * One read per key for a minute; asking again while it runs waits for the same read.
   * Each asker may bring a `signal`. When every asker that is still waiting has withdrawn,
   * the read is withdrawn too (stopped on the database) and forgotten. An asker without a
   * signal (the terminal, the notebook) always waits, so its read is never withdrawn.
   */
  function remember(key, make, signal = null) {
    const now = Date.now();
    for (const [k, v] of kept) if (now - v.at >= KEEP) kept.delete(k);
    let entry = kept.get(key);
    const cached = !!entry?.done;
    if (!entry) {
      const ctl = new AbortController();
      entry = { at: now, p: null, done: false, waiting: 0, ctl };
      entry.p = make(ctl.signal);
      entry.p.then(() => { entry.done = true; }, () => { if (kept.get(key) === entry) kept.delete(key); });
      kept.set(key, entry);
      if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
    }
    if (entry.done) return { p: entry.p, cached, at: entry.at };
    entry.waiting++;
    if (signal) {
      const leave = () => {
        if (entry.done || --entry.waiting > 0) return;
        if (kept.get(key) === entry) kept.delete(key);
        entry.ctl.abort();
      };
      if (signal.aborted) leave(); else signal.addEventListener('abort', leave, { once: true });
      // This asker stops waiting the moment it withdraws, whatever the read does.
      const mine = new Promise((resolve, reject) => {
        entry.p.then(resolve, reject);
        signal.addEventListener('abort', () => reject(Object.assign(new Error('Withdrawn.'), { name: 'AbortError' })), { once: true });
      });
      return { p: mine, cached, at: entry.at };
    }
    return { p: entry.p, cached, at: entry.at };
  }

  /** True when a read for this key is kept or running. */
  const has = (key) => { const v = kept.get(key); return !!v && Date.now() - v.at < KEEP; };
  /** Keeps a value made by another read, as if it had been read under this key. */
  function keep(key, value) {
    if (has(key)) return;
    kept.set(key, { at: Date.now(), p: Promise.resolve(value), done: true, waiting: 0, ctl: null });
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
  }

  const sourceOf = (st) => sources[st.src === 'live' ? 'live' : 'sample'];

  /** The question as the source can answer it. No read. */
  function check(question) {
    const st = typeof question === 'string' ? parse(question) : question, source = sourceOf(st);
    const { view, dropped } = checkQuestion(st, source);
    return { view, dropped, question: toHash(view), source };
  }

  // The dates a question covers, and its time buckets. A live site may count its own days (days.js): which days those
  // are is a read, kept for a minute like any other, so a change of measure or sort never asks again.
  async function windowOf(source, view, signal = null) {
    const w = source.windowFor
      ? source.forView(view, await remember(`window|${view.ws}|${view.range}|${view.to}|${view.grain}|${view.compare}`, (stop) => source.windowFor(view, stop), signal).p)
      : source.window(view.range, view.to);
    const step = STEP[view.grain];
    return { ...w, step, count: w.per ? Math.ceil(w.n / w.per) : Math.ceil((w.to - w.from) / step) };
  }

  // Live is read one site at a time; without a site there is nothing to count yet.
  async function placeOf(source, view) {
    if (!source.place) return { site: null, sites: null };
    return source.place(view.ws);
  }

  async function answer(question, page = 0, signal = null) {
    const { view, dropped, question: asked, source } = check(question);
    const { site, sites } = await placeOf(source, view);
    if (sources.live === source && !site) return { question: asked, view, dropped, source: 'live', needsSite: true, sites };
    const win = await windowOf(source, view, signal);
    // Measure, sort and "show all" are worked out here, after the read, so they never cost one.
    // The users behind an open number are kept apart from the rest of the answer, so opening a
    // number, paging its users and closing it again never re-read the chart and the table.
    const shut = { ...view, open: null }, o = view.open && { ...view.open, n: null, user: null };
    const mainKey = `answer|${toHash({ ...shut, measure: 'users', sort: null, all: false })}`;
    const usersKey = o && `users|${toHash({ ...shut, measure: 'users', sort: null, all: false, group: [], compare: false, grain: 'day', open: o })}|${page}`;
    const main = (stop) => source.counts(shut, win, 0, stop);
    let raw, cached, at; // at: when the read began (a kept answer is as old as its read; CVL-994 A5)
    if (!o) ({ p: raw, cached, at } = remember(mainKey, main, signal));
    else if (has(mainKey) || has(usersKey)) {
      const m = remember(mainKey, main, signal), u = remember(usersKey, (stop) => source.drill(view, win, page, stop), signal);
      raw = Promise.all([m.p, u.p]).then(([r, drill]) => ({ ...r, drill }));
      cached = m.cached && u.cached; at = Math.min(m.at, u.at);
    } else {
      // Neither is kept (a link that opens a number): one read makes both, and each half is kept on its own.
      ({ p: raw, cached, at } = remember(`both|${mainKey}|${usersKey}`, (stop) => source.counts(view, win, page, stop).then((r) => {
        keep(mainKey, { ...r, drill: null });
        keep(usersKey, r.drill);
        return r;
      }), signal));
    }
    const a = build(view, dropped, source, await raw, win, page, { site, sites, cached, at });
    // An earlier period with nobody in it: say from when this site has data, so its dashes are not read as a fall to zero.
    if (a.prev && !Number(a.prev.users) && source.firstDay) {
      a.firstDay = await remember(`first|${view.src}|${view.ws}`, (stop) => source.firstDay(view, stop), signal).p;
    }
    return a;
  }

  // A field's values are counted without that field's own filters, so with "Device is Mobile" the
  // device list still offers Desktop and Tablet to keep as well, and shows what is kept or left out.
  async function values(question, field, signal = null) {
    const checked = check(question), source = checked.source;
    const view = { ...checked.view, filters: checked.view.filters.filter((f) => f.dim !== field) };
    if (!source.fields.includes(field)) throw oops(404, `The ${source.name} data has no field "${field}".`);
    const { site } = await placeOf(source, view);
    if (sources.live === source && !site) throw oops(409, 'Live data needs a site. Pick one with: wb site <name>');
    const win = await windowOf(source, view, signal);
    // Only the dates, the site and the filters change a field's values.
    const key = `values|${view.src}|${view.ws}|${view.range}|${view.to}|${JSON.stringify(view.filters)}|${field}`;
    const got = remember(key, (stop) => source.values(view, win, field, stop), signal);
    const list = await got.p;
    return { field, question: toHash({ ...view, open: null }), values: list.values, count: list.count, known: list.values.map((v) => v.value), ms: list.ms, cached: got.cached };
  }

  /** A funnel on the question's users (funnel.js). Kept like any read: one read per question and steps for a minute. */
  async function funnel(question, stepTexts, signal = null) {
    const { view, source } = check(question);
    const steps = parseSteps(stepTexts).map(stepText);
    const { site } = await placeOf(source, view);
    if (sources.live === source && !site) throw oops(409, 'Live data needs a site. Pick one with: wb site <name>');
    const win = await windowOf(source, view, signal);
    // root-ed's R1 parity: with or without revenue are two reads, so rev is in the key; an answer without it says so.
    const read = view.rev !== false, key = `funnel|${view.src}|${view.ws}|${view.range}|${view.to}|${JSON.stringify(view.filters)}|${read ? '' : 'rev=0|'}${steps.join('\u0001')}`;
    const got = remember(key, (stop) => source.funnel(view, win, steps, stop), signal);
    const r = await got.p;
    const parsed = parseSteps(steps);
    return {
      question: toHash({ ...view, open: null }), source: source.name, site: site?.name || null, from: win.from, to: win.to, days: win.days || null, users: r.users,
      steps: parsed.map((s, i) => ({ step: steps[i], label: stepLabel(s), users: r.steps[i], ofFirst: r.steps[0] ? r.steps[i] / r.steps[0] : null, ofPrevious: i && r.steps[i - 1] ? r.steps[i] / r.steps[i - 1] : null,
        // Live only: the purchases in the dates of the people who reached the step, per currency (CVL-994 B4).
        ...(read ? { revenue: r.revenue ? bundle({ byCurrency: r.revenue[i] }).byCurrency.map(([currency, amount, orders]) => ({ currency, amount, orders, aov: orders ? amount / orders : null })) : null } : {}) })),
      revenue_read: read,
      dropped: r.dropped ?? null, // live only: per step after the first, the newest people who did not make it (CVL-1001)
      notes: await stepNotes(question, parsed, r.steps, signal),
      ms: r.ms, cached: got.cached, as_of: F.asOf({ from: win.from, to: win.to, source: source.name, days: win.days, readAt: got.at, today: win.today }),
    };
  }

  /** The event names of the question's site and dates, busiest first: what a funnel's event steps can be. */
  async function events(question, signal = null) {
    const { view, source } = check(question);
    const { site } = await placeOf(source, view);
    if (sources.live === source && !site) throw oops(409, 'Live data needs a site. Pick one with: wb site <name>');
    const win = await windowOf(source, view, signal);
    const got = remember(`events|${view.src}|${view.ws}|${view.range}|${view.to}`, (stop) => source.events(view, win, stop), signal);
    const r = await got.p;
    return { source: source.name, site: site?.name || null, from: win.from, to: win.to, days: win.days || null, keys: r.keys, cap: r.cap, counted: r.counted, ms: r.ms, cached: got.cached,
      as_of: F.asOf({ from: win.from, to: win.to, source: source.name, days: win.days, readAt: got.at, today: win.today }) };
  }

  /**
   * What a funnel should say about its own steps: an event step nobody reached because the site has no event of that
   * name in the dates, or one that keeps almost nobody of the step before. Read only when a step looks like that.
   */
  async function stepNotes(question, parsed, counts, signal) {
    const thin = parsed.map((s, i) => s.kind === 'event' && (i === 0 ? counts[0] === 0 : counts[i - 1] > 0 && counts[i] / counts[i - 1] < THIN));
    if (!thin.some(Boolean)) return [];
    const { keys } = await events(question, signal), byKey = new Map(keys.map((k) => [k.key, k]));
    const times = (k) => `${k.more ? 'more than ' : ''}${F.int(k.events)}`, common = keys.slice(0, 8).map((k) => `${k.key} (${times(k)})`).join(', ');
    return parsed.flatMap((s, i) => {
      if (!thin[i]) return [];
      const k = byKey.get(s.value);
      const stem = s.value.toLowerCase().slice(0, 4), near = keys.filter((x) => x.key.toLowerCase().startsWith(stem) || x.key.includes(s.value) || s.value.includes(x.key)).slice(0, 5);
      if (!k) return [`Step ${i + 1}: no event called "${s.value}" was sent in these days.${near.length ? ` Did you mean ${near.map((x) => `${x.key} (${times(x)})`).join(', ')}?` : ''} The most sent: ${common || 'none'}. All of them: wb events`];
      return [`Step ${i + 1} keeps ${F.int(counts[i])} of the ${F.int(counts[i - 1])} people of step ${i} (${F.pct(counts[i] / counts[i - 1], 1)}). "${s.value}" was sent ${times(k)} times in these days: check it is the step you mean (wb events).`];
    });
  }

  /** What one user did in the dates of the question. */
  async function story(question, id) {
    const { view, source } = check(question);
    const { site } = await placeOf(source, view);
    if (sources.live === source && !site) return null;
    return source.story(view, await windowOf(source, view), id);
  }

  /** The fields and measures a question's source can answer. Fixed lists: no read. */
  function fields(question) {
    const { source } = check(question), has = new Set(source.fields);
    return {
      source: source.name,
      fields: DIMENSIONS.filter((d) => has.has(d.key)).map(({ key, label, group, def, source: from }) => ({ key, label, group, definition: source.defs?.[key] || def, source: from })),
      measures: MEASURES.filter((m) => source.measures.includes(m.key)).map(({ key, label, def }) => ({ key, label, definition: source.measureDefs?.[key] || def })),
    };
  }

  return { check, answer, values, story, fields, funnel, events };
}

// CVL-994 (Orch, 1 Dec): an answer asked without revenue (rev=0) holds none, from any source, and says it was not read.
const dryM = (m) => m && { ...m, byCurrency: [] }, dryAll = (list) => (list || []).map((x) => ({ ...x, m: dryM(x.m) }));
const dry = (raw) => ({ ...raw, total: dryM(raw.total), prev: dryM(raw.prev), gap: [], gapPrev: [], groups: dryAll(raw.groups), groupsPrev: dryAll(raw.groupsPrev), time: dryAll(raw.time), timePrev: dryAll(raw.timePrev) });

function build(view, dropped, source, raw, win, page, { site, sites, cached, at }) {
  if (view.rev === false) raw = dry(raw);
  const { from, to, step, count, zone } = win;
  const hourly = view.grain === 'hour', grouped = view.group.length > 0;
  const name = (a, b) => (hourly ? F.hourFull(a, zone) : view.grain === 'week' ? `${F.dayShort(a, zone)} to ${F.dayShort(b - 1, zone)}` : F.dayFull(a, zone));
  // A site's own days are not all 24 hours long, so where each begins comes from the database (win.edges, days.js).
  const beforeFrom = win.edges ? win.edges[0] : 2 * from - to;
  const edge = (i) => (win.per ? win.edges[win.n + Math.min(win.n, i * win.per)] : Math.min(to, from + i * step));
  // With compare on, each bucket also names the earlier bucket it is set against: the same place in the period before.
  const back = (i) => (win.per ? win.edges[Math.min(win.n, i * win.per)] : beforeFrom + edge(i) - from);
  const buckets = Array.from({ length: count }, (_, i) => {
    const a = edge(i), b = edge(i + 1);
    return { from: a, to: b, full: name(a, b), short: hourly && count <= 24 ? F.hourShort(a, zone) : F.dayShort(a, zone), was: view.compare ? name(back(i), back(i + 1)) : null };
  });
  const total = bundle(raw.total), prev = raw.prev ? bundle(raw.prev) : null;

  // Per bucket, add up the lines: each user is in exactly one group, so the sum is still a count of people.
  const perBucket = (list, onlyLine) => {
    const out = Array.from({ length: count }, () => ({ users: 0, visits: 0, events: 0, converted: 0, rev: new Map(), orders: new Map() }));
    for (const t of list) {
      if (t.b < 0 || t.b >= count || (onlyLine && !onlyLine(t.line))) continue;
      const o = out[t.b];
      for (const k of ['users', 'visits', 'events', 'converted']) o[k] += Number(t.m[k] || 0);
      for (const [c, v, n] of t.m.byCurrency || []) { o.rev.set(c, (o.rev.get(c) || 0) + Number(v)); o.orders.set(c, (o.orders.get(c) || 0) + Number(n || 0)); }
    }
    return out.map((o) => bundle({ ...o, byCurrency: [...o.rev].map(([c, v]) => [c, v, o.orders.get(c)]) }));
  };
  const timeM = perBucket(raw.time), beforeM = view.compare ? perBucket(raw.timePrev || []) : null;
  const pick = (list) => list.map((m) => F.num(view.measure, m));

  // Chart lines: the biggest groups by users, the rest folded into "Other".
  let series;
  if (grouped && total.users) {
    const order = new Map();
    for (const g of raw.groups) order.set(g.values[0], (order.get(g.values[0]) || 0) + Number(g.m.users));
    const top = [...order].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).map((x) => x[0]);
    const head = new Set(top.slice(0, LINES));
    series = top.slice(0, LINES).map((name) => ({ name, values: pick(perBucket(raw.time, (l) => l === name)) }));
    if (top.length > LINES) {
      // Kept, but flagged when the folded rest outweighs a line drawn on its own: it then reads like a real group.
      const users = top.slice(LINES).reduce((n, name) => n + order.get(name), 0), beats = top.slice(0, LINES).filter((name) => order.get(name) < users).length;
      series.push({ name: `Other (${top.length - LINES})`, other: true, values: pick(perBucket(raw.time, (l) => !head.has(l))),
        flag: beats ? { groups: top.length - LINES, users, beats } : null });
    }
  } else {
    series = [{ name: 'This period', values: pick(timeM) }];
    if (beforeM) series.push({ name: 'The period before', prev: true, values: pick(beforeM) });
  }

  let table;
  if (grouped) {
    const key = (values) => values.join('\u0001');
    const earlier = new Map((raw.groupsPrev || []).map((g) => [key(g.values), bundle(g.m)]));
    table = raw.groups.map((g) => ({ values: g.values, m: bundle(g.m), prev: earlier.get(key(g.values)) || null }));
  } else {
    table = buckets.map((b, i) => ({ t: b, m: timeM[i], prev: beforeM ? beforeM[i] : null }));
  }
  const sort = sortTable(table, view, total.currencies);
  // Live, with no filter: the total is every purchase of the dates (the product's figure). What no counted user made is
  // its own last row, never sorted in and never hidden, so the rows add up to the total.
  if (raw.gap?.length) table.push({ gap: true, label: GAP_ROW, values: grouped ? view.group.map((_, j) => (j ? '' : GAP_ROW)) : null, t: null, m: bundle({ byCurrency: raw.gap }), prev: raw.gapPrev?.length ? bundle({ byCurrency: raw.gapPrev }) : null });

  // The users behind a number: the same pick, with the row's cuts added and no grouping.
  const o = view.open, d = raw.drill;
  const drill = o && d ? {
    count: Number(d.count), from: o.t ? o.t[0] : from, to: o.t ? o.t[1] : to, offset: page,
    rows: d.rows.map((r) => ({ ...r, revenue: view.rev !== false && r.revenue ? F.money(r.revenue[1], r.revenue[0]) : null })), // BL LOW-1 on #30: none when not asked
  } : null;

  return {
    question: toHash(view), view, dropped, source: source.name, site, sites,
    fields: source.fields, measures: view.rev === false ? source.measures.filter((m) => m !== 'revenue' && m !== 'aov') : source.measures, revenueRead: view.rev !== false, defs: source.defs || null,
    from, to, beforeFrom, days: win.days || null, total, prev, inRange: Number(raw.inRange), buckets, series, table, sort, currencies: total.currencies,
    timeUsers: timeM.map((m) => m.users), drill, ms: raw.ms, cached, events: raw.events ?? null,
    asOf: F.asOf({ from, to, source: source.name, days: win.days, readAt: at, today: win.today }),
  };
}
