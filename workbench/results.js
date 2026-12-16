// The answer: measure tabs with totals, the chart over time, and the table.
// Every user count in the table is a button that opens the users behind it.
// Everything here is drawn from the answer's own question (model.view), not the
// address: if a source could not make a cut, the rows are indexed by what it did.
import { draftFlag, fitTables, h, icon, num } from './dom.js';
import { DIM, DIMENSIONS, MEASURE, MEASURES, NO_CURRENCY } from './defs.js';
import { rangeText } from './state.js';
import { mountChart } from './chart.js';
import * as F from './format.js';
import { firstRows } from './export.js';

const CAP = 25;
// Four lines and "Other". None is green, amber or red: in this product those
// three colours only ever mean passed, warning and broken.
const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
const slots = new Map(); // a value keeps its colour while the question changes around it
const hidden = new Set(); // lines taken off the chart from the legend, by field and name, kept while the question changes

function colours(dim, names) {
  const used = new Set(), out = [];
  names.forEach((name, i) => {
    const slot = slots.get(`${dim}\u0001${name}`);
    if (slot != null && !used.has(slot)) { out[i] = slot; used.add(slot); }
  });
  names.forEach((name, i) => {
    if (out[i] != null) return;
    let slot = 0;
    while (used.has(slot)) slot++;
    out[i] = slot;
    used.add(slot);
    slots.set(`${dim}\u0001${name}`, slot);
  });
  return out.map((slot) => SERIES[slot]);
}

/** The measures the current source can answer. Live data has no revenue until the events are read. */
const shown = (model) => MEASURES.filter((m) => model.measures.includes(m.key));

/** An earlier period with nobody in it, explained: the data starts later, so there is nothing to compare with. */
const emptyBefore = (model) => (model.prev && !model.prev.users && model.firstDay ? `no data before ${F.dateLong(model.firstDay, model.days?.zone)}` : null);

/** The dates of the period before, which the Change figures are set against. */
function beforeText(model) {
  const a = model.beforeFrom, b = model.from - 1, z = model.days?.zone;
  return F.dateLong(a, z) === F.dateLong(b, z) ? F.dateLong(a, z) : `${F.dateLong(a, z)} to ${F.dateLong(b, z)}`;
}

/** A change and the earlier value it is set against, from two bundles. Null when there is no earlier value to compare. */
function changeOf(key, now, before) {
  if (!before) return null;
  const d = F.change(key, F.num(key, now), F.num(key, before));
  return d == null ? null : { text: F.showChange(key, d), was: F.show(key, before) };
}

function tabs({ model, act }) {
  const st = model.view, list = shown(model);
  // The clicked tab is marked at once; the chart follows when the answer lands.
  const pick = (key) => {
    for (const tab of document.querySelectorAll('#results .tab')) {
      const on = tab.id === `tab-${key}`;
      tab.setAttribute('aria-selected', on);
      tab.tabIndex = on ? 0 : -1;
    }
    act.measure(key);
  };
  return h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Measure to chart', style: `--tabs:${list.length}` }, list.map((m, i) => {
    const d = changeOf(m.key, model.total, model.prev);
    // Revenue shows each currency on its own line. The amounts are never added together.
    const money = m.key === 'revenue' ? F.revenueParts(model.total) : m.key === 'aov' ? F.aovParts(model.total) : null;
    const split = money && money.length > 1;
    return h('button', {
      class: 'tab', type: 'button', role: 'tab', id: `tab-${m.key}`, 'aria-selected': st.measure === m.key, 'aria-controls': 'chart-panel',
      tabindex: st.measure === m.key ? 0 : -1, dataset: { fid: `tab:${m.key}` },
      onclick: () => pick(m.key),
      onkeydown: (e) => {
        const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : -1;
        if (to >= 0 && to < list.length) { e.preventDefault(); pick(list[to].key); }
      },
    },
      h('span', { class: 'tab-label' }, m.label),
      h('span', { class: 'tab-value num' }, money ? money[0] || '–' : F.show(m.key, model.total)),
      h('span', { class: 'tab-delta', title: d && !split ? `The period before, ${beforeText(model)}: ${d.was}` : null },
        split ? num(money.slice(1).join(' · ')) : d == null ? (model.prev ? emptyBefore(model) || 'no earlier value' : '') : [num(d.text), ' vs ', num(d.was)]));
  }));
}

function chart(ctx) {
  const { model, act } = ctx, st = model.view;
  const m = MEASURE[st.measure], split = st.group[0];
  const title = `${m.label} by ${st.grain}${split ? `, split by ${DIM[split].label.toLowerCase()}` : ''}`;
  const flag = model.series.find((se) => se.other)?.flag;
  const head = h('div', { class: 'chart-head' }, h('h2', {}, title), h('p', {}, draftFlag(), m.def),
    split && model.prev && h('p', {}, 'The period before is compared in the table’s Change column, not on the chart.'),
    flag && h('p', { class: 'flag-other', role: 'note' }, h('strong', {}, 'Check “Other”. '),
      `It folds ${F.int(flag.groups)} smaller groups with ${F.int(flag.users)} users, more than ${flag.beats} of the ${model.series.length - 1} groups drawn as their own lines, so it can read like a real group. The table below lists every group: filter some out, or group by a narrower field.`));

  if ((st.measure === 'revenue' || st.measure === 'aov') && model.total.currency === 'mixed') {
    const pickable = model.fields.includes('currency'); // live data has no currency field: the table shows each currency instead
    return [head, h('div', { class: 'empty' },
      h('h3', {}, 'Revenue is never added across currencies'),
      h('p', {}, pickable ? 'These users have orders in more than one currency. Pick one and the chart follows.' : model.total.currencies.includes(NO_CURRENCY) ? 'These users have orders in more than one currency, or orders whose currency could not be read. The table below shows each in its own column.' : 'These users have orders in more than one currency. The table below shows each currency in its own column.'),
      pickable && h('div', { class: 'actions' }, model.total.currencies.map((c) => h('button', { class: 'btn', type: 'button', onclick: () => act.only('currency', c) }, `Only ${c}`))))];
  }

  const cur = model.total.currency;
  const tones = split ? colours(split, model.series.filter((se) => !se.other).map((se) => se.name)) : [];
  // "Other" is grey and dashed, so it never reads as one more group. The period before is the
  // same blue as this period, thin and dashed: grey means only "Other".
  const series = model.series.map((se, i) => ({
    name: se.other || se.prev || !split ? se.name : F.valueLabel(se.name, split),
    id: `${split || 'compare'}\u0001${se.other ? 'Other' : se.name}`,
    color: se.other ? 'var(--s-other)' : split ? tones[i] : 'var(--s1)',
    thin: se.prev, dash: se.other || se.prev,
    names: se.prev ? model.buckets.map((b) => `${b.was} (period before)`) : null,
    values: se.values,
  }));
  for (const se of series) se.off = hidden.has(se.id);
  // A sum across lines is still a count of users (each user is in one group), but a sum of rates is not.
  const sums = split && st.measure !== 'rate';
  // The legend has its own row, kept even when empty, so the plot never jumps between measures.
  // Each name is a switch: take a big line off and the axis rescales to the lines left.
  const legend = h('div', { class: 'legend-row' }, series.length > 1 && h('ul', { class: 'legend', 'aria-label': 'Lines on the chart' }, series.map((se) => h('li', {},
    h('button', { class: 'legend-btn', type: 'button', 'aria-pressed': !se.off, dataset: { fid: `line:${se.id}` }, title: se.off ? 'Show this line' : 'Hide this line',
      onclick: (e) => {
        se.off = !se.off;
        if (se.off) hidden.add(se.id); else hidden.delete(se.id);
        e.currentTarget.setAttribute('aria-pressed', !se.off);
        e.currentTarget.title = se.off ? 'Show this line' : 'Hide this line';
        mountChart(host, chartModel, on);
      } },
    h('span', { class: `key${se.dash ? ' dash' : ''}`, style: `--c:${se.color}` }), se.name)))));
  const host = h('div', {
    class: 'chart', tabindex: 0, role: 'group', dataset: { fid: 'chart' },
    'aria-label': `${title}, ${rangeText(st).toLowerCase()}. Use the left and right arrow keys to read each ${st.grain}, and Enter to open the users active in it. The table below holds the same numbers.`,
  });
  const chartModel = {
    buckets: model.buckets, series,
    whole: st.measure !== 'rate' && st.measure !== 'revenue',
    area: !split,
    tick: (v, top, step) => F.tick(st.measure, v, top, cur, step),
    text: (v) => F.plotted(st.measure, v, cur),
    total: sums ? 'All groups' : null,
    // Labels step in counts a reader keeps: every day, 2 days or a week, counted back from the newest day.
    steps: st.grain === 'hour' ? (model.buckets.length <= 24 ? [1, 2, 3, 6, 12] : [24, 48, 168]) : st.grain === 'week' ? [1, 2, 4, 13, 26, 52] : [1, 2, 7, 14, 28],
    fromEnd: st.grain !== 'hour',
    hint: `Click to open the users active in this ${st.grain}`,
  };
  const on = { open: (i) => act.open([], [model.buckets[i].from, model.buckets[i].to], model.timeUsers[i], 'chart') };
  queueMicrotask(() => mountChart(host, chartModel, on));
  return [head, legend, host];
}

// One revenue column per currency in the answer, so a column sorts on one currency and never across; then, where the
// source has it, one average-order column per currency.
const revenueCols = (model) => (!model.measures.includes('revenue') ? [] : model.currencies.length ? model.currencies.map((c) => ({ key: `rev:${c}`, label: `Revenue ${c}`, c, aov: false })) : [{ key: 'revenue', label: 'Revenue', c: null, aov: false }])
  .concat(!model.measures.includes('aov') ? [] : model.currencies.map((c) => ({ key: `aov:${c}`, label: `Average order ${c}`, c, aov: true })));

function table({ model, act }) {
  const st = model.view, grouped = st.group.length > 0, money = revenueCols(model);
  const sort = model.sort, count = model.table.length;
  // A table by day shows every day, so the newest are never hidden. Long tables start short.
  const long = (grouped || count > 31) && count > CAP;
  const rows = long && !st.all ? firstRows(model.table, CAP) : model.table;
  const maxUsers = Math.max(1, ...model.table.map((r) => r.m.users));

  const th = (key, label, right) => h('th', { scope: 'col', class: `${right ? 'r' : ''}${key === st.measure || (st.measure === 'revenue' && key.startsWith('rev:')) || (st.measure === 'aov' && key.startsWith('aov:')) ? ' is-sel' : ''}`, 'aria-sort': sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : null },
    h('button', { class: 'sort', type: 'button', dataset: { fid: `sort:${key}` }, onclick: () => act.sort(key) }, label, icon('sort')));

  // A door remembers where it is, so closing the users puts the keyboard back on it.
  const door = (n, filters, t, label, fid, who) => (n > 0
    ? h('button', { class: 'door num', type: 'button', dataset: { fid }, 'aria-label': `${F.int(n)} ${label}. Open them.`, onclick: () => act.open(filters, t, n, fid, who) }, F.int(n))
    : h('span', { class: 'num faint' }, '0'));

  const cells = (r, filters, t, key) => [
    h('td', { class: 'r' }, door(r.m.users, filters, t, 'users', `door:${key}:users`, null)),
    h('td', { class: 'r num' }, F.show('visits', r.m)),
    h('td', { class: 'r num' }, F.show('events', r.m)),
    h('td', { class: 'r' }, door(r.m.converted, filters, t, 'converted users', `door:${key}:converted`, 'converted')),
    h('td', { class: 'r num', title: F.fewConversions(r.m) ? `Rests on ${F.int(r.m.converted)} conversions: fewer than ${F.FEW}, a hint, not a finding.` : null },
      F.show('rate', r.m), F.fewConversions(r.m) ? h('span', { class: 'few' }, '*') : null),
    money.map(({ c, aov }) => {
      const v = c && r.m.byCurrency.find(([x]) => x === c);
      if (aov) return h('td', { class: 'r num' }, v && v[2] ? F.money(v[1] / v[2], c) : h('span', { class: 'faint' }, '–'));
      return h('td', { class: 'r num' }, v ? F.money(v[1], c) : c ? h('span', { class: 'faint' }, '–') : F.show('revenue', r.m));
    }),
    model.prev && (() => {
      const d = changeOf(st.measure, r.m, r.prev);
      const when = r.t ? r.t.was : beforeText(model);
      return h('td', { class: 'r num', title: d ? `${when}: ${d.was}` : null }, d == null ? h('span', { class: 'faint' }, '–') : d.text);
    })(),
  ];

  const body = rows.map((r) => {
    // The purchases no counted user made: a plain label, no menu and no users to open.
    if (r.gap) return h('tr', { class: 'gap-row' }, h('th', { scope: 'row', colspan: grouped ? st.group.length : 1 }, r.label), cells(r, [], null, 'gap'));
    if (!grouped) return h('tr', {}, h('th', { scope: 'row', class: 'when' }, r.t.full), cells(r, [], [r.t.from, r.t.to], r.t.from));
    const filters = r.values.map((value, j) => ({ dim: st.group[j], op: 'is', value }));
    const key = r.values.join('|');
    return h('tr', {},
      r.values.map((value, j) => h('td', { class: j === 0 ? 'lead' : '' },
        j === 0 && h('span', { class: 'lead-bar', style: `width:${(r.m.users / maxUsers) * 100}%` }),
        h('button', { class: 'cellv', type: 'button', 'aria-haspopup': 'menu', dataset: { fid: `cell:${key}:${j}` }, onclick: (e) => act.menu(e.currentTarget, { dim: st.group[j], value, n: r.m.users, filters }) }, F.valueLabel(value, st.group[j])))),
      cells(r, filters, null, key));
  });

  const names = grouped ? st.group.map((k) => DIM[k].label) : [st.grain === 'hour' ? 'Hour' : st.grain === 'week' ? 'Week' : 'Day'];
  return [
    h('div', { class: 'table-head' },
      h('h2', {}, grouped ? `Users by ${names.join(' and ').toLowerCase()}` : `Users by ${st.grain}`),
      h('p', {}, num(F.int(count)), count === 1 ? ' row' : ' rows', model.prev ? `. Change compares ${MEASURE[st.measure].label.toLowerCase()} with the period before, ${beforeText(model)}${st.measure === 'rate' ? ', in percentage points' : ''}.` : '',
        emptyBefore(model) ? ` It has no users: this site has ${emptyBefore(model)}.` : '',
        [model.total, ...model.table.map((r) => r.m)].some(F.fewConversions) ? ` ${F.FEW_NOTE}` : '')),
    h('div', { class: 'tscroll' }, h('table', {},
      h('thead', {}, h('tr', {},
        grouped ? st.group.map((k, j) => th(`g${j}`, DIM[k].label)) : th('_t', names[0]),
        shown(model).filter((m) => m.key !== 'revenue' && m.key !== 'aov').map((m) => th(m.key, m.label, true)),
        money.map((x) => th(x.key, x.label, true)),
        model.prev && th('delta', 'Change', true))),
      h('tbody', {}, body),
      h('tfoot', {}, h('tr', {}, h('th', { scope: 'row', colspan: grouped ? st.group.length : 1 }, 'All users in this question'), cells({ m: model.total, prev: model.prev }, [], null, 'total'))))),
    h('div', { class: 'table-foot' },
      long && h('button', { class: 'linkbtn', type: 'button', dataset: { fid: 'all' }, onclick: () => act.set({ all: !st.all }, { focus: 'all' }) },
        st.all ? ['Show the first ', num(CAP), ' rows'] : ['Show all ', num(F.int(count)), ' rows']),
      long && !st.all && h('span', {}, 'Showing ', num(CAP), ' of ', num(F.int(count)), '.'),
      !grouped && h('span', {}, `A user active in several ${st.grain}s is counted in each one and once in the total, so Users and Converted users do not add up down the column.`)),
  ];
}

export function renderResults(ctx) {
  const { model, act, ui } = ctx, st = model?.view || ctx.state;
  const el = document.getElementById('results');
  // A failed read keeps the last answer on screen, faded and out of reach, under one line that says so.
  // The field list fades with it, so nothing on screen looks current.
  const stale = !!ui.problem && !!model && !model.needsSite && model.total.users > 0;
  document.getElementById('main')?.classList.toggle('is-stale', stale);
  if (stale) {
    const other = model.source !== ctx.state.src ? ` (${model.source} data)` : '';
    el.replaceChildren(
      h('div', { class: 'stale-note', role: 'alert' },
        h('p', {}, h('strong', {}, 'This did not load: '), ui.problem, ` The numbers below are for the previous question${other}.`),
        h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: act.reload }, 'Try again'), ctx.state.src === 'live' && h('button', { class: 'btn', type: 'button', onclick: () => act.source('sample') }, 'Back to sample data'))),
      h('div', { class: 'stale', inert: true }, results(ctx)),
    );
    fitTables();
    return;
  }
  if (ui.problem) {
    el.replaceChildren(h('section', { class: 'panel empty' },
      h('h2', {}, 'The answer did not load'),
      h('p', {}, ui.problem),
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: act.reload }, 'Try again'), ctx.state.src === 'live' && h('button', { class: 'btn', type: 'button', onclick: () => act.source('sample') }, 'Back to sample data'))));
    return;
  }
  if (model.needsSite) {
    el.replaceChildren(h('section', { class: 'panel empty' },
      h('h2', {}, 'Choose a site'),
      h('p', {}, 'Live data is read one site at a time, straight from your database. Nothing is stored on this computer.'),
      h('div', { class: 'actions' }, h('select', { class: 'ctl', 'aria-label': 'Site', onchange: (e) => e.target.value && act.site(e.target.value) },
        h('option', { value: '' }, `Choose from ${model.sites.length} sites…`), model.sites.map((s) => h('option', { value: s.id }, s.name))))));
    return;
  }
  if (model.total.users === 0) {
    el.replaceChildren(h('section', { class: 'panel empty' },
      h('h2', {}, 'No users match this question'),
      h('p', {}, `Nobody ${st.range === '1d' && !st.to ? 'yesterday' : `in the ${rangeText(st).toLowerCase()}`} fits ${st.filters.length === 1 ? 'that filter' : `all ${st.filters.length} filters`}. Remove one to widen the question.`),
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => act.drop() }, 'Clear the filters'))));
    return;
  }
  el.replaceChildren(...results(ctx));
  fitTables();
}

const results = (ctx) => [
  h('section', { class: 'panel' }, tabs(ctx), h('div', { id: 'chart-panel', role: 'tabpanel', 'aria-labelledby': `tab-${ctx.model.view.measure}` }, chart(ctx))),
  h('section', { class: 'panel' }, table(ctx)),
];

/** What live data cannot answer yet, named once in the status line rather than left to be discovered. Site is not a gap: live reads one site at a time. */
function notOnLive(model) {
  const missing = [...MEASURES.filter((m) => !model.measures.includes(m.key)), ...DIMENSIONS.filter((d) => d.key !== 'site' && !model.fields.includes(d.key))];
  return missing.length ? `Not on live data yet: ${missing.map((x) => x.label.toLowerCase()).join(', ')}` : null;
}

export function renderStatus({ state: st, model, ui }) {
  const el = document.getElementById('status');
  if (ui.loading) {
    const from = ui.from ? `From the terminal: ${ui.from} · ` : '';
    const name = (model?.sites || ui.sites || []).find((x) => x.id === st.ws)?.name;
    const took = model?.source === 'live' && model.ms ? [' The last read took ', num((model.ms / 1000).toFixed(1)), ' s.'] : '';
    return el.replaceChildren(h('span', { class: 'status-lead' }, h('span', { class: 'status-dot is-busy' }),
      h('span', {}, from, st.src === 'live' ? `Reading live data${name ? ` for ${name}` : ''}, ${rangeText(st).toLowerCase()}…` : 'Working out the answer…', took)));
  }
  if (ui.problem && model && !model.needsSite && model.total.users > 0) return el.replaceChildren(h('span', { class: 'status-lead' }, h('span', { class: 'status-dot is-off' }), h('span', {}, 'The last question did not load. The faded numbers are for the one before.')));
  if (!model || model.needsSite || ui.problem) return el.replaceChildren(h('span', {}, ui.problem ? 'No answer on screen.' : 'Waiting for a site.'));
  const live = model.source === 'live', gaps = live && notOnLive(model);
  // A site that counts its own days (days.js) says so, with its zone, and why when the answer came the slower way.
  const zone = model.days?.zone, why = model.days?.why;
  el.replaceChildren(
    h('span', { class: 'status-lead' }, h('span', { class: 'status-dot' }), h('span', {}, live ? `Live from the database, ${model.site.name}, through ` : 'Complete through ', num(model.asOf.partial ? `${F.dateLong(Date.parse(model.asOf.complete_through), zone)}, ${F.hourShort(Date.parse(model.asOf.complete_through), zone)} ${zone || 'UTC'} (today so far)` : `${F.dateLong(model.to - 1, zone)}, 23:59 ${zone || 'UTC'}`))),
    // CVL-994 A5: when it was read, and the whole stamp on hover.
    h('span', { title: F.asOfLine(model.asOf) }, live ? `${model.asOf.partial ? 'Today so far: NOT complete, still filling' : 'Whole days only: today is still filling'}. Read at ${F.hourShort(Date.parse(model.asOf.read_at))} UTC` : ['Copied ', num(`${F.dayShort(F.SAMPLE_COPIED)}, ${F.hourShort(F.SAMPLE_COPIED)} UTC`)]),
    h('span', {}, zone ? `Days are the site's, ${zone}` : 'Days are UTC'),
    why ? h('span', {}, `${why[0].toUpperCase()}${why.slice(1)}`) : '',
    h('span', {}, live ? 'Exact counts, no sampling, nothing stored here' : 'Exact counts, no sampling'),
    gaps ? h('span', { class: 'internal' }, gaps) : '',
    h('span', { class: 'status-right' }, num(F.int(model.total.users)), ' of ', num(F.int(model.inRange)), ' users match · ',
      live ? [`read from the ${model.days?.source === 'day tables' ? 'day tables' : 'visit table'} in `, num((model.ms / 1000).toFixed(1)), ' s', model.cached ? ' (kept from a moment ago)' : ''] : ['rolled up from ', num(F.int(model.events)), ' sample events in ', num(model.ms), ' ms']),
  );
}
