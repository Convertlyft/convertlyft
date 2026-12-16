// The sample source: the invented events, rolled up and counted on this
// machine. Like the live source (live.js) it only counts: it is handed a
// question the Answer module (answer.js) has checked against its field list,
// and returns raw counts. The buckets, lines, table and sort are made there.
import { buildData, CONVERTS, DAY, END, ERROR, EVENT_TYPES } from './data.js';
import { DIMENSIONS, MEASURES } from './defs.js';
import { createEngine } from './engine.js';
import { timeline } from './rollup.js';
import { rangeDays } from './state.js';
import { parseSteps, walk } from './funnel.js';

// The sample's events, named as the tracker names them, so a funnel reads the same on both sources.
const KEY = ['pageview', 'add_to_cart', 'checkout_start', 'purchase', 'form_submit', 'exception'];
import * as F from './format.js';

const PAGE = 50;

export function createSample() {
  const data = buildData();
  const engine = createEngine(data);
  const uid = (id) => `u_${id.toString(36)}`;
  const window = (range, last = null) => { const to = last ? Math.min(END, Date.parse(`${last}T00:00:00Z`) + DAY) : END; return { from: to - rangeDays(range) * DAY, to }; };

  /** Raw counts for a checked question: totals, groups, activity per bucket and line, and the users behind an open number. */
  async function counts(view, win, page = 0) {
    const t0 = performance.now();
    const { from, to, step, count } = win, span = to - from;
    const T = engine.table(from, to), rows = engine.select(T, view.filters);
    const Tb = view.compare ? engine.table(from - span, from) : null, rowsB = Tb && engine.select(Tb, view.filters);
    const grouped = view.group.length > 0;
    const groupsOf = (TT, rr) => (grouped ? engine.group(TT, rr, view.group).map((g) => ({ values: g.values, m: engine.measure(TT, g.rows) })) : []);

    // Activity per bucket, one line per value of the first grouping field (live counts the same way).
    let time;
    if (grouped) {
      const gs = engine.group(T, rows, [view.group[0]]), lineOf = new Int16Array(T.n).fill(-1);
      gs.forEach((g, i) => { for (const r of g.rows) lineOf[r] = i; });
      time = engine.activity(T, rows, from, step, count, lineOf, gs.length).flatMap((list, i) => list.map((m, b) => ({ b, line: gs[i].values[0], m })));
    } else {
      time = engine.activity(T, rows, from, step, count)[0].map((m, b) => ({ b, line: null, m }));
    }
    const timePrev = Tb ? engine.activity(Tb, rowsB, from - span, step, count)[0].map((m, b) => ({ b, line: null, m })) : [];

    const drill = view.open ? usersOf(T, view, page) : null;
    return {
      inRange: T.n, total: engine.measure(T, rows), prev: Tb && engine.measure(Tb, rowsB),
      groups: groupsOf(T, rows), groupsPrev: Tb ? groupsOf(Tb, rowsB) : [], time, timePrev, drill,
      ms: Math.max(1, Math.round(performance.now() - t0)), events: data.n,
    };
  }

  // The users behind an open number: the same pick, with the row's cuts added and no grouping.
  function usersOf(T, view, page) {
    const o = view.open, wantConverted = o.who === 'converted';
    // The row's cuts narrow the question's users (as on live): "Device is Mobile or Tablet", opened on Tablet, is the Tablet users.
    const inRow = new Set(engine.select(T, o.filters)), base = engine.select(T, view.filters).filter((r) => inRow.has(r));
    const list = o.t ? engine.usersIn(T, base, o.t[0], o.t[1], wantConverted) : wantConverted ? Array.from(base).filter((r) => T.orders[r]) : Array.from(base);
    list.sort((p, q) => T.last[q] - T.last[p]);
    const val = (dim, r) => T.dims[dim].labels[T.dims[dim].codes[r]];
    return {
      count: list.length,
      rows: list.slice(page, page + PAGE).map((r) => ({
        id: uid(T.id[r]), last: T.last[r], visits: T.visits[r], events: T.events[r], first_channel: val('first_channel', r),
        landing: val('first_landing', r), is_new: val('is_new', r) === 'New in this period', device: `${val('device', r)}, ${val('browser', r)}`, place: `${val('city', r)}, ${val('country', r)}`, step: val('step', r), error: T.errors[r] > 0,
        revenue: T.value[r] > 0 ? [val('currency', r), T.value[r]] : null,
      })),
    };
  }

  /** Only the users behind an open number. */
  async function drill(view, win, page = 0) { return usersOf(engine.table(win.from, win.to), view, page); }

  /** Every value of one field among the users of the question, with how many users have it, biggest first. */
  async function values(view, win, field) {
    const T = engine.table(win.from, win.to), list = engine.facets(T, engine.select(T, view.filters), [field])[field];
    return { values: list, count: list.length, ms: 1 };
  }

  /** The event names in the dates, busiest first, with how many people sent them (live reads the same way). */
  async function events(view, win) {
    const e = data.events, n = new Map();
    for (let i = 0; i < e.n; i++) if (e.ts[i] >= win.from && e.ts[i] < win.to) n.set(KEY[e.type[i]], (n.get(KEY[e.type[i]]) || 0) + 1);
    return { keys: [...n].map(([key, events]) => ({ key, events, more: false })).sort((a, b) => b.events - a.events || a.key.localeCompare(b.key)), cap: null, counted: 'sent', ms: 1 };
  }

  /** The day the sample's events begin. */
  const firstDay = async () => { let t = Infinity; for (let i = 0; i < data.events.n; i++) t = Math.min(t, data.events.ts[i]); return Number.isFinite(t) ? t : null; };

  /** A funnel over the users of the question (see funnel.js). */
  async function funnel(view, win, stepTexts) {
    const t0 = performance.now(), steps = parseSteps(stepTexts);
    const T = engine.table(win.from, win.to), rows = engine.select(T, view.filters), mine = new Uint8Array(T.n);
    for (const r of rows) mine[r] = 1;
    const e = data.events, list = [];
    for (let i = 0; i < e.n; i++) {
      if (e.ts[i] < win.from || e.ts[i] >= win.to) continue;
      const r = T.rowOf[e.user[i]];
      if (r >= 0 && mine[r]) list.push({ user: e.user[i], ts: e.ts[i], key: KEY[e.type[i]], path: data.paths[e.path[i]] });
    }
    return { users: rows.length, steps: walk(steps, list), ms: Math.round(performance.now() - t0) };
  }

  /** What one user did in the dates of the question, event by event. */
  async function story(view, win, name) {
    const id = parseInt(String(name).replace(/^u_/, ''), 36);
    if (!Number.isInteger(id) || id < 1 || id > data.users.max) return null;
    const T = engine.table(win.from, win.to), r = T.rowOf[id];
    if (r < 0) return null;
    const val = (dim) => T.dims[dim].labels[T.dims[dim].codes[r]];
    const visitVal = (dim, v) => data.visits.dims[dim].labels[data.visits.dims[dim].codes[v]];
    const order = new Map();
    const out = {
      id: uid(id),
      facts: [
        ['User ID', uid(id), true], ['First seen ever', `${F.stamp(data.users.born[id], 'UTC')} (UTC)`, true], ['Site', val('site')],
        ['First channel', val('first_channel')], ['Latest channel', val('last_channel')],
        ['First UTM source', val('first_source')], ['First UTM campaign', val('first_campaign')],
        ['First referring site', val('first_referrer')], ['First landing page', val('first_landing')],
        ['Device', `${val('device')}, ${val('browser')}, ${val('os')}`], ['Language', val('language')], ['Place', `${val('city')}, ${val('country')}`],
        ['Active days', T.days[r], true], ['Engaged time', T.engaged[r] ? F.dur(T.engaged[r]) : 'none', T.engaged[r] > 0],
        ['Orders', T.orders[r], true], ['Revenue', T.value[r] > 0 ? F.money(T.value[r], val('currency')) : 'none', T.value[r] > 0],
      ],
      events: timeline(data, id, win.from, win.to).map((ev) => {
        if (!order.has(ev.visit)) order.set(ev.visit, order.size + 1);
        return {
          ts: ev.ts, visit: order.get(ev.visit), label: `${visitVal('channel', ev.visit)} · ${visitVal('device', ev.visit)}, ${visitVal('browser', ev.visit)}`,
          type: EVENT_TYPES[ev.type], path: ev.path, tone: CONVERTS[ev.type] ? 'win' : ev.type === ERROR ? 'broken' : '',
          value: ev.value > 0 ? F.money(ev.value, val('currency')) : null,
        };
      }),
      more: false,
    };
    return { ...out, events_total: out.events.length };
  }

  return { name: 'sample', fields: DIMENSIONS.map((d) => d.key), measures: MEASURES.map((m) => m.key), defs: null, window, counts, drill, values, story, funnel, events, firstDay };
}
