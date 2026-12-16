// The Pages view (CVL-1001): what people did ON one page of the live site on screen, for the dates on screen.
//   Clicks         every element clicked: its name, a selector, clicks, rage, dead and the visits behind them
//   Scroll         how far the visits that opened the page scrolled (raw reads: at most 14 days, fewer on a busy page)
//   Rage and dead  rage and dead clicks per page, with the dead-click caveat (CVL-997)
// CVL-994 A3: the Dates control and one dates sentence (pagesDates) are the same on every tab and follow the header.
//   Outbound       where outbound clicks went, by destination site; never the link itself
// The numbers come from the server (heat.js) as the terminal gets them (wb heat, wb scroll, wb friction, wb outbound).
// ponytail: the page and tab are kept in this browser, not the address; add #/pages?… when a link to one is wanted.
import { h, num } from './dom.js';
import { pagesDates, pagesSince, pagesUrl } from './window-state.js';
import { RANGES, rangeLabel } from './state.js';

const box = document.getElementById('pages');
const TABS = [['clicks', 'Clicks'], ['scroll', 'Scroll'], ['friction', 'Rage and dead'], ['outbound', 'Outbound']];
const DEVICES = [['', 'Both'], ['desktop', 'Desktop'], ['mobile', 'Phones']];
const remember = (k, v) => { try { localStorage.setItem(k, v); } catch { /* not kept: fine */ } };
const recall = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const int = (n) => (n == null ? '' : Number(n).toLocaleString('en'));
const day = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(ms);

let tab = TABS.some(([k]) => k === recall('wb-pages-tab')) ? recall('wb-pages-tab') : 'clicks';
let device = recall('wb-pages-device') || '', path = recall('wb-pages-path') || '';
let list = null, data = null, problem = null, busy = false, seq = 0;
let question = () => '', listFor = null, setRange = () => {}, shown = () => ({}); // CVL-994 A1: this window's question, and the one the page list was read for

const get = async (url) => {
  const r = await fetch(url);
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(b.error || 'The workbench is not answering.');
  return b;
};

async function load() {
  const mine = ++seq;
  busy = true; problem = null; data = null; draw(); // the old answer has the old tab's shape
  try {
    // CVL-994 A1: every read names this window's question, so the site and dates are this window's own.
    const q = question();
    if (!list || listFor !== q) { list = await get(pagesUrl('list', { question: q })); listFor = q; }
    if (!path && list.pages.length) path = list.pages[0].path;
    // Outbound is the whole site; per page: wb outbound <path>.
    const got = (tab === 'friction' || tab === 'outbound' || path) ? await get(pagesUrl(tab, { path, device, question: q })) : null;
    if (mine === seq) data = got;
  } catch (e) {
    if (mine === seq) { problem = e.message; data = null; }
  }
  if (mine === seq) { busy = false; draw(); }
}

const table = (label, head, rows, numeric) => h('div', { class: 'seo-scroll', tabindex: '0', role: 'region', 'aria-label': label },
  h('table', { class: 'pg-table' },
    h('thead', {}, h('tr', {}, head.map((t, i) => h('th', { scope: 'col', class: numeric.includes(i) ? 'n' : '' }, t)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', { class: numeric.includes(i) ? 'n num' : '' }, c)))))));

function body() {
  if (problem) return [h('p', { class: 'pg-problem', role: 'alert' }, problem)];
  if (!data) return [h('p', { class: 'faint seo-empty' }, busy ? 'Reading…' : 'No page with stored clicks in these dates.')];
  const d = data, s = shown();
  // CVL-994 A3: one sentence of dates for every tab, the range of the page list (this window's question).
  const dates = list ? h('p', { class: 'seo-meta pg-dates' }, pagesDates({ range: s.range, to_day: s.to, from: list.from, to: list.to }, s.header)) : null;
  return [dates, ...tabBody(d)];
}

function tabBody(d) {
  if (tab === 'clicks') {
    return [
      h('p', { class: 'seo-meta' }, num(int(d.page_visits ?? 0)), ` visits clicked on ${d.path}. `,
        pagesSince(d.since, d.from), ` Element names come from clicks in the last ${d.label_days} days.`),
      d.elements.length ? table(`Elements clicked on ${d.path}`, ['Element', 'Selector', 'Clicks', 'Rage', 'Dead', 'Visits', 'Goes to'],
        d.elements.map((e) => [e.name || h('span', { class: 'faint' }, `not clicked in the last ${d.label_days} days`), h('code', {}, e.selector || e.el), int(e.clicks), int(e.rage), int(e.dead),
          e.visits == null ? '' : `${int(e.visits)}${e.estimated ? ' est.' : ''}`, e.host || '']), [2, 3, 4, 5]) : null,
      h('p', { class: 'faint pg-note' }, d.caveat),
    ];
  }
  if (tab === 'scroll') {
    const share = (n) => (d.opened ? `${Math.round((100 * n) / d.opened)}%` : '');
    return [
      h('p', { class: 'seo-meta' }, num(int(d.opened)), ` visits opened ${d.path}`, d.capped ? ` in ${day(d.from)} to ${day(d.to - 1)}. ${d.note}` : '.'),
      table(`Scroll reach on ${d.path}`, ['Reached', 'Visits', 'Share'], d.reached.map((r) => [`${r.depth}% of the page`, int(r.visits), share(r.visits)]), [1, 2]),
      h('p', { class: 'faint pg-note' }, `${int(d.no_depth)} visits left no scroll reading and count as reaching nothing.`),
    ];
  }
  if (tab === 'friction') {
    return [
      h('p', { class: 'seo-meta' }, 'Rage and dead clicks per page.'),
      table('Rage and dead clicks per page', ['Page', 'Rage', 'Dead'], d.pages.map((p) => [p.grouped ? `${p.path} (${int(p.grouped)} pages, their ids hidden)` : h('button', { class: 'linkish', type: 'button', onclick: () => pick(p.path, 'clicks') }, p.path), int(p.rage), int(p.dead)]), [1, 2]),
      h('p', { class: 'faint pg-note' }, d.caveat),
    ];
  }
  return [
    h('p', { class: 'seo-meta' }, `Outbound clicks by destination${d.path ? ` from ${d.path}` : ''}. Only the destination site is kept, never the link.`),
    d.hosts.length ? table('Outbound clicks by destination', ['Goes to', 'Clicks', 'Pages'], d.hosts.map((x) => [x.host, int(x.clicks), int(x.pages)]), [1, 2])
      : h('p', { class: 'faint seo-empty' }, 'No outbound clicks stored.'),
  ];
}

function pick(p, t = tab) {
  path = p; tab = t;
  remember('wb-pages-path', path); remember('wb-pages-tab', tab);
  load();
}

function draw() {
  const pages = (list?.pages ?? []).filter((p) => !p.grouped); // CVL-994 A2: a group of masked pages is not one page to open
  const pagePick = h('label', { class: 'pg-pick' }, h('span', {}, 'Page'),
    h('select', { class: 'ctl', disabled: tab === 'friction' || tab === 'outbound', onchange: (e) => pick(e.target.value) },
      pages.some((p) => p.path === path) || !path ? null : h('option', { value: path, selected: true }, path),
      pages.map((p) => h('option', { value: p.path, selected: p.path === path }, `${p.path}  (${int(p.clicks)} clicks)`))));
  const devs = h('div', { class: 'seg', role: 'group', 'aria-label': 'Device' },
    DEVICES.map(([k, t]) => h('button', { type: 'button', 'aria-pressed': String(device === k), disabled: tab === 'outbound',
      onclick: () => { device = k; remember('wb-pages-device', k); load(); } }, t)));
  // CVL-994 A3: the header's range control, here too; a pick moves this window's question, as in the Users view.
  const s = shown(), own = RANGES.some(([k]) => k === s.range) ? null : h('option', { value: s.range, selected: true }, rangeLabel(s.range));
  const rangePick = h('label', { class: 'pg-pick' }, h('span', {}, 'Dates'),
    h('select', { class: 'ctl', disabled: Boolean(s.to), title: s.to ? 'These days are fixed by the link; Reset in the Users view frees them.' : null, onchange: (e) => setRange(e.target.value) },
      own, RANGES.map(([k, t]) => h('option', { value: k, selected: k === s.range }, t))));
  const tabs = h('div', { class: 'seo-tabs', role: 'tablist', 'aria-label': 'What to show' },
    TABS.map(([k, t]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === k), onclick: () => pick(path, k) }, t)));
  box.replaceChildren(
    // CVL-994 A1: the heading names the site the answer is FROM (the server's `site`), never only the one asked for.
    h('div', { class: 'seo-head' }, h('h2', {}, 'Pages', (data?.site ?? list?.site) ? h('span', { class: 'faint' }, ` · ${data?.site ?? list?.site}`) : null), tabs, rangePick, pagePick, devs,
      h('button', { class: 'btn', type: 'button', onclick: () => { list = null; load(); } }, 'Read again')),
    h('div', { class: 'pg-body', 'aria-busy': String(busy) }, body()));
}

/** Show or hide the view when the bar's view buttons change it. */
export function initPages(windowQuestion, moveRange, onScreen) {
  question = windowQuestion; setRange = moveRange; shown = onScreen;
  addEventListener('wb-view', (e) => {
    box.hidden = e.detail !== 'pages';
    if (!box.hidden) { list = null; load(); }
  });
  // This window's question changed (a click or Back): on screen, read the page list and the tab again for it.
  addEventListener('wb-question', () => { if (!box.hidden && listFor !== question()) load(); });
  // CVL-994 A3: the Users answer for these days landed (after the Pages list, perhaps): its site days are in the sentence now.
  addEventListener('wb-answer', () => { if (!box.hidden && !busy) draw(); });
}
