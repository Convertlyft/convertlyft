// Keys for the whole page, and the "Skip to results" stop. No key acts while typing in a box or a
// list, inside the side pane (the terminal has its own keys), while the users sheet or a menu is
// open, or with Ctrl, Alt or Cmd held, so the browser's own keys are left alone.
import { RANGES, isToday } from './state.js';
import { DIMENSIONS } from './defs.js';

function toResults() {
  const tab = document.querySelector('#results [role="tab"][aria-selected="true"]') || document.querySelector('#results button, #results select');
  tab?.focus();
}

/** One step shorter or longer among the preset ranges ("[" and "]"). */
function stepRange(st, act, dir) {
  const d = RANGES.find(([k]) => k === st.range)?.[2] ?? Number(st.range.slice(0, -1)), list = dir > 0 ? RANGES.filter(([, , n]) => n > d) : RANGES.filter(([, , n]) => n < d).reverse();
  if (list.length) act.range(list[0][0]);
}

const KEYS = {
  '/': (ctx) => {
    if (getComputedStyle(document.querySelector('.fields')).display === 'none') ctx.act.toggleFields(); // folded on a narrow screen
    const box = document.getElementById('field-search');
    box.focus();
    box.select();
  },
  r: toResults,
  '[': ({ state, act }) => stepRange(state, act, -1),
  ']': ({ state, act }) => stepRange(state, act, 1),
  c: ({ state, act }) => !isToday(state.range) && act.compare(!state.compare),
  '?': () => {
    const help = document.getElementById('help-btn');
    if (!help.hidden) return help.click();
    const note = document.querySelector('#note details');
    note.open = !note.open;
    note.querySelector('summary').focus();
  },
};

// [removed when published: a note that named a real site or a private business detail]
// Tap Alt: a badge appears on each part of the screen; press its key. S, R and G open a numbered list (sites, date
// ranges, fields to group by), then a key picks one. Esc goes back one layer; Alt, a click, a scroll or leaving the window
// closes. Alt and a key held together does the same as Alt then the key. Keys are read by position (e.code), so Option on
// a Mac works too. Inside the terminal, Alt belongs to the shell and Claude.
const LIST_KEYS = '123456789abcdefghjkmnpqrstuvwxyz'; // [removed when published: a note that named a real site or a private business detail]
const shown = (sel) => [...document.querySelectorAll(sel)].find((el) => el.checkVisibility());
const press = (sel) => () => shown(sel)?.click();
const other = ({ state }) => `[data-fid="src:${state.src === 'live' ? 'sample' : 'live'}"]`;
// key: [name, where its badge sits, what it does: a function, or the name of a list]
export const TIPS = {
  1: ['Users', '.view-seg [data-view="users"]', press('.view-seg [data-view="users"]')],
  2: ['Pages', '.view-seg [data-view="pages"]', press('.view-seg [data-view="pages"]')],
  3: ['SEO', '.view-seg [data-view="seo"]', press('.view-seg [data-view="seo"]')],
  a: ['Ask', '.appbar-right [data-side="ask"]', press('.appbar-right [data-side="ask"]')],
  t: ['Terminal', '.appbar-right [data-side="term"]', press('.appbar-right [data-side="term"]')],
  n: ['Notebook', '.appbar-right [data-side="notes"]', press('.appbar-right [data-side="notes"]')],
  x: ['Edits', '.appbar-right [data-side="edits"]', press('.appbar-right [data-side="edits"]')],
  s: ['Site', '[data-fid="site"]', 'sites'],
  r: ['Date range', '[data-fid="range"]', 'ranges'],
  g: ['Group by', '[data-fid="add-group"]', 'fields'],
  '/': ['Find a field', '#field-search', (ctx) => KEYS['/'](ctx)],
  l: ['Live or sample', other, (ctx) => shown(other(ctx))?.click()],
  c: ['Compare', '[data-fid="compare"]', ({ state, act }) => !isToday(state.range) && act.compare(!state.compare)],
  m: ['Theme', '#theme-btn', press('#theme-btn')],
  v: ['Client view', '#client-btn', press('#client-btn')],
  k: ['Key list', '#help-btn, #note summary', (ctx) => KEYS['?'](ctx)],
};
// Each list: [label, pick it, is it the one on screen]. An empty list (no sites on sample data) opens the control instead.
const LISTS = {
  sites: ({ state, model }) => (model?.sites || []).map((x) => [x.name, ({ act }) => act.site(x.id), x.id === state.ws]),
  ranges: ({ state }) => RANGES.map(([k, label]) => [label, ({ act }) => act.range(k), k === state.range]),
  fields: ({ state, model }) => (state.group.length < 2 ? DIMENSIONS : []).filter((d) => (model?.fields || []).includes(d.key) && !state.group.includes(d.key))
    .map((d) => [d.label, ({ act }) => act.group(d.key), false]),
};
/** What a key does on a layer ('' or a list's name): { run }, { list }, or null for a key with no badge. Pure, for the check. */
// Parts of the screen (owner, 7 Dec: "operate the whole thing"). Their key puts a numbered badge on everything that can
// be pressed inside them; what that opens (a menu, the users sheet) gets badges next, so a path is drilled key by key.
export const REGIONS = { f: ['Fields', '.fields'], w: ['Work area', '#results, #pages, #seo'], b: ['Question bar', '#qbar'], p: ['Side pane', '#side'] };
const OPENED = 'dialog[open], [popover]:popover-open:not(.tips)'; // what a press may open; the newest is last
const PRESSABLE = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="tab"], [role="button"], [role="menuitem"], [role="option"], [tabindex]:not([tabindex="-1"])';
const TYPED = 'input:not([type="checkbox"], [type="radio"], [type="button"]), textarea, select';
/** What a key does on a layer ('', a list's name, or 'region'): { run }, { list }, { region }, { item }, or null for a key with no badge. Pure, for the check. */
export function resolveTip(layer, key, count = 0) {
  if (layer) { const i = LIST_KEYS.indexOf(key); return i >= 0 && i < count ? { item: i } : null; }
  if (REGIONS[key]) return { region: key };
  const tip = TIPS[key];
  return !tip ? null : typeof tip[2] === 'string' ? { list: tip[2] } : { run: key };
}
const codeKey = (code) => (code === 'Slash' ? '/' : /^(Digit|Key)(\w)$/.exec(code)?.[2].toLowerCase() ?? null);

function initTips(get) {
  // layer: null (closed), '' (the first), a list's name, or 'region' (badges on what can be pressed inside `area`).
  let layer = null, items = [], area = null, armed = false;
  // A manual popover, shown again on every open, so the badges sit above an open sheet or menu (the top layer).
  const root = Object.assign(document.createElement('div'), { className: 'tips', popover: 'manual' });
  document.body.append(root);
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
  const close = () => { layer = null; area = null; root.replaceChildren(); if (root.matches(':popover-open')) root.hidePopover(); };
  const badge = (key, label, at) => {
    const b = el('span', 'keytip', key.toUpperCase());
    b.title = label;
    b.style.left = `${Math.max(2, Math.min(innerWidth - 24, at.left + 2))}px`;
    b.style.top = `${Math.max(2, Math.min(innerHeight - 18, at.top - 8))}px`;
    root.append(b);
  };
  const onScreen = (r, box) => r.width && r.height && r.bottom > Math.max(0, box.top) && r.top < Math.min(innerHeight, box.bottom) && r.right > Math.max(0, box.left) && r.left < Math.min(innerWidth, box.right);
  function show(text) {
    if (text) root.prepend(el('div', 'tips-bar', text));
    if (root.matches(':popover-open')) root.hidePopover();
    root.showPopover();
  }
  function open(name, where = null) {
    const ctx = get();
    layer = name;
    root.replaceChildren();
    if (name === '') {
      area = null;
      for (const [key, [label, at]] of Object.entries(TIPS)) {
        const r = shown(typeof at === 'function' ? at(ctx) : at)?.getBoundingClientRect();
        if (r) badge(key, label, r);
      }
      for (const [key, [label, sel]] of Object.entries(REGIONS)) {
        const r = shown(sel)?.getBoundingClientRect();
        if (r) badge(key, label, { left: r.left + r.width / 2 - 10, top: r.top + 14 });
      }
      return show('Key tips: press a key · F fields, W work area, B question bar, P side pane: then everything in them · Esc or Alt leaves');
    }
    if (name === 'region') {
      area = where;
      const box = area.getBoundingClientRect();
      const all = [...area.querySelectorAll(PRESSABLE)].filter((x) => !x.disabled && x.checkVisibility() && onScreen(x.getBoundingClientRect(), box));
      items = all.slice(0, LIST_KEYS.length);
      items.forEach((x, i) => badge(LIST_KEYS[i], x.getAttribute('aria-label') || x.textContent.trim().slice(0, 60), x.getBoundingClientRect()));
      const label = area.matches('dialog') ? 'Sheet' : area.matches('[popover]') ? 'Menu' : Object.values(REGIONS).find(([, sel]) => area.matches(sel))?.[0] || 'Here';
      return show(`${label}: press a key${all.length > items.length ? ` (the first ${items.length} of ${all.length}: scroll for the rest)` : ''} · Esc back`);
    }
    area = null;
    items = LISTS[name](ctx).slice(0, LIST_KEYS.length);
    const box = el('div', 'tips-list');
    box.append(el('div', 'tips-head', `${Object.values(TIPS).find((t) => t[2] === name)[0]}: press a key · Esc back`));
    items.forEach(([label, , here], i) => {
      const row = el('button', 'tips-row', '');
      row.type = 'button';
      if (here) row.setAttribute('aria-current', 'true');
      row.append(el('kbd', '', LIST_KEYS[i].toUpperCase()), el('span', '', label));
      row.onclick = () => { close(); items[i][1](get()); };
      box.append(row);
    });
    root.append(box);
    show('');
  }
  const region = (key) => { const at = shown(REGIONS[key][1]); return at ? open('region', at) : null; };
  // After a press: what it opened (a menu, the sheet) gets badges; a field or section it unfolded gets them again.
  function after(pressed, from) {
    setTimeout(() => {
      const next = [...document.querySelectorAll(OPENED)].at(-1);
      if (next && next !== from) return open('region', next);
      if (pressed.matches('summary, [aria-expanded]') && from?.isConnected) open('region', from);
    }, 80);
  }
  function key(k) {
    const ctx = get(), got = resolveTip(layer === 'region' ? 'region' : layer, k, items.length);
    if (!got) return;
    if (got.item != null) {
      const pick = items[got.item], from = area;
      close();
      if (pick.nodeType === 1) { // a region's item is an element; a list's is [label, pick, here]
        if (pick.matches(TYPED)) { pick.focus(); try { if (pick.tagName === 'SELECT') pick.showPicker(); } catch { /* focus is enough */ } return; }
        pick.click();
        return after(pick, from);
      }
      return pick[1](get());
    }
    if (got.region) return region(got.region);
    if (got.list) {
      if (LISTS[got.list](ctx).length) return open(got.list);
      close();
      const c = shown(TIPS[k][1]);
      c?.focus();
      try { c?.showPicker(); } catch { /* focus is enough */ }
      return;
    }
    close();
    TIPS[k][2](ctx);
  }
  // A tap of Alt opens an open sheet or menu; else, while typing in a box (after /), the part of the screen it is in; else the first layer.
  function tap() {
    const opened = [...document.querySelectorAll(OPENED)].at(-1), at = document.activeElement;
    if (opened) return open('region', opened);
    const part = at?.matches(TYPED) && !at.closest('#side-term') && Object.keys(REGIONS).find((k) => at.closest(REGIONS[k][1]));
    return part ? region(part) : open('');
  }
  const noChord = (e) => e.target.closest?.('#side-term') || document.querySelector('dialog[open]');
  addEventListener('keydown', (e) => {
    if (layer !== null) {
      e.preventDefault();
      e.stopPropagation();
      armed = e.key === 'Alt' && !e.repeat; // a second tap of Alt leaves
      // Esc goes back a layer; from a sheet or menu it leaves, since the screen behind it cannot be used while it is open.
      if (e.key === 'Escape') return layer && !area?.matches(OPENED) ? open('') : close();
      if (e.key !== 'Alt') key(codeKey(e.code) ?? e.key.toLowerCase());
      return;
    }
    // A lone tap works everywhere, the terminal too (the way out of it); Alt held with a key does not reach into the terminal.
    if (e.key === 'Alt') { armed = !e.repeat && !e.ctrlKey && !e.metaKey && !e.shiftKey; return; }
    armed = false;
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing || noChord(e)) return;
    const k = codeKey(e.code);
    if (!TIPS[k] && !REGIONS[k]) return;
    e.preventDefault(); // Alt with a key is the same as Alt, then the key
    open('');
    key(k);
  }, true);
  addEventListener('keyup', (e) => {
    if (e.key !== 'Alt') return;
    const tapped = armed;
    armed = false;
    if (!tapped) return;
    e.preventDefault(); // a lone Alt must not open the browser's menu bar
    if (layer !== null) close(); else tap();
  }, true);
  addEventListener('pointerdown', (e) => { armed = false; if (layer !== null && !e.target.closest('.tips-list')) close(); }, true);
  for (const ev of ['blur', 'resize']) addEventListener(ev, () => { armed = false; if (layer !== null) close(); });
  // Badges follow a scroll: the layer is drawn again where things now are.
  let redraw = 0;
  addEventListener('scroll', () => { if ((layer === '' || layer === 'region') && !redraw) redraw = requestAnimationFrame(() => { redraw = 0; if (layer === '') open(''); else if (layer === 'region' && area?.isConnected) open('region', area); }); }, true);
}

export function initKeys(get) {
  initTips(get);
  document.getElementById('skip').addEventListener('click', toResults);
  addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (e.target.closest?.('input, select, textarea, [contenteditable], .side, [popover]') || document.querySelector('dialog[open]')) return;
    const n = Number(e.key), tabs = document.querySelectorAll('#results [role="tab"]');
    const run = KEYS[e.key] || (n >= 1 && n <= tabs.length && (() => tabs[n - 1].click()));
    if (!run) return;
    e.preventDefault();
    run(get());
  });
}
