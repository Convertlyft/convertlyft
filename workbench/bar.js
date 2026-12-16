// The question bar: date range, compare, time grain, groups and filters.
// Everything below it on the screen is scoped by what is set here.
import { h, icon } from './dom.js';
import { DIM, DIMENSIONS } from './defs.js';
import { MAX_DAYS, RANGES, fitGrain, isToday, move, rangeDays, rangeLabel, toHash } from './state.js';
import * as F from './format.js';
import { LIVE_NO_FILE } from './export.js';

const GRAINS = [['hour', 'Hour'], ['day', 'Day'], ['week', 'Week']];

/** Filters shown as one chip per field and operator: "Device is not Mobile or Tablet". */
function chips(filters) {
  const out = new Map();
  for (const f of filters) {
    const key = `${f.dim}:${f.op}`;
    if (!out.has(key)) out.set(key, { dim: f.dim, op: f.op, values: [] });
    out.get(key).values.push(f.value);
  }
  return [...out.values()];
}

// The live sites used last come first in the site picker.
const RECENT = 'wb-sites-recent';
const recentSites = () => { try { return JSON.parse(localStorage.getItem(RECENT)) || []; } catch { return []; } };
export function rememberSite(ws) {
  try { localStorage.setItem(RECENT, JSON.stringify([ws, ...recentSites().filter((x) => x !== ws)].slice(0, 5))); } catch { /* not kept: fine */ }
}

/** The site picker: type any part of a name ("nor") and pick it, or Enter when one site fits. */
function sitePicker(st, sites, act) {
  const recent = recentSites().map((id) => sites.find((s) => s.id === id)).filter(Boolean);
  const now = sites.find((s) => s.id === st.ws)?.name || '';
  let done = false;
  const pick = (e) => {
    const t = e.target.value.trim().toLowerCase(), fits = sites.filter((s) => s.name.toLowerCase().includes(t));
    const hit = sites.find((s) => s.name.toLowerCase() === t) || (t && fits.length === 1 ? fits[0] : null);
    if (!hit) { if (e.type === 'change') e.target.value = now; return; }
    if (done || hit.id === st.ws) return;
    done = true;
    act.site(hit.id);
  };
  return [
    h('input', {
      class: 'ctl ctl-site', type: 'text', list: 'site-list', value: now, placeholder: now || 'Choose a site…', autocomplete: 'off', spellcheck: 'false',
      'aria-label': `Site${now ? `: ${now}` : ''}. Type to find another`, dataset: { fid: 'site' },
      // Empty while in use, so the list offers every site; the name comes back when nothing was picked.
      onfocus: (e) => { e.target.value = ''; },
      onblur: (e) => { if (!done) e.target.value = now; },
      oninput: (e) => { if (!e.inputType || e.inputType === 'insertReplacementText') pick(e); }, // a pick from the list
      onchange: pick,
      onkeydown: (e) => { if (e.key === 'Escape' && e.target.value) { e.preventDefault(); e.target.value = ''; } },
    }),
    h('datalist', { id: 'site-list' }, [...recent, ...sites.filter((s) => !recent.includes(s))].map((s, i) => h('option', { value: s.name, label: i < recent.length ? 'Recent' : null }))),
  ];
}

export function renderBar({ state: st, act, model, ui }) {
  const live = st.src === 'live';
  const pristine = toHash({ ...st, open: null }) === toHash(move(st, 'reset'));
  const has = new Set(model?.fields || DIMENSIONS.map((d) => d.key));

  // Where the answer comes from. Live is offered only when this machine can reach the database.
  const source = ui.live && h('div', { class: 'seg', role: 'group', 'aria-label': 'Data source' },
    [['sample', 'Sample'], ['live', 'Live']].map(([key, label]) => h('button', { type: 'button', 'aria-pressed': st.src === key, dataset: { fid: `src:${key}` }, onclick: () => st.src !== key && act.source(key) }, label)));
  // One site picker at a time: while the answer panel asks for a site, the bar has none.
  const sites = model?.sites || ui.sites;
  const site = live && sites && !model?.needsSite && sitePicker(st, sites, act);

  // ponytail: a browser prompt for the custom length; a proper inline field if it gets used a lot.
  const pickRange = (e) => {
    let range = e.target.value;
    if (range === 'custom') {
      const n = Number(prompt(`How many whole days back, ending yesterday? (1 to ${MAX_DAYS})`, String(rangeDays(st.range))));
      if (!rangeDays(`${n}d`)) return renderBar({ state: st, act, model, ui });
      range = `${n}d`;
    }
    act.range(range);
  };
  const presets = RANGES.some(([k]) => k === st.range) ? RANGES : [...RANGES, [st.range, rangeLabel(st.range)]];
  const range = h('select', { class: 'ctl', 'aria-label': 'Date range', dataset: { fid: 'range' }, onchange: pickRange },
    presets.map(([value, label]) => h('option', { value, selected: value === st.range }, label)),
    h('option', { value: 'custom' }, 'Custom number of days…'));

  // Fixed days: the range then ends on a set day instead of yesterday. Such a link is sealed (see app.js).
  const fix = st.to
    ? h('span', { class: 'chip fixed-days' }, h('span', { class: 'chip-val' }, `Ending ${F.dateLong(Date.parse(`${st.to}T00:00:00Z`))}, fixed`),
      h('button', { class: 'chip-x', type: 'button', 'aria-label': 'Let the days roll again, ending yesterday', dataset: { fid: 'fix' }, onclick: () => act.fix(null) }, icon('x')))
    : h('button', { class: 'btn btn-quiet', type: 'button', disabled: !model?.to || model.needsSite || isToday(st.range), dataset: { fid: 'fix' }, title: 'Keep these exact days in the link, so it shows the same days later',
      onclick: () => act.fix(new Date(model.to - 1).toISOString().slice(0, 10)) }, 'Fix these days');

  const compare = h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked: st.compare, disabled: isToday(st.range), title: isToday(st.range) ? 'Today so far is not complete, so it is not compared' : null, dataset: { fid: 'compare' }, onchange: (e) => act.compare(e.target.checked) }),
    'Compare with the period before');

  const grain = h('div', { class: 'seg', role: 'group', 'aria-label': 'Time grain' },
    GRAINS.map(([key, label]) => h('button', {
      type: 'button', 'aria-pressed': st.grain === key, disabled: fitGrain(key, st.range) !== key, dataset: { fid: `grain:${key}` },
      onclick: () => act.set({ grain: key }),
    }, label)));

  const groupChips = st.group.map((key) => h('span', { class: 'chip' },
    h('span', { class: 'chip-val' }, DIM[key].label),
    h('button', { class: 'chip-x', type: 'button', 'aria-label': `Stop grouping by ${DIM[key].label}`, dataset: { fid: `ungroup:${key}` }, onclick: () => act.group(key) }, icon('x'))));

  const byGroup = new Map();
  for (const d of DIMENSIONS) if (has.has(d.key) && !st.group.includes(d.key)) (byGroup.get(d.group) || byGroup.set(d.group, []).get(d.group)).push(d);
  const addGroup = st.group.length < 2 && h('select', {
    class: 'ctl ctl-add', 'aria-label': 'Add a group', dataset: { fid: 'add-group' },
    onchange: (e) => e.target.value && act.group(e.target.value),
  },
    h('option', { value: '' }, st.group.length ? 'Then by…' : 'Choose a field…'),
    [...byGroup].map(([name, dims]) => h('optgroup', { label: name }, dims.map((d) => h('option', { value: d.key }, d.label)))));

  const filterChips = chips(st.filters).map((c) => h('span', { class: 'chip' },
    h('span', { class: 'chip-dim' }, DIM[c.dim].label),
    h('button', {
      class: 'chip-op', type: 'button', dataset: { fid: `chip:${c.dim}:${c.op}` },
      'aria-label': `${DIM[c.dim].label} ${c.op === 'is' ? 'is' : 'is not'} ${c.values.map((v) => F.valueLabel(v, c.dim)).join(' or ')}. Switch to ${c.op === 'is' ? 'is not' : 'is'}.`,
      onclick: () => act.flip(c.dim, c.op),
    }, c.op === 'is' ? 'is' : 'is not'),
    h('span', { class: 'chip-val' }, c.values.map((v) => F.valueLabel(v, c.dim)).join(' or ')),
    h('button', { class: 'chip-x', type: 'button', 'aria-label': `Remove the filter on ${DIM[c.dim].label}`, onclick: () => act.drop(c.dim, c.op) }, icon('x'))));

  document.getElementById('qbar').replaceChildren(
    h('div', { class: 'qrow' },
      source, site, range, fix, compare, grain,
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn fields-btn', type: 'button', 'aria-expanded': document.getElementById('main').classList.contains('show-fields'), dataset: { fid: 'fields-btn' }, onclick: act.toggleFields }, icon('open'), 'Fields'),
      h('button', { class: 'btn', type: 'button', disabled: ui.loading, title: ui.loading ? 'Waiting for the answer…' : null, dataset: { fid: 'copy' }, onclick: act.copyLink }, icon('link'), 'Copy link'),
      st.src === 'live' || model?.source === 'live'
        ? h('button', { class: 'btn', type: 'button', dataset: { fid: 'export' }, title: LIVE_NO_FILE, onclick: act.copyTable }, icon('down'), 'Copy table')
        : h('button', { class: 'btn', type: 'button', dataset: { fid: 'export' }, title: 'Download the table as a CSV file, headed by its question and days', onclick: act.exportCsv }, icon('down'), 'Export CSV'),
      h('button', { class: 'btn btn-quiet', type: 'button', disabled: pristine, dataset: { fid: 'reset' }, onclick: act.reset }, 'Reset')),
    h('div', { class: 'qrow qrow-cuts' },
      h('div', { class: 'qset' }, h('span', { class: 'qlabel' }, 'Group by'), groupChips, addGroup),
      h('div', { class: 'qset' }, h('span', { class: 'qlabel' }, 'Filters'),
        filterChips.length ? filterChips : h('span', { class: 'qhint' }, 'None yet. Click any value to keep it or leave it out.'))),
  );
}
