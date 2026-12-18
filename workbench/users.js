// The users sheet: the people behind a number. The local program runs the same
// question with the row's cuts added and no grouping. The sheet prints whether
// the list count equals the number that was clicked, and opens any user into
// what they actually did. It works the same on sample and on live data.
import { fitTables, h, icon, num } from './dom.js';
import { DIM } from './defs.js';
import { rangeText, toHash } from './state.js';
import * as F from './format.js';

// `expanded` holds every user whose story is open, in the order they were opened, so two can be read one above the other.
// `order` sorts the rows already loaded by one column; null keeps the list's own order, latest first.
let signature = '', expanded = new Set(), extra = [], moreBusy = false, lastCtx = null, order = null;
const stories = new Map(); // user id -> their story, 'loading', or { error }
const latest = () => [...expanded].at(-1) || null; // the user the address and the terminal follow

export function initSheet(onClose) {
  const dlg = document.getElementById('sheet');
  dlg.addEventListener('close', onClose);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // a click on the veil
  // With a story open, Escape folds the stories away first; the next Escape closes the sheet.
  dlg.addEventListener('cancel', (e) => {
    if (!expanded.size || !e.cancelable) return;
    e.preventDefault();
    const last = latest();
    expanded.clear();
    lastCtx.act.user(null);
    again();
    document.querySelector(`[data-fid="user:${CSS.escape(last)}"]`)?.focus();
  });
}

const again = () => renderSheet(lastCtx);
const short = (id) => (id.length > 20 ? `${id.slice(0, 8)}…` : id);
// The columns the loaded rows can be sorted by, with the words for each way round.
const SORTS = { last: ['Last seen', 'latest first', 'earliest first'], visits: ['Visits', 'most first', 'fewest first'], events: ['Events', 'most first', 'fewest first'] };

/** Copies the terminal command that prints this user's story, and says so on the button itself (a toast sits under the sheet). */
async function copyCommand(btn, id) {
  const say = (text) => { btn.textContent = text; clearTimeout(btn.t); btn.t = setTimeout(() => { btn.textContent = 'Copy wb user'; }, 2600); };
  try { await navigator.clipboard.writeText(`wb user ${id}`); say('Copied. Paste it in the terminal.'); }
  catch { say('Select the ID and copy it by hand.'); }
}

export function renderSheet(ctx) {
  lastCtx = ctx;
  const { state: st, model, ui, ask, act } = ctx;
  const dlg = document.getElementById('sheet');
  if (!st.open) { if (dlg.open) dlg.close(); return; }
  // The answer for this number is still on its way: open at once and say what is being read.
  if (!model?.drill || ui.loading) {
    if (!dlg.open) {
      document.getElementById('sheet-body').replaceChildren(h('div', { class: 'sheet-wait' },
        h('h2', { id: 'sheet-title' }, st.open.n != null ? ['Reading the ', num(F.int(st.open.n)), ' users behind this number…'] : 'Reading the users behind this number…'),
        h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Close the users', onclick: () => dlg.close() }, icon('x'))));
      dlg.showModal();
    }
    return;
  }

  const v = model.view; // the question the list really answers
  // The opened user is not part of the list's identity: opening one keeps the list as it is.
  const key = JSON.stringify([{ ...v.open, user: null }, v.range, v.to, v.filters, v.src, v.ws]);
  const fetchStory = (id) => {
    if (!id || stories.has(id)) return;
    stories.set(id, 'loading');
    ask(`/api/user?id=${encodeURIComponent(id)}&question=${encodeURIComponent(toHash({ ...v, open: null }))}`)
      .then((s) => stories.set(id, s), (err) => stories.set(id, { error: err.message }))
      .then(() => { if (document.getElementById('sheet').open) again(); });
  };
  // A fresh list opens the user the question names (an exact link), or nobody.
  if (key !== signature) { signature = key; expanded = new Set(st.open.user ? [st.open.user] : []); extra = []; order = null; stories.clear(); fetchStory(st.open.user); }

  const d = model.drill, n = d.count, o = v.open, live = model.source === 'live';
  const rows = [...d.rows, ...extra];
  if (order) {
    const k = order.key, dir = order.dir === 'asc' ? 1 : -1;
    rows.sort((a, b) => (a[k] - b[k]) * dir || b.last - a.last);
  }
  const span = d.to - d.from;
  const zone = model.days?.zone; // a site's own day is 23 or 25 hours long when its clocks change
  const when = !o.t ? rangeText(v) : span <= 36e5 ? `Active ${F.hourFull(o.t[0], zone)}` : span <= 25 * 36e5 ? `Active ${F.dayFull(o.t[0], zone)}` : `Active ${F.dayShort(o.t[0], zone)} to ${F.dayShort(o.t[1] - 1, zone)}`;
  const cuts = [...v.filters, ...o.filters.filter((f) => !v.filters.some((g) => g.dim === f.dim && g.op === f.op && g.value === f.value))];
  const match = o.n == null ? null : o.n === n;
  const money = model.measures.includes('revenue');
  const cols = money ? 9 : 8;

  const openUser = (id) => {
    if (expanded.has(id)) expanded.delete(id); else { expanded.add(id); fetchStory(id); }
    act.user(latest()); // the address (sealed) and the terminal follow the user opened last
    again();
    document.querySelector(`[data-fid="user:${CSS.escape(id)}"]`)?.focus();
  };

  // What one user did, oldest first, with a line where each visit starts.
  const story = (id) => {
    const s = stories.get(id);
    if (s === 'loading') return h('p', { class: 'story-wait' }, live ? 'Reading what this user did from the database…' : 'Reading what this user did…');
    if (s.error) return h('p', { class: 'story-wait' }, `That did not load: ${s.error}`);
    let visit = -1;
    return [
      h('dl', { class: 'kv' }, s.facts.map(([k, v, figure]) => h('div', {}, h('dt', {}, k), v === s.id
        ? h('dd', { class: 'kv-id' }, h('span', { class: 'num' }, v), h('button', { class: 'linkbtn', type: 'button', onclick: (e) => copyCommand(e.currentTarget, s.id) }, 'Copy wb user'))
        : h('dd', { class: figure ? 'num' : '' }, typeof v === 'string' && v.startsWith('/') ? F.maskPath(v) : v)))), // CVL-994 A2: a landing page's token is masked
      // CVL-1001: the visits that have a recording, opened in this workbench's player (play.html) when it holds a storage key, else in the app's.
      s.recordings === 'read' && h('p', { class: 'story-rec' }, (() => {
        const rec = s.visits.filter((v) => v.recording);
        return rec.length ? ['Recorded visits: ', rec.map((v, i) => [i ? ', ' : '', h('a', { href: v.recording, target: '_blank', rel: 'noopener' }, `visit ${v.n} (${v.device || 'device unknown'})`)])]
          : 'None of these visits was recorded.';
      })()),
      h('h3', { class: 'story-head' }, 'What they did in the period', h('span', {}, num(s.events.length), s.events.length === 1 ? ' event' : ' events', s.more ? ` shown of ${num(s.events_total)}` : '')),
      h('ol', { class: 'story' }, s.events.flatMap((ev) => {
        const out = [];
        if (ev.visit !== visit) {
          visit = ev.visit;
          out.push(h('li', { class: 'story-visit' }, h('span', {}, 'Visit ', num(ev.visit), ev.label ? ` · ${ev.label}` : '')));
        }
        out.push(h('li', { class: `story-event ${ev.tone}` }, num(F.stamp(ev.ts, ui.zone)), h('span', { class: 'story-type' }, ev.type), h('span', { class: 'story-path' }, F.maskPath(ev.path)), ev.value && num(ev.value)));
        return out;
      })),
    ];
  };

  const age = (r) => (r.is_new ? 'New' : 'Seen before');
  const body = rows.flatMap((r) => [
    h('tr', { class: expanded.has(r.id) ? 'is-open' : '' },
      h('td', {}, h('button', { class: 'vrow', type: 'button', 'aria-expanded': expanded.has(r.id), title: r.id, dataset: { fid: `user:${r.id}` }, onclick: () => openUser(r.id) }, icon('chev'), h('span', { class: 'num' }, short(r.id)))),
      h('td', { class: 'steps' },
        h('span', { class: r.step === 'Converted' ? 'out win' : /^(Looked only|Not converted)$/.test(r.step) ? 'faint' : '' }, r.step),
        r.error && h('span', { class: 'out broken' }, 'Error'),
        // A muted line under the outcome: new or seen before, and the page they landed on first.
        // Beside a terminal (a narrow sheet) the device and place columns fold into it too.
        h('span', { class: 'sub', title: F.maskPath(r.landing) }, h('span', { class: 'fold' }, `${r.device} · ${r.place} · `), `${age(r)} · landed on ${F.maskPath(r.landing)}`)),
      h('td', { class: 'num' }, F.stamp(r.last, ui.zone)),
      h('td', { class: 'r num' }, r.visits),
      h('td', { class: 'r num' }, F.int(r.events)),
      h('td', {}, F.valueLabel(r.first_channel, 'first_channel')),
      h('td', { class: 'wide' }, r.device),
      h('td', { class: 'wide' }, r.place),
      money && h('td', { class: 'r num' }, r.revenue || h('span', { class: 'faint' }, '–'))),
    // The inner block sticks to the sheet's left edge, so a wide table scrolled sideways never carries the details out of view.
    expanded.has(r.id) && h('tr', { class: 'detail' }, h('td', { colspan: cols }, h('div', { class: 'detail-in' }, story(r.id)))),
  ]);

  // A click on Last seen, Visits or Events sorts the rows loaded so far; a second click turns it round.
  const sortBy = (k) => {
    order = { key: k, dir: order?.key === k && order.dir === 'desc' ? 'asc' : 'desc' };
    again();
    document.querySelector(`[data-fid="usort:${k}"]`)?.focus();
  };
  const sorted = (k) => order?.key === k || (!order && k === 'last');
  const th = (k, cls = '') => h('th', { scope: 'col', class: cls, 'aria-sort': sorted(k) ? ((order?.dir || 'desc') === 'asc' ? 'ascending' : 'descending') : null },
    h('button', { class: 'sort', type: 'button', dataset: { fid: `usort:${k}` }, onclick: () => sortBy(k) }, SORTS[k][0], icon('sort')));
  const told = !order ? 'latest first' : `${rows.length < n ? `the ${F.int(rows.length)} loaded ` : ''}sorted by ${SORTS[order.key][0].toLowerCase()}, ${SORTS[order.key][order.dir === 'asc' ? 2 : 1]}`;

  const more = async () => {
    moreBusy = true; again();
    try {
      const next = await ask(`/api/model?question=${encodeURIComponent(model.question)}&offset=${rows.length}`);
      extra = [...extra, ...next.drill.rows];
    } catch { /* the button stays; a second press tries again */ }
    moreBusy = false; again();
    document.querySelector('[data-fid="more-users"]')?.focus();
  };

  const head = h('header', { class: 'sheet-head' },
    h('div', { class: 'sheet-top' },
      h('h2', { id: 'sheet-title' }, num(F.int(n)), n === 1 ? ' user' : ' users'),
      h('span', { class: `pill-sample${live ? ' is-live' : ''}` }, live ? 'Live data' : 'Sample data'),
      h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Close the users', onclick: () => dlg.close() }, icon('x'))),
    h('ul', { class: 'sheet-q', 'aria-label': 'The question these users answer' },
      live && h('li', { class: 'tag' }, 'Site', h('b', {}, model.site.name)),
      h('li', { class: 'tag' }, when),
      o.who === 'converted' && h('li', { class: 'tag' }, h('b', {}, 'Converted users only')),
      cuts.map((f) => h('li', { class: 'tag' }, `${DIM[f.dim].label} ${f.op === 'is' ? 'is' : 'is not'}`, h('b', {}, F.valueLabel(f.value, f.dim))))),
    // The receipt: the list was counted again and compared with the number that was clicked.
    match != null && h('p', { class: `proof${match ? '' : ' is-off'}` }, match && icon('check'),
      h('span', {}, match ? ['List count ', num(F.int(n)), ' equals the number you clicked'] : ['List count ', num(F.int(n)), ' differs from the number in the link, ', num(F.int(o.n))])));

  document.getElementById('sheet-body').replaceChildren(
    head,
    n === 0
      ? h('div', { class: 'empty' }, h('h3', {}, 'No users behind this number'), h('p', {}, 'The question changed since the link was made. Close this and click a number again.'))
      : h('div', { class: 'tscroll' }, h('table', { class: 'vtable' },
        h('thead', {}, h('tr', {},
          h('th', { scope: 'col' }, 'User'), h('th', { scope: 'col' }, live ? 'Outcome' : 'Furthest step'), th('last'),
          th('visits', 'r'), th('events', 'r'),
          h('th', { scope: 'col' }, 'First channel'), h('th', { scope: 'col', class: 'wide' }, 'Device'), h('th', { scope: 'col', class: 'wide' }, 'Place'),
          money && h('th', { scope: 'col', class: 'r' }, 'Revenue'))),
        h('tbody', {}, body))),
    n > 0 && h('div', { class: 'table-foot' },
      h('span', {}, 'Showing ', num(F.int(rows.length)), ' of ', num(F.int(n)), `, ${told}. Open users to read what they did, one above the other. Times in ${ui.zone}.`),
      rows.length < n && h('button', { class: 'linkbtn', type: 'button', disabled: moreBusy, dataset: { fid: 'more-users' }, onclick: more }, moreBusy ? 'Reading more…' : ['Show ', num(Math.min(50, n - rows.length)), ' more'])),
  );
  if (!dlg.open) dlg.showModal();
  dlg.style.setProperty('--sheet-h', `${head.offsetHeight}px`); // where the table header sticks
  fitTables();
}
