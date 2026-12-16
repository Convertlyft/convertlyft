// Boot, the actions every control calls, and the link to a terminal.
// Flow on any change: new state -> page address -> ask the local program for
// the answer -> redraw. The page holds no data of its own: sample or live, the
// answer always comes from the local program.
import { DIMENSIONS, MEASURES } from './defs.js';
import { DEFAULTS, describe, fitGrain, move, readState, sealed, toHash } from './state.js';
import * as F from './format.js';
import { renderBar, rememberSite } from './bar.js';
import { initFields, renderFields } from './fields.js';
import { renderResults, renderStatus } from './results.js';
import { initSheet, renderSheet } from './users.js';
import { initMenu, openMenu } from './menu.js';
import { fitTables, h, icon, num } from './dom.js';
import { initSeo } from './seo-view.js';
import { initPages } from './pages-view.js';
import { createReporter } from './window-state.js';
import { initSide, notesChanged, leaveTerm } from './side.js';
import { redrawNotes } from './notebook.js';
import { canExport, LIVE_NO_FILE, tableText } from './export.js';
import { takeToken, termToken } from './term-view.js';
import { initKeys } from './keys.js';

takeToken(); // a /?token=… link hands over the terminal secret, then leaves the address

const DIM_KEYS = DIMENSIONS.map((d) => d.key), MEASURE_KEYS = MEASURES.map((m) => m.key);
const main = document.getElementById('main');
const ui = { zone: 'UTC', focus: null, returnTo: null, problem: null, loading: false, from: null };
// This window's own name, kept across reloads of this tab: the terminal moves and reads the window last used.
const me = (() => { try { return sessionStorage.getItem('wb-window') || (sessionStorage.setItem('wb-window', crypto.randomUUID()), sessionStorage.getItem('wb-window')); } catch { return crypto.randomUUID(); } })();
let state = readState(DIM_KEYS, MEASURE_KEYS);
let model = null, ticket = 0, inflight = null;

const ask = (path, signal) => fetch(path, { signal }).then(async (res) => {
  const body = await res.json().catch(() => { throw new Error(`The workbench program answered ${res.status} without a reason. Is serve.mjs still running?`); });
  if (!res.ok) throw new Error(body.error || 'The answer did not load.');
  return body;
});

// ---- the page address ----
// A plain address holds a rolling question. Fixed days and an opened user make a link exact, and
// exact links travel only sealed (#/l/…): the program seals them with the workbench secret, so the
// address shows neither, and the link opens only in a browser that holds the secret.
const plainOnly = (st) => ({ ...st, to: null, open: st.open && { ...st.open, user: null } });
const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-token': termToken() || '' }, body: JSON.stringify(body) })
  .then(async (res) => { const b = await res.json(); if (!res.ok) throw new Error(b.error); return b; });
let warned = false;
async function setAddress(st, replace = false, mark = null) {
  let to = toHash(st);
  if (sealed(st)) {
    try { to = `#/l/${(await post('/api/seal', { question: to })).sealed}`; } catch (err) {
      to = toHash(plainOnly(st)); // never a visitor id or fixed days in a plain address
      if (!warned) { warned = true; toast(`${err.message} Until then the address keeps rolling days and no opened user.`); }
    }
  }
  // `mark` tags a new entry (the sheet opened by a click); a replaced entry keeps its tag.
  if (to !== location.hash) history[replace ? 'replaceState' : 'pushState'](replace ? history.state : mark, '', to);
}
/** The question in the address, unsealing an exact link. A plain address that names fixed days or a user is sealed at once. */
async function fromAddress() {
  const hash = location.hash;
  if (!hash.startsWith('#/l/')) {
    const st = readState(DIM_KEYS, MEASURE_KEYS, hash);
    if (sealed(st)) await setAddress(st, true);
    return st;
  }
  try { return readState(DIM_KEYS, MEASURE_KEYS, (await post('/api/unseal', { sealed: hash.slice(4) })).question); } catch (err) {
    toast(err.message);
    history.replaceState(null, '', '#/workbench');
    return readState(DIM_KEYS, MEASURE_KEYS, '#/workbench');
  }
}

// The app bar says what is on screen and how it was read, and the window title says which data:
// an installed app shows that title beside the terminal.
function appBar() {
  const live = state.src === 'live';
  const site = live && (model?.site?.id === state.ws ? model.site.name : (model?.sites || ui.sites || []).find((x) => x.id === state.ws)?.name);
  document.title = live ? `Workbench (live, ${site || 'no site yet'})` : 'Workbench (sample data)';
  // CVL-994 A2: the banner line says which data is on screen, never "sample" over live numbers.
  document.getElementById('note-line').textContent = live
    ? `Live data for ${site || 'the site you pick'}, read from your database and never stored on this computer.`
    : 'Sample data, invented for trying the workbench. Live data is read from your database and never stored on this computer.';
  document.getElementById('pill').textContent = live ? 'Live data' : 'Sample data';
  document.getElementById('pill').classList.toggle('is-live', live);
  const el = document.getElementById('readstate');
  const fits = model && !model.needsSite && !ui.problem && model.source === state.src;
  const zone = model?.days?.zone; // a site that counts its own days (days.js)
  const days = fits && `${F.dayShort(model.from, zone)} – ${F.dayShort(model.to - 1, zone)}`;
  el.textContent = ui.loading ? `Reading${site ? ` ${site}` : ''}…`
    : ui.problem ? 'No answer on screen'
      : model?.needsSite ? 'Choose a site'
        : fits ? [site, days, live ? (model.cached ? 'kept from a moment ago' : `read in ${(model.ms / 1000).toFixed(1)} s`) : `${model.ms} ms`].filter(Boolean).join(' · ') : '';
  el.title = fits ? `${el.textContent}\n${F.dateLong(model.from, zone)} to ${F.dateLong(model.to - 1, zone)}, ${model.asOf?.partial ? `today so far, not complete (${zone || 'UTC'})` : zone ? `whole days of the site (${zone})` : 'whole UTC days'}. ${live ? 'Real visits only: bots and internal visits are left out.' : 'Invented sample data.'}` : '';
}

// The bar, the pill and the status line follow the question at once, even before
// any answer exists; the rest is drawn from the last answer that landed.
// "Try a question" stays on the source and site on screen (and their dates, unless the question names some).
// A question that needs a field this source lacks is not offered.
function presets() {
  const has = model?.fields && new Set(model.fields);
  for (const a of document.querySelectorAll('.presets a')) {
    a.dataset.q ??= a.getAttribute('href');
    const asked = move(state, 'show', a.dataset.q);
    a.parentElement.hidden = !!has && ![...asked.group, ...asked.filters.map((f) => f.dim), ...(asked.open?.filters || []).map((f) => f.dim)].every((k) => has.has(k));
    a.href = toHash(asked);
  }
}

function render() {
  const ctx = { state, model, act, ui, ask };
  const keep = ui.focus || document.activeElement?.dataset?.fid;
  appBar();
  presets();
  renderBar(ctx); renderStatus(ctx); renderSheet(ctx);
  if ((model || ui.problem) && !ui.loading) { renderFields(ctx); renderResults(ctx); redrawNotes(); dispatchEvent(new Event('wb-answer')); } // CVL-994 A3: Pages takes the site's days from it
  if (keep) document.querySelector(`[data-fid="${CSS.escape(keep)}"]`)?.focus({ preventScroll: true });
  ui.focus = null;
}

// Answers already drawn in this window, by question (the opened user aside): Back and closing the
// users redraw from here at once. One older than the program's own minute is read again behind it.
const drawn = new Map(), FRESH = 60000;
const keyOf = (st) => toHash({ ...st, open: st.open && { ...st.open, user: null } });
const shut = (st) => keyOf({ ...st, open: null });
function keepDrawn(st, m) {
  const put = (k, v) => { drawn.delete(k); drawn.set(k, { model: v, at: Date.now() }); };
  put(keyOf(st), m);
  // The same question with the number shut is the same chart and table, without the users.
  if (st.open) put(shut(st), { ...m, view: { ...m.view, open: null }, question: toHash({ ...m.view, open: null }), drill: null });
  while (drawn.size > 20) drawn.delete(drawn.keys().next().value);
}
/** Draws the question in `state` from an answer already drawn, if there is one. With `refresh`, a stale one is read again. */
function fromDrawn(refresh) {
  const hit = drawn.get(keyOf(state));
  if (!hit) return false;
  ++ticket;
  inflight?.abort(); // a read still running is for a question no longer on screen
  model = hit.model;
  Object.assign(ui, { problem: null, loading: false, from: null });
  main.classList.remove('is-loading');
  main.removeAttribute('aria-busy');
  render();
  if (refresh && Date.now() - hit.at > FRESH) load();
  return true;
}

/** Ask for the answer to the question in the address. The old answer stays on screen, dimmed, until the new one lands. */
async function load() {
  const mine = ++ticket;
  // Live needs a site: use the one remembered from last time before asking, so a bare live link costs one read.
  const last = localStorage.getItem('wb-site');
  if (state.src === 'live' && !state.ws && last) { state = { ...state, ws: last }; setAddress(state, true); report(); }
  inflight?.abort(); // the answer to a question nobody is looking at any more is not wanted
  inflight = new AbortController();
  ui.loading = true;
  // Only the number opened changed: the chart and the table under the sheet stay as they are, undimmed.
  const sheetOnly = model && !ui.problem && !model.needsSite && shut(model.view) === shut(state);
  if (!sheetOnly) main.classList.add('is-loading');
  main.setAttribute('aria-busy', 'true');
  render();
  try {
    const got = await ask(`/api/model?question=${encodeURIComponent(toHash(state))}`, inflight.signal);
    if (mine !== ticket) return; // a newer question was asked meanwhile
    model = got;
    ui.problem = null;
    // A cut this source cannot make was taken out of the answer: take it out of the address too, and say so.
    if (got.dropped?.length) {
      state = readState(DIM_KEYS, MEASURE_KEYS, got.question);
      setAddress(state, true);
      report();
      toast(got.dropped.map((d) => d.text).join(' '));
    }
    if (!got.needsSite) keepDrawn(state, got); // the question it really answered
    if (state.src === 'live' && state.ws && !got.needsSite) { localStorage.setItem('wb-site', state.ws); rememberSite(state.ws); }
  } catch (err) {
    if (mine !== ticket || err.name === 'AbortError') return;
    ui.problem = err.message;
  }
  ui.loading = false;
  ui.from = null;
  main.classList.remove('is-loading');
  main.removeAttribute('aria-busy');
  render();
}

// The screen tells the local program where it is, so a terminal always answers about what is on screen. CVL-994 A1:
// only once this window has been used (report(true): a click, Back, focus); opening it never takes the owner's screen.
const report = createReporter(() => fetch('/api/question', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: toHash(state), window: me }) }).catch(() => {}));

// A measure, a sort or "show all" redraws the same answer: it replaces the address, so Back steps through cuts only.
const same = (st) => toHash({ ...st, measure: DEFAULTS.measure, sort: null, all: false });

async function go(next, { focus = null, replace = false, mark = null } = {}) {
  next.grain = fitGrain(next.grain, next.range);
  ui.focus = focus;
  const closing = state.open && !next.open && shut(state) === shut(next);
  if (same(state) === same(next)) replace = true;
  state = next;
  await setAddress(next, replace, mark);
  report(true);
  dispatchEvent(new Event('wb-question')); // the Pages view reads again if it is the one on screen
  // Closing the users leaves the answer under them as it is: nothing to read.
  if (closing && fromDrawn(false)) return;
  return load();
}

function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('on'), 2600);
}

// Every change to the question is a move from state.js, the same one the terminal makes.
const make = (name, ...args) => move(state, name, ...args);
const act = {
  set: (patch, opts) => go({ ...state, ...patch }, opts),
  reload: () => load(),
  source: (src) => go(make('source', src, state.ws || localStorage.getItem('wb-site')), { focus: `src:${src}` }),
  site: (ws) => go(make('site', ws), { focus: 'site' }),
  only: (dim, value) => go(make('only', dim, value), { focus: `chip:${dim}:is` }),
  also: (dim, value) => go(make('also', dim, value), { focus: `chip:${dim}:is` }),
  exclude: (dim, value) => go(make('exclude', dim, value), { focus: `chip:${dim}:not` }),
  flip: (dim, op) => go(make('flip', dim, op), { focus: `chip:${dim}:${op === 'is' ? 'not' : 'is'}` }),
  drop: (dim, op) => go(make('drop', dim, op), { focus: 'add-group' }),
  group: (dim) => go(make('group', [dim], true), { focus: state.group.includes(dim) ? 'add-group' : `ungroup:${dim}` }),
  measure: (key) => go(make('measure', key), { focus: `tab:${key}` }),
  range: (range) => go(make('range', range), { focus: 'range' }),
  compare: (on) => go(make('compare', on), { focus: 'compare' }),
  // Fix the days on screen to end where they end now (exact link), or let them roll again.
  fix: (day) => go(make('fix', day), { focus: 'fix' }),
  // The user opened in the sheet. Nothing to read again: only the address (sealed) and the terminal follow.
  user(id) {
    if (!state.open) return;
    state = { ...state, open: { ...state.open, user: id || null } };
    setAddress(state, true);
    report(true);
  },
  // The sort in force is the answer's own, so a second click on the same column turns it round.
  sort(key) {
    const now = model.sort;
    act.set({ sort: { key, dir: now.key === key && now.dir === 'desc' ? 'asc' : 'desc' } }, { focus: `sort:${key}` });
  },
  // "from" names the control that was clicked, so closing the users returns the keyboard to it.
  // "who" is 'converted' when only the users who converted are wanted.
  open(filters, t, n, from, who = null) {
    ui.returnTo = from || document.activeElement?.dataset?.fid || null;
    act.set({ open: { filters, t, n, who } }, { mark: { sheet: true } });
  },
  reset: () => go(make('reset'), { focus: 'range' }),
  menu: (anchor, c) => openMenu(anchor, c, act, state),
  toggleFields() {
    main.classList.toggle('show-fields');
    render();
  },
  async copyLink() {
    if (ui.loading) return toast('Waiting for the answer. Copy the link once its numbers are on screen.');
    const exact = location.hash.startsWith('#/l/');
    try { await navigator.clipboard.writeText(location.href); toast(exact ? 'Exact link copied. Its fixed days and opened user are sealed: it opens only in a browser holding the workbench secret.' : 'Link copied. It reopens this question, on rolling days.'); }
    catch { prompt('Copy this link. It reopens this exact question.', location.href); } // an installed app has no address bar to copy from
  },
  // The rows of the answer on screen, headed by the question it really answered. A file only for sample data.
  exportCsv() {
    if (!model?.table) return;
    if (!canExport(model)) return toast(LIVE_NO_FILE);
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([tableText(model)], { type: 'text/csv' })), download: 'workbench-sample.csv' });
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`Exported ${F.int(model.table.length)} rows of sample data, headed by their question.`);
  },
  // The same rows to the clipboard, tab-separated so they paste into a spreadsheet. Nothing is written to disk.
  async copyTable() {
    if (!model?.table) return;
    const live = model.source === 'live';
    try { await navigator.clipboard.writeText(tableText(model, '\t')); toast(`Copied ${F.int(model.table.length)} rows of ${live ? 'live' : 'sample'} data to the clipboard.${live ? ' Nothing was saved to a file.' : ''}`); }
    catch { toast('The clipboard refused. Nothing was copied.'); }
  },
};

// ---- the terminal link ----
// A terminal on this machine can connect and move this screen (wb group device).
// Each move arrives as a new question, lands in the page address like a click,
// and is listed with the owner's own clicks in the trail under the bar button, so
// the trail can be read back (here and with wb log), re-opened, or saved to the notebook.
// The panel stays open while the owner works; Close or Escape shuts it.
const linkBtn = document.getElementById('link-btn'), linkPop = document.getElementById('link-pop');
linkPop.setAttribute('popover', 'manual');
const words = (st) => `${st.src === 'live' ? 'Live' : 'Sample'} · ${describe(st)}`;

async function saveEntry(entry) {
  try { await post('/api/notes', { kind: 'analysis', title: words(readState(DIM_KEYS, MEASURE_KEYS, entry.question)).slice(0, 200), question: entry.question, created_by: 'owner' }); toast('Saved to the notebook, with its dates and totals.'); }
  catch (err) { toast(err.message); }
}

async function refreshLink() {
  let link;
  try { link = await ask('/api/link'); } catch { return; }
  ui.live = link.live;
  linkBtn.hidden = false;
  linkBtn.classList.toggle('is-on', !!link.name);
  document.getElementById('link-label').textContent = link.name ? `${link.name} connected` : 'Connect a terminal';
  const last = link.log.find((e) => e.who !== 'owner');
  linkBtn.title = last ? `Last from the terminal, ${F.stamp(last.at, ui.zone)}: ${last.by}` : '';
  const copy = async () => {
    try { await navigator.clipboard.writeText(link.command); toast('Command copied. Paste it in a terminal.'); }
    catch { toast('Select the command and copy it by hand.'); }
  };
  const focused = linkPop.contains(document.activeElement) ? document.activeElement.dataset.fid : null;
  linkPop.replaceChildren(
    h('div', { class: 'link-head' }, h('h2', {}, 'Terminal link'),
      h('button', { class: 'btn btn-quiet', type: 'button', 'aria-label': 'Close the terminal link', onclick: () => { linkPop.hidePopover(); linkBtn.focus(); } }, icon('x'))),
    h('p', { class: 'link-state' }, h('span', { class: `link-dot${link.name ? ' is-on' : ''}` }),
      h('span', {}, link.name ? [`${link.name} connected since `, num(F.stamp(link.since, ui.zone)), '.'] : 'No terminal is connected yet.')),
    h('p', {}, 'Run this in any terminal, or give it to Claude Code. It prints the commands that move this screen and read its numbers.'),
    h('div', { class: 'cmd' }, h('code', {}, link.command), h('button', { class: 'btn', type: 'button', onclick: copy }, 'Copy')),
    h('h3', {}, 'Trail: the terminal and your clicks'),
    link.log.length
      ? h('ol', { class: 'log' }, link.log.map((entry) => h('li', {},
        h('button', {
          type: 'button', dataset: { fid: `trail:${entry.at}` }, 'aria-label': `${entry.who === 'owner' ? 'You' : 'Terminal'}: ${entry.by}. Show this question again.`,
          onclick: () => go({ ...readState(DIM_KEYS, MEASURE_KEYS, entry.question), open: null }),
        }, num(F.stamp(entry.at, ui.zone)), h('span', { class: 'log-who' }, entry.who === 'owner' ? 'You' : 'Terminal'), h('span', {}, entry.by)),
        h('button', { class: 'log-save', type: 'button', dataset: { fid: `trail-save:${entry.at}` }, 'aria-label': `Save ${entry.by} to the notebook`, onclick: () => saveEntry(entry) }, 'Save'))))
      : h('p', { class: 'faint' }, 'Nothing yet. Each command and each of your clicks will be listed here, newest first.'),
    h('p', { class: 'faint' }, 'The trail is kept in memory only and starts empty when the workbench restarts. Save what matters to the notebook. Claude reads it with: wb log'),
  );
  if (focused) linkPop.querySelector(`[data-fid="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}
linkPop.addEventListener('toggle', (e) => {
  if (e.newState !== 'open') return;
  const b = linkBtn.getBoundingClientRect();
  linkPop.style.top = `${b.bottom + 6}px`;
  linkPop.style.left = `${Math.max(8, Math.min(b.left, innerWidth - linkPop.offsetWidth - 8))}px`;
});
linkPop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { linkPop.hidePopover(); linkBtn.focus(); } });

const feed = new EventSource(`/api/events?window=${encodeURIComponent(me)}`);
feed.addEventListener('question', (e) => {
  const { question, by, window } = JSON.parse(e.data);
  refreshLink();
  if (window && window !== me) return; // the terminal is driving another window
  if (question === toHash(state)) return;
  state = readState(DIM_KEYS, MEASURE_KEYS, question);
  setAddress(state);
  toast(`From the terminal: ${by}`);
  ui.from = by; // the status line says what the terminal asked until its answer lands
  load();
});
// CVL-994 A1: the terminal moved the window the owner last used, not this one: say so, read nothing.
feed.addEventListener('moved', (e) => {
  const { by, window } = JSON.parse(e.data);
  toast(window ? `The terminal moved another window (${by}). Use this window to make it the one the terminal follows.`
    : `The terminal asked for a change (${by}), and no window follows it until you use one. Use this window to make it that one.`);
});
feed.addEventListener('link', (e) => { refreshLink(); toast(JSON.parse(e.data).note); });
feed.addEventListener('trail', () => refreshLink());
feed.addEventListener('notes', () => notesChanged());

// CVL-994 A2: client view, kept in this browser. It hides every part marked internal (workbench.css) and leaves the SEO room.
const clientBtn = document.getElementById('client-btn');
function clientView(on) {
  if (on) document.documentElement.dataset.client = '1'; else delete document.documentElement.dataset.client;
  clientBtn.setAttribute('aria-pressed', String(on));
  try { if (on) localStorage.setItem('wb-client', '1'); else localStorage.removeItem('wb-client'); } catch { /* not kept: fine */ }
  if (on && document.querySelector('[data-view="seo"][aria-pressed="true"]')) document.querySelector('[data-view="users"]').click();
  if (on) leaveTerm(); // an open terminal pane closes too (side.js refuses it while client view is on)
}
clientBtn.addEventListener('click', () => clientView(!document.documentElement.dataset.client));
try { clientView(Boolean(localStorage.getItem('wb-client'))); } catch { clientView(false); }

// The theme: Auto (follows the device), Dark or Light, kept in this browser. index.html's first script applies it before paint.
// ponytail: an open terminal keeps the colours it started with until it is opened again.
const themeBtn = document.getElementById('theme-btn'), THEMES = ['auto', 'dark', 'light'];
const themeColors = document.querySelectorAll('meta[name="theme-color"]');
function theme(t) {
  const root = document.documentElement;
  if (t === 'auto') delete root.dataset.theme; else root.dataset.theme = t;
  themeColors.forEach((m) => { m.content = t === 'auto' ? (m.media.includes('dark') ? '#14171f' : '#ffffff') : t === 'dark' ? '#14171f' : '#ffffff'; });
  themeBtn.textContent = `Theme: ${t[0].toUpperCase()}${t.slice(1)}`;
  try { if (t === 'auto') localStorage.removeItem('wb-theme'); else localStorage.setItem('wb-theme', t); } catch { /* not kept: fine */ }
}
themeBtn.addEventListener('click', () => theme(THEMES[(THEMES.indexOf(document.documentElement.dataset.theme || 'auto') + 1) % THEMES.length]));
theme(document.documentElement.dataset.theme || 'auto');

// ---- boot ----
initFields();
initSide(() => ({ state, model, ui }));
initPages(() => toHash(state), (r) => act.range(r), () => ({ range: state.range, to: state.to, header: model && !model.needsSite && model.source === state.src && model.view?.ws === state.ws && model.view?.range === state.range && model.view?.to === state.to ? { from: model.from, to: model.to, zone: model.days?.zone ?? null } : null })); // before initSeo, which restores the last view and announces it
initSeo();
initMenu();
initKeys(() => ({ state, model, act }));
// Closing a sheet this window opened is the step back to the question without it, so Back never reopens it.
initSheet(() => {
  if (!state.open) return;
  if (!history.state?.sheet) return act.set({ open: null }, { focus: ui.returnTo });
  ui.leaving = state; // the question the sheet was open on, until Back lands
  state = { ...state, open: null };
  ui.focus = ui.returnTo;
  history.back();
});

addEventListener('popstate', async () => {
  const was = ui.leaving || state;
  ui.leaving = null;
  state = await fromAddress();
  report(true);
  dispatchEvent(new Event('wb-question'));
  const closing = was.open && !state.open && shut(was) === shut(state);
  if (!fromDrawn(!closing)) load();
});
addEventListener('focus', () => report(true)); // the window in use is the one the terminal reads

// The sticky parts stack under each other, so each one's height is published for the next.
const publish = (id, name) => new ResizeObserver(([e]) => document.documentElement.style.setProperty(name, `${e.target.offsetHeight}px`)).observe(document.getElementById(id));
publish('note', '--note-h');
publish('appbar', '--appbar-h');
publish('qbar', '--q-h');
publish('status', '--status-h');
addEventListener('resize', fitTables);

// The note above the bar can be put away, and stays away in this browser; "?" in the bar brings it back.
const note = document.getElementById('note'), helpBtn = document.getElementById('help-btn');
function noteAway(away) {
  note.hidden = away;
  helpBtn.hidden = !away;
  try { if (away) localStorage.setItem('wb-note-away', '1'); else localStorage.removeItem('wb-note-away'); } catch { /* not kept: fine */ }
}
document.getElementById('note-x').addEventListener('click', () => { noteAway(true); helpBtn.focus(); });
helpBtn.addEventListener('click', () => { noteAway(false); note.querySelector('details').open = true; note.querySelector('summary').focus(); });
try { if (localStorage.getItem('wb-note-away')) noteAway(true); } catch { /* shown */ }

document.getElementById('zone').addEventListener('change', (e) => { ui.zone = e.target.value; render(); refreshLink(); });

// The last "try a question" link opens the users behind a number, so it needs that number.
const tryIt = { ...structuredClone(DEFAULTS), range: '7d', filters: [{ dim: 'site', op: 'is', value: 'fernhill-bikes.example' }], group: ['browser'], measure: 'converted', compare: true };
const faulty = [{ dim: 'browser', op: 'is', value: 'Safari' }, { dim: 'hit_error', op: 'is', value: 'Yes' }];
ask(`/api/model?question=${encodeURIComponent(toHash({ ...tryIt, open: { filters: faulty, t: null, n: null, who: null } }))}`)
  .then((m) => { document.getElementById('preset-open').dataset.q = toHash({ ...tryIt, open: { filters: faulty, t: null, n: m.drill.count, who: null } }); presets(); })
  .catch(() => {});

// The installed app opens on live data for the last site, 7 days, when this machine can read it.
refreshLink().then(async () => {
  state = await fromAddress();
  if (ui.live && !location.hash) { state = make('source', 'live'); history.replaceState(null, '', toHash(state)); }
  if (ui.live) ask('/api/sites').then((r) => { ui.sites = r.sites; if (!model) render(); }).catch(() => {});
  return load(); // CVL-994 A1: no report here: opening a window leaves the screen the terminal follows where it is
});
