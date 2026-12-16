// The one query function. It rolls the events up to users for the dates asked
// (rollup.js), then answers every cut from those user rows: pick the users,
// count them whole, by group, or by time. The users behind any number are the
// same pick, not grouped. No DOM here, so the checks run it under Node.
import { CONVERTS } from './data.js';
import { rollUp } from './rollup.js';

export function createEngine(data) {
  const { events: e, users: u } = data;
  const cache = new Map();

  /** The user table for a date range. Rolled up once, then reused for every cut on it. */
  function table(from, to) {
    const key = `${from}:${to}`;
    if (!cache.has(key)) {
      if (cache.size >= 8) cache.clear();
      cache.set(key, rollUp(data, from, to));
    }
    return cache.get(key);
  }

  // Filters on one field merge: "is" values widen (A or B), "is not" values remove.
  function lookups(T, filters) {
    const by = new Map();
    for (const f of filters) {
      const col = T.dims[f.dim];
      if (!col) continue;
      let x = by.get(f.dim);
      if (!x) by.set(f.dim, (x = { col, is: [], not: [] }));
      x[f.op === 'not' ? 'not' : 'is'].push(col.labels.indexOf(f.value));
    }
    return [...by.values()].map(({ col, is, not }) => {
      const t = new Uint8Array(col.labels.length).fill(is.length ? 0 : 1);
      for (const c of is) if (c >= 0) t[c] = 1;
      for (const c of not) if (c >= 0) t[c] = 0;
      return { codes: col.codes, t };
    });
  }

  /** Row numbers of every user in the table who passes the filters. */
  function select(T, filters = []) {
    const tb = lookups(T, filters);
    const out = new Int32Array(T.n);
    let k = 0;
    outer: for (let r = 0; r < T.n; r++) {
      for (let j = 0; j < tb.length; j++) if (!tb[j].t[tb[j].codes[r]]) continue outer;
      out[k++] = r;
    }
    return out.subarray(0, k);
  }

  // Revenue is kept per currency and never added across currencies.
  function bundle(users, visits, events, converted, rev) {
    // rev: currency -> [amount, orders]; byCurrency holds [currency, amount, orders], as answer.js bundle() does.
    const byCurrency = [...rev].map(([c, [v, n]]) => [c, v, n]).sort((a, b) => (a[0] === 'USD' ? -1 : b[0] === 'USD' ? 1 : a[0].localeCompare(b[0])));
    const one = byCurrency.length === 1 ? byCurrency[0] : null;
    return {
      users, visits, events, converted, rate: users ? converted / users : null,
      revenue: one ? one[1] : byCurrency.length ? null : 0,
      currency: one ? one[0] : byCurrency.length ? 'mixed' : null,
      aov: one && one[2] ? one[1] / one[2] : null,
      currencies: byCurrency.map((c) => c[0]), byCurrency,
    };
  }

  /** Every measure for one set of users. */
  function measure(T, rows) {
    const cur = T.dims.currency, rev = new Map();
    let visits = 0, events = 0, converted = 0;
    for (let k = 0; k < rows.length; k++) {
      const r = rows[k];
      visits += T.visits[r];
      events += T.events[r];
      if (T.orders[r]) converted++;
      if (T.value[r] > 0) { const c = cur.labels[cur.codes[r]], x = rev.get(c) || [0, 0]; rev.set(c, [x[0] + T.value[r], x[1] + T.orders[r]]); }
    }
    return bundle(rows.length, visits, events, converted, rev);
  }

  /** Split users by one or two fields. Each user lands in exactly one group. */
  function group(T, rows, keys) {
    const cols = keys.map((k) => T.dims[k]);
    const map = new Map();
    for (let k = 0; k < rows.length; k++) {
      const r = rows[k];
      let key = 0;
      for (let j = 0; j < cols.length; j++) key = key * 4096 + cols[j].codes[r];
      const b = map.get(key);
      if (b) b.push(r);
      else map.set(key, [r]);
    }
    return [...map.values()].map((list) => ({ values: cols.map((c) => c.labels[c.codes[list[0]]]), rows: list }));
  }

  /** For each field: every value present among these users with its count, biggest first. */
  function facets(T, rows, keys) {
    const out = {};
    for (const key of keys) {
      const col = T.dims[key];
      const counts = new Uint32Array(col.labels.length);
      for (let k = 0; k < rows.length; k++) counts[col.codes[rows[k]]]++;
      const list = [];
      for (let c = 0; c < counts.length; c++) if (counts[c]) list.push({ value: col.labels[c], n: counts[c] });
      out[key] = list.sort((a, b) => b.n - a.n);
    }
    return out;
  }

  /**
   * What these users did over time, in `count` buckets of `step` milliseconds.
   * A user active in three buckets is counted in each of the three.
   * `seriesOf` (row -> line number) splits the answer into `lines` lines.
   */
  function activity(T, rows, from, step, count, seriesOf = null, lines = 1) {
    const line = new Int16Array(u.max + 1).fill(-1);
    for (let k = 0; k < rows.length; k++) line[T.id[rows[k]]] = seriesOf ? seriesOf[rows[k]] : 0;
    const cells = lines * count, cur = T.dims.currency;
    const active = Array.from({ length: cells }, () => new Set()), bought = Array.from({ length: cells }, () => new Set());
    const rev = Array.from({ length: cells }, () => new Map());
    const visits = new Uint32Array(cells), events = new Uint32Array(cells);
    let prevVisit = -1;
    for (let i = 0; i < e.n; i++) {
      const t = e.ts[i];
      if (t < T.from || t >= T.to) continue;
      const starts = e.visit[i] !== prevVisit; // the first event of a visit inside the dates
      prevVisit = e.visit[i];
      const s = line[e.user[i]];
      if (s < 0) continue;
      const b = Math.floor((t - from) / step);
      if (b < 0 || b >= count) continue;
      const c = s * count + b;
      events[c]++;
      if (starts) visits[c]++;
      active[c].add(e.user[i]);
      if (CONVERTS[e.type[i]]) {
        bought[c].add(e.user[i]);
        if (e.value[i] > 0) { const name = cur.labels[cur.codes[T.rowOf[e.user[i]]]], x = rev[c].get(name) || [0, 0]; rev[c].set(name, [x[0] + e.value[i], x[1] + 1]); }
      }
    }
    return Array.from({ length: lines }, (_, s) => Array.from({ length: count }, (_x, b) => {
      const c = s * count + b;
      return bundle(active[c].size, visits[c], events[c], bought[c].size, rev[c]);
    }));
  }

  /** Of these users, the ones with an event (or a conversion) between a and b. */
  function usersIn(T, rows, a, b, convertedOnly = false) {
    const wanted = new Uint8Array(u.max + 1);
    for (let k = 0; k < rows.length; k++) wanted[T.id[rows[k]]] = 1;
    const out = [];
    for (let i = 0; i < e.n; i++) {
      if (wanted[e.user[i]] !== 1 || e.ts[i] < a || e.ts[i] >= b) continue;
      if (convertedOnly && !CONVERTS[e.type[i]]) continue;
      wanted[e.user[i]] = 2; // taken once
      out.push(T.rowOf[e.user[i]]);
    }
    return out;
  }

  return { table, select, measure, group, facets, activity, usersIn };
}
