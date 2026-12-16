// The field list: every field the current source can answer, with its values
// and how many users have each among the users of the question, counted without
// that field's own filter (so the values kept and left out stay in view). It is drawn from
// defs.js, so adding a field there adds it here. Only opened lists are counted:
// each one is its own read (/api/values), kept by the local program for a minute,
// so the answer on screen never waits for the field list.
import { draftFlag, h, icon, num } from './dom.js';
import { DIMENSIONS, WHERE } from './defs.js';
import { int, valueLabel } from './format.js';
import { DEFAULTS, toHash } from './state.js';

// The fields showing their values. Which lists are open is this viewer's layout, not part of the
// question, so it is kept in this browser (it survives a reload) and never in the link or the history.
const OPEN_KEY = 'wb-open-fields';
const open = new Set((() => { try { return JSON.parse(localStorage.getItem(OPEN_KEY)); } catch { return null; } })() || ['site', 'first_channel', 'step', 'device']);
const keepOpen = () => { try { localStorage.setItem(OPEN_KEY, JSON.stringify([...open])); } catch { /* not kept: fine */ } };
const more = new Set(); // fields showing the long list
const SHORT = 6, LONG = 40;
let redraw = () => {};
// The values of each opened field, for one question: an answer, 'loading', or { error }.
const lists = new Map();
let listsFor = '';

// A field's values change only with the source, the site, the dates and the filters.
const valuesQuestion = (v) => toHash({ ...structuredClone(DEFAULTS), src: v.src, ws: v.ws, range: v.range, filters: v.filters });

function want(question, key) {
  if (question !== listsFor) { lists.clear(); listsFor = question; }
  if (lists.has(key)) return lists.get(key);
  lists.set(key, 'loading');
  fetch(`/api/values?question=${encodeURIComponent(question)}&field=${key}`)
    .then(async (r) => { const b = await r.json().catch(() => ({})); return r.ok && b.values ? b : { error: b.error || `The values did not load (the workbench program answered ${r.status}).` }; })
    .catch(() => ({ error: 'The values did not load. Is the workbench program still running?' }))
    .then((got) => { if (listsFor === question) { lists.set(key, got); redraw(); } });
  return 'loading';
}

export function initFields() {
  document.getElementById('field-search').addEventListener('input', () => redraw());
}

export function renderFields(ctx) {
  const { model, act } = ctx;
  if (!model) return;
  const list = document.getElementById('field-list');
  // Live without a site has no fields to show yet: never the last source's values beside the site picker.
  if (model.needsSite) {
    redraw = () => {};
    document.getElementById('field-count').replaceChildren();
    document.getElementById('field-none').hidden = true;
    return list.replaceChildren(h('p', { class: 'field-none' }, 'Pick a site first.'));
  }
  redraw = () => renderFields(ctx);
  const view = model.view, question = valuesQuestion(view);
  const has = new Set(model.fields), live = model.source === 'live';
  // The search finds fields by name and values by name. On sample every list is read for it (local and quick);
  // on live only the lists already read are searched, since each one is a database read.
  const q = document.getElementById('field-search').value.trim().toLowerCase();
  let shown = 0;
  const groups = new Map();
  for (const d of DIMENSIONS) if (has.has(d.key)) (groups.get(d.group) || groups.set(d.group, []).get(d.group)).push(d);
  document.getElementById('field-count').replaceChildren(num(has.size), ' fields');

  const field = (d) => {
    const named = !q || `${d.label} ${d.group} ${d.source}`.toLowerCase().includes(q);
    const isOpen = open.has(d.key) || (!named && q.length > 1 && !live), grouped = view.group.includes(d.key);
    // A list is counted without its own field's filter: the values kept and left out are marked, and only
    // the values inside the question open their users.
    const mine = view.filters.filter((f) => f.dim === d.key), kept = mine.filter((f) => f.op === 'is').map((f) => f.value), out = mine.filter((f) => f.op === 'not').map((f) => f.value);
    const inside = (v) => (kept.length ? kept.includes(v) : !out.includes(v));
    const mark = (v) => (kept.includes(v) ? 'kept' : out.includes(v) ? 'left out' : '');
    const got = isOpen ? want(question, d.key) : listsFor === question ? lists.get(d.key) : undefined;
    // undefined while the list is being read, or when it is closed. Found by a value: only the values that match.
    const values = named ? got?.values : got?.values?.filter((v) => String(v.value).toLowerCase().includes(q));
    if (!named && !values?.length) return null;
    shown++;
    const showing = open.has(d.key) || !named;
    const limit = more.has(d.key) ? LONG : SHORT;
    const max = values?.length ? values[0].n : 1;
    const total = got?.count;

    const body = showing && h('div', { class: 'field-body', id: `fb-${d.key}` },
      named && h('p', { class: 'field-def' }, draftFlag(), model.defs?.[d.key] || d.def, ' ', h('span', { class: 'field-where internal' }, live ? (model.days?.source === 'day tables' ? 'Read live from the site\'s day tables.' : 'Read live from the visit table.') : WHERE[d.where])),
      named && h('p', { class: 'field-src num internal' }, d.source),
      got === 'loading' && h('p', { class: 'field-def' }, 'Reading the values…'),
      got?.error && h('p', { class: 'field-def' }, got.error),
      values?.length === 0 && h('p', { class: 'field-def' }, 'No users in this question.'),
      (values || []).filter((v, i) => i < (named ? limit : LONG) || mark(v.value)).map((v) => h('button', {
        class: `val${mark(v.value) ? ` is-${mark(v.value) === 'kept' ? 'kept' : 'out'}` : ''}`, type: 'button', 'aria-haspopup': 'menu', dataset: { fid: `val:${d.key}:${v.value}` },
        'aria-label': `${d.label}: ${v.value}, ${int(v.n)} users${mark(v.value) ? `, ${mark(v.value)}` : ''}. Open the cuts.`,
        onclick: (e) => act.menu(e.currentTarget, { dim: d.key, value: v.value, n: inside(v.value) ? v.n : null }),
      },
        h('span', { class: 'val-bar', style: `width:${Math.max(1, (v.n / max) * 100)}%` }),
        h('span', { class: 'val-name' }, valueLabel(v.value, d.key)),
        h('span', { class: 'val-n num' }, int(v.n)))),
      named && values && values.length > SHORT && h('button', {
        class: 'linkbtn val-more', type: 'button', dataset: { fid: `more:${d.key}` },
        onclick: () => { more.has(d.key) ? more.delete(d.key) : more.add(d.key); redraw(); },
      }, more.has(d.key) ? ['Show the top ', num(SHORT), ' only'] : total > LONG ? ['Show the top ', num(LONG), ' of ', num(int(total))] : ['Show all ', num(values.length)]),
    );

    return h('div', { class: 'field' },
      h('div', { class: 'field-row' },
        h('button', {
          class: 'field-toggle', type: 'button', 'aria-expanded': showing, 'aria-controls': `fb-${d.key}`, dataset: { fid: `field:${d.key}` },
          onclick: () => {
            open.has(d.key) ? open.delete(d.key) : open.add(d.key);
            keepOpen();
            redraw(); // opening a list that was not read yet asks for it
          },
        }, icon('chev'), h('span', { class: 'field-name' }, d.label), total != null && h('span', { class: 'field-n num' }, int(total))),
        h('button', {
          class: 'field-group', type: 'button', 'aria-pressed': grouped, dataset: { fid: `fg:${d.key}` },
          // Two groups at most: a third is refused here rather than pushing the first one out unseen.
          disabled: !grouped && view.group.length >= 2, title: !grouped && view.group.length >= 2 ? 'Two groups at most. Remove one first.' : null,
          'aria-label': grouped ? `Stop grouping by ${d.label}` : `Group by ${d.label}`,
          onclick: () => act.group(d.key),
        }, grouped ? 'Grouped' : 'Group')),
      body);
  };

  const keep = document.activeElement?.dataset?.fid;
  list.replaceChildren(...[...groups].map(([name, dims]) => {
    const found = dims.map(field).filter(Boolean);
    return found.length && h('section', { class: 'fgroup' }, h('h3', {}, name), found);
  }).filter(Boolean));
  document.getElementById('field-none').hidden = shown > 0;
  if (keep) list.querySelector(`[data-fid="${CSS.escape(keep)}"]`)?.focus({ preventScroll: true });
}
