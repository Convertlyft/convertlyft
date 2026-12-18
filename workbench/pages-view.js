// The Pages view (CVL-1001): what people did ON one page of the live site on screen, for the dates on screen.
//   Clicks         every element clicked: its name, a selector, clicks, rage, dead and the visits behind them
//   Scroll         how far the visits that opened the page scrolled (raw reads: at most 14 days, fewer on a busy page)
//   Rage and dead  rage and dead clicks per page, with the dead-click caveat (CVL-997)
// CVL-994 A3: the Dates control and one dates sentence (pagesDates) are the same on every tab and follow the header.
//   Outbound       where outbound clicks went, by destination site; never the link itself
//   Map            the page rebuilt from a recent recording of it, with each click drawn where it landed (or rage, dead
//                  clicks, or how far visits scrolled), by the player copied from the product (player.js)
// The numbers come from the server (heat.js) as the terminal gets them (wb heat, wb scroll, wb friction, wb outbound).
// ponytail: the page and tab are kept in this browser, not the address; add #/pages?… when a link to one is wanted.
import { h, num } from './dom.js';
import { pagesDates, pagesSince, pagesUrl } from './window-state.js';
import { RANGES, rangeLabel } from './state.js';
import { fetchRecording, mountPlayer } from './player.js';

const box = document.getElementById('pages');
const TABS = [['clicks', 'Clicks'], ['map', 'Map'], ['scroll', 'Scroll'], ['friction', 'Rage and dead'], ['outbound', 'Outbound']];
const KINDS = [['click', 'Clicks'], ['rage', 'Rage'], ['dead', 'Dead'], ['scroll', 'Scroll']];
const DEVICES = [['', 'Both'], ['desktop', 'Desktop'], ['mobile', 'Phones']];
const remember = (k, v) => { try { localStorage.setItem(k, v); } catch { /* not kept: fine */ } };
const recall = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const int = (n) => (n == null ? '' : Number(n).toLocaleString('en'));
const day = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(ms);

let tab = TABS.some(([k]) => k === recall('wb-pages-tab')) ? recall('wb-pages-tab') : 'clicks';
let device = recall('wb-pages-device') || '', path = recall('wb-pages-path') || '';
let list = null, data = null, problem = null, busy = false, seq = 0;
let question = () => '', listFor = null, setRange = () => {}, shown = () => ({}); // CVL-994 A1: this window's question, and the one the page list was read for
// The Map tab: what is drawn (kind), which recording it is drawn on (snap), what the player said of the last draw (drawn).
let kind = KINDS.some(([k]) => k === recall('wb-pages-kind')) ? recall('wb-pages-kind') : 'click';
let snap = 0, auto = true, drawn = null, hoverShare = null, draws = 0, player = null, reach = null;
// While `auto`, each recording is scored (clicked elements it shows / all clicked) and the map settles on the best, as the
// product's room does; someone picking a recording takes over. Each recording is read once per page (bodies).
let scores = [], bodies = new Map();
// The player's frame stays in the page between draws (a frame moved in the page loads again), under the controls.
const top = h('div', {}), stage = h('div', { class: 'pl-map' });
stage.hidden = true;
box.replaceChildren(top, stage);
const mapDevice = () => device || 'desktop'; // a page is laid out per device, so a map is of one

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
    const got = (tab === 'friction' || tab === 'outbound' || path)
      ? await get(pagesUrl(tab, { path, device: tab === 'map' ? mapDevice() : device, question: q, kind: kind === 'scroll' ? 'click' : kind })) : null;
    // A scroll map draws the Scroll tab's reach on the page.
    const reached = tab === 'map' && kind === 'scroll' && got ? await get(pagesUrl('scroll', { path, device: mapDevice(), question: q })) : null;
    if (mine === seq) { data = got; reach = reached; if (tab === 'map') { snap = 0; auto = true; scores = []; bodies = new Map(); drawMap(); } }
  } catch (e) {
    if (mine === seq) { problem = e.message; data = null; }
  }
  if (mine === seq) { busy = false; draw(); }
}

/** Draw the map on the picked recording: read it from the workbench, then hand it to the player with the clicks. */
async function drawMap() {
  const mine = ++draws, d = data;
  drawn = null; hoverShare = null;
  const one = d?.player === false ? null : d?.snapshots?.[snap];
  stage.hidden = !one;
  if (!one) return;
  if (snap > 0 && auto) draw(); // the search's progress line
  try {
    if (!bodies.has(one.session)) bodies.set(one.session, fetchRecording(d.ws, one.session));
    const rec = await bodies.get(one.session);
    if (mine !== draws) return;
    if (!player) {
      player = mountPlayer(stage, (msg) => {
        if (msg.type === 'heatmap-ready' && msg.seq === draws) {
          drawn = { found: Number(msg.found) || 0, total: Number(msg.total) || 0 };
          if (auto && kind !== 'scroll') {
            scores[snap] = drawn.total ? drawn.found / drawn.total : 0;
            if (snap + 1 < (data?.snapshots?.length ?? 0)) { snap += 1; drawMap(); return; }
            const best = scores.indexOf(Math.max(...scores));
            auto = false;
            if (best !== snap) { snap = best; drawMap(); return; }
          }
          draw();
        } else if (msg.type === 'scroll-hover') {
          hoverShare = msg.share == null ? null : Math.round(msg.share);
          const line = top.querySelector('.pl-hover');
          if (line) line.textContent = hoverShare == null ? '' : `${hoverShare}% of visits got this far down.`;
        } else if (msg.type === 'failed' && !drawn && tab === 'map') { // the draw in hand (the player's failure carries no number)
          failed(msg.error);
        }
      }, `${d.path} rebuilt from a recorded visit`);
    }
    player.send({ type: 'heatmap', seq: mine, uploads: rec.uploads, path: d.path, elements: d.elements,
      mode: kind === 'scroll' ? 'scroll' : 'clicks', reach: kind === 'scroll' && reach ? { opened: reach.opened, reached: reach.reached } : null,
      ws: d.ws, assetToken: rec.assetToken ?? null, assetOrigin: location.origin });
  } catch (e) {
    if (mine === draws) failed(e.message);
  }
}

/** A recording that will not read or draw: while searching it scores nothing and the next is tried; else it is said. */
function failed(why) {
  if (auto && kind !== 'scroll' && snap + 1 < (data?.snapshots?.length ?? 0)) { scores[snap] = -1; snap += 1; drawMap(); return; }
  if (auto && scores.some((x) => x >= 0)) { auto = false; snap = scores.indexOf(Math.max(...scores)); drawMap(); return; }
  drawn = { failed: why };
  draw();
}

function pickSnap(i) {
  snap = i; auto = false;
  draw();
  drawMap();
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
  if (tab === 'map') return mapBody(d);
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

function mapBody(d) {
  const snaps = d.snapshots ?? [], one = snaps[snap];
  const kinds = h('div', { class: 'seg', role: 'group', 'aria-label': 'What the map shows' },
    KINDS.map(([k, t]) => h('button', { type: 'button', 'aria-pressed': String(kind === k), onclick: () => { kind = k; remember('wb-pages-kind', k); load(); } }, t)));
  const clicked = (d.elements ?? []).reduce((n, e) => n + e.clicks, 0);
  const what = kind === 'scroll' ? (reach ? `${int(reach.opened)} visits opened ${d.path}; the bands show how far down they got.` : 'How far visits scrolled.')
    : `${int(clicked)} ${kind === 'click' ? 'clicks' : kind === 'rage' ? 'rage clicks' : 'dead clicks'} on ${(d.elements?.length ?? 0) >= 200 ? 'the 200 most-clicked' : int(d.elements?.length ?? 0)} elements of ${d.path}, ${mapDevice() === 'mobile' ? 'on phones' : 'on computers'}.`;
  const out = [h('div', { class: 'pl-bar' }, kinds, h('p', { class: 'seo-meta' }, what))];
  if (d.player === false) return [...out, h('p', { class: 'pg-problem' }, 'This workbench has no storage key for recordings, so it cannot rebuild the page. Recordings open in the Convertlyft app instead.')];
  if (!snaps.length) return [...out, h('p', { class: 'faint seo-empty' }, `No recording of a visit that opened ${d.path} ${mapDevice() === 'mobile' ? 'on a phone' : 'on a computer'} in the last 30 days, so there is no page to draw on. The Clicks tab has the counts.`)];
  const when = (iso) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(new Date(iso));
  out.push(h('div', { class: 'pl-bar' },
    h('span', { class: 'pl-snap' }, `Drawn on recorded visit ${snap + 1} of ${snaps.length}`, h('span', { class: 'faint' }, ` · ${when(one.at)} UTC`)),
    h('button', { class: 'btn', type: 'button', disabled: snap === 0, onclick: () => pickSnap(snap - 1) }, 'Newer'),
    h('button', { class: 'btn', type: 'button', disabled: snap + 1 >= snaps.length, onclick: () => pickSnap(snap + 1) }, 'Older'),
    h('a', { class: 'btn', href: `/play.html?ws=${encodeURIComponent(d.ws)}&session=${encodeURIComponent(one.session)}`, target: '_blank', rel: 'noopener' }, 'Play this visit')));
  if (drawn?.failed) out.push(h('p', { class: 'pg-problem', role: 'alert' }, `This recording could not be drawn: ${drawn.failed}`));
  else if (auto && kind !== 'scroll' && snaps.length > 1) out.push(h('p', { class: 'faint pl-status' }, `Looking for the recording that shows the most clicked elements (${snap + 1} of ${snaps.length})…`));
  else if (!drawn) out.push(h('p', { class: 'faint pl-status' }, 'Rebuilding the page from the recording…'));
  else if (kind === 'scroll') out.push(h('p', { class: 'faint pl-status pl-hover' }, 'Point at the page to read how many visits got that far.'));
  else out.push(h('p', { class: 'faint pl-status' }, drawn.total ? `${int(drawn.found)} of the ${int(drawn.total)} clicked elements are on this recording of the page${drawn.found < drawn.total ? '; the others were not on screen in this visit (a closed menu, a changed page).' : '.'}` : 'Nothing was clicked here in these dates.'));
  if (d.caveat) out.push(h('p', { class: 'faint pg-note' }, d.caveat));
  return out;
}

function pick(p, t = tab) {
  path = p; tab = t;
  if (t !== 'map') { draws += 1; stage.hidden = true; } // a draw still on its way is not shown on another tab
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
    DEVICES.map(([k, t]) => h('button', { type: 'button', 'aria-pressed': String(tab === 'map' ? mapDevice() === k : device === k), disabled: tab === 'outbound' || (tab === 'map' && !k),
      onclick: () => { device = k; remember('wb-pages-device', k); load(); } }, t)));
  // CVL-994 A3: the header's range control, here too; a pick moves this window's question, as in the Users view.
  const s = shown(), own = RANGES.some(([k]) => k === s.range) ? null : h('option', { value: s.range, selected: true }, rangeLabel(s.range));
  const rangePick = h('label', { class: 'pg-pick' }, h('span', {}, 'Dates'),
    h('select', { class: 'ctl', disabled: Boolean(s.to), title: s.to ? 'These days are fixed by the link; Reset in the Users view frees them.' : null, onchange: (e) => setRange(e.target.value) },
      own, RANGES.map(([k, t]) => h('option', { value: k, selected: k === s.range }, t))));
  const tabs = h('div', { class: 'seo-tabs', role: 'tablist', 'aria-label': 'What to show' },
    TABS.map(([k, t]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === k), onclick: () => pick(path, k) }, t)));
  if (tab !== 'map') stage.hidden = true;
  top.replaceChildren(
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
