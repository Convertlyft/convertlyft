// The notebook in the side pane: save the analysis on screen with a note, write
// free notes, mark progress, and reopen any saved question. The terminal reads and
// writes the same list (wb notes, wb save), and each change reaches every window.
import { h, num } from './dom.js';
import { describe, toHash } from './state.js';
import * as F from './format.js';
import { COMMON_EVENTS, MAX_STEPS, MIN_STEPS, parseStep, stepLabel } from './funnel.js';
import { render } from './md.js';
import { sessionIn } from './ask-view.js';
import { openAsk } from './side.js';
import { currentProject, join, projectName, projectsOf, setCurrentProject, split } from './project.js';

const STATUS = [['open', 'Open'], ['done', 'Done'], ['acted', 'Acted on']];
let box = null, get = null, data = { store: null, notes: [] }, form = null, problem = null;
// Projects: folders for entries (project.js). An empty one, and which ones are folded shut, are kept in this browser
// until an entry is saved into it; the entries themselves carry their project in the notebook.
const recall = (k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch { return []; } };
const remember = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* not kept: fine */ } };
const emptyProjects = () => recall('wb-nb-projects').map(projectName).filter(Boolean);
const projects = () => [...new Set([...projectsOf(data.notes), ...emptyProjects()])].sort((a, b) => a.localeCompare(b));
let naming = null; // the project being named: '' for a new one, or the name of the one being renamed
const runs = new Map(); // what a funnel gave when last run here: note id (or 'form') -> result, 'running' or { error }

export function initNotebook(el, getCtx) { box = el; get = getCtx; }

/** Redraw for a new answer on screen, unless someone is writing in the notebook. */
export const redrawNotes = () => { if (box && !form && !box.contains(document.activeElement)) draw(); };

export async function refreshNotes() {
  try { const r = await fetch('/api/notes'); data = await r.json(); problem = null; } catch { problem = 'The notebook did not load.'; }
  draw();
}

const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  .then(async (r) => { const b = await r.json(); if (!r.ok) throw new Error(b.error || 'Not saved.'); return b; });
const day = (t) => new Date(t).toISOString().slice(0, 10);
const siteName = (id) => (get().model?.sites || get().ui.sites || []).find((s) => s.id === id)?.name;

/** The question on screen, as a note to be saved. The notebook itself records its site, its dates and its totals. */
function onScreen() {
  // The question whose numbers are on screen: while a newer one is being read, that is still the last answer that landed.
  const { state, model } = get(), st = model?.view && !model.needsSite ? model.view : state;
  const title = `${st.src === 'live' ? siteName(st.ws) || 'Live' : 'Sample'} · ${describe(st)}`;
  return { kind: 'analysis', title, question: toHash({ ...st, open: null }) };
}

// A saved range is relative ("last 7 days"), so when its question is on screen again the days may have moved on.
function nowShown(n) {
  const { model } = get();
  if (!n.from_date || !model?.view || model.needsSite || toHash({ ...model.view, open: null }) !== n.question) return null;
  const from = day(model.from), to = day(model.to - 1);
  return from === n.from_date && to === n.to_date ? null : h('p', { class: 'nb-meta' }, 'On screen now: ', num(`${from} to ${to}`), '. The saved figures are for the saved days.');
}

async function save(fields) {
  try { await post('/api/notes', { ...fields, title: join(currentProject(), fields.title), created_by: 'owner' }); form = null; await refreshNotes(); }
  catch (err) { problem = err.message; draw(); }
}
async function change(id, patch) {
  try { await post('/api/notes/update', { id, ...patch }); await refreshNotes(); }
  catch (err) { problem = err.message; draw(); }
}

async function remove(n) {
  if (!confirm(`Delete "${split(n.title).name}"? This cannot be undone.`)) return;
  try { await post('/api/notes/delete', { id: n.id }); await refreshNotes(); }
  catch (err) { problem = err.message; draw(); }
}

// ---- projects ----
/** Rename an entry: the name people read changes, its project and its text stay. */
const rename = (n, name) => { const next = join(split(n.title).project, name); if (name.trim() && next !== n.title) change(n.id, { title: next }); };
const moveTo = (n, project) => change(n.id, { title: join(project, split(n.title).name) });

function addProject(name) {
  const p = projectName(name);
  naming = null;
  if (!p) return draw();
  if (!projects().includes(p)) remember('wb-nb-projects', [...emptyProjects(), p]);
  setCurrentProject(p);
  draw();
}

/** Rename a project: every entry in it is retitled, then the list is read again. */
async function renameProject(from, name) {
  const to = projectName(name);
  naming = null;
  if (!to || to === from) return draw();
  try {
    await Promise.all(data.notes.filter((n) => split(n.title).project === from).map((n) => post('/api/notes/update', { id: n.id, title: join(to, split(n.title).name) })));
    remember('wb-nb-projects', emptyProjects().map((p) => (p === from ? to : p)));
    if (currentProject() === from) setCurrentProject(to);
  } catch (err) { problem = err.message; }
  await refreshNotes();
}

function dropEmptyProject(name) {
  remember('wb-nb-projects', emptyProjects().filter((p) => p !== name));
  if (currentProject() === name) setCurrentProject(null);
  draw();
}

const nameForm = (value, label, onsave) => {
  const input = h('input', { class: 'nb-in', type: 'text', value, 'aria-label': label, placeholder: 'Project name', maxlength: 60 });
  queueMicrotask(() => input.focus());
  return h('form', { class: 'nb-row nb-name', onsubmit: (e) => { e.preventDefault(); onsave(input.value); } }, input,
    h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save'), h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => { naming = null; draw(); } }, 'Cancel'));
};

function folder(name, notes) {
  const shut = recall('wb-nb-shut');
  return h('details', { class: 'nb-proj', open: !shut.includes(name), ontoggle: (e) => remember('wb-nb-shut', e.target.open ? recall('wb-nb-shut').filter((p) => p !== name) : [...new Set([...recall('wb-nb-shut'), name])]) },
    h('summary', {}, h('span', { class: 'nb-proj-name' }, name), h('span', { class: 'nb-meta num' }, notes.length === 1 ? '1 entry' : `${notes.length} entries`)),
    naming === name ? nameForm(name, `New name for project ${name}`, (v) => renameProject(name, v)) : h('div', { class: 'nb-row nb-proj-acts' },
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => { naming = name; draw(); } }, 'Rename project'),
      // CVL-994 A6: the project as a client report, a page to print; totals only.
      notes.length && h('a', { class: 'btn btn-quiet', href: `/report?project=${encodeURIComponent(name)}`, target: '_blank', rel: 'noopener' }, 'Client report'),
      !notes.length && h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => dropEmptyProject(name) }, 'Remove empty project')),
    notes.length ? notes.map(item) : h('p', { class: 'faint nb-empty' }, 'Nothing in this project yet. Choose it under “Save new entries into”, or move an entry here.'));
}

// ---- funnels ----
// A funnel runs on the question on screen: its site, its days and its filters (funnel.js has the step rules).
async function runFunnel(key, steps) {
  runs.set(key, 'running'); draw();
  const q = new URLSearchParams({ question: onScreen().question });
  for (const s of steps) q.append('step', s);
  try {
    const r = await fetch(`/api/funnel?${q}`), b = await r.json();
    runs.set(key, r.ok ? b : { error: b.error || 'The funnel did not run.' });
  } catch { runs.set(key, { error: 'The workbench is not answering.' }); }
  draw();
}

function funnelResult(key) {
  const r = runs.get(key);
  if (!r) return null;
  if (r === 'running') return h('p', { class: 'nb-meta', role: 'status' }, 'Counting the funnel on the question on screen…');
  if (r.error) return h('p', { class: 'nb-warn', role: 'alert' }, r.error);
  const first = r.steps[0]?.users || 0, pct = (x) => (x == null ? '' : `${(x * 100).toFixed(1)}%`);
  return h('div', { class: 'fn-out' },
    h('p', { class: 'nb-meta' }, 'Of ', num(F.int(r.users)), ' users', r.site ? ` on ${r.site}` : r.source === 'sample' ? ' (sample data)' : '', ', ',
      num(`${F.dayIso(r.from, r.days?.zone)} to ${F.dayIso(r.to - 1, r.days?.zone)}`), ` ${r.days?.zone || 'UTC'}`, r.cached ? ' · kept from a moment ago' : ` · read in ${(r.ms / 1000).toFixed(1)} s`),
    h('ol', { class: 'fn-steps' }, r.steps.map((s, i) => h('li', { class: 'fn-step' },
      h('span', { class: 'fn-bar', style: `width:${first ? (s.users / first) * 100 : 0}%` }),
      h('span', { class: 'fn-name' }, `${i + 1}. ${s.label}`),
      h('span', { class: 'fn-n num' }, F.int(s.users)),
      h('span', { class: 'fn-rate num' }, i === 0 ? '' : i === 1 ? `${pct(s.ofPrevious)} of step 1` : `${pct(s.ofPrevious)} of step ${i} · ${pct(s.ofFirst)} of step 1`),
      // CVL-994 B4 (live): what the people who reached the step bought in the dates, per currency, never added across.
      s.revenue?.length > 0 && h('span', { class: 'fn-rev num' }, s.revenue.map((x) => `${F.money(x.amount, x.currency)} from ${F.int(x.orders)} orders, ${F.money(x.aov, x.currency)} average`).join(' · '))))),
    // CVL-1001: per step, the newest people who dropped there, and which have a recorded visit (this workbench's player, or the app's).
    r.recordings === 'read' && r.dropped.map((list, i) => {
      const rec = list.filter((x) => x.recorded > 0);
      return list.length > 0 && h('details', { class: 'fn-drop' },
        h('summary', {}, `Dropped before step ${i + 2}: the newest ${F.int(list.length)}, ${F.int(rec.length)} with a recording`),
        rec.length ? h('ul', {}, rec.map((x) => h('li', {}, h('a', { href: x.recording, target: '_blank', rel: 'noopener' }, `${x.id.slice(0, 8)}… recording`), h('span', { class: 'faint num' }, `  ${x.id}`))))
          : h('p', { class: 'faint' }, 'None of them has a recorded visit in these dates.'));
    }));
}

function funnelEditor() {
  const steps = form.steps;
  const title = h('input', { class: 'nb-in', type: 'text', value: form.title || '', 'aria-label': 'Funnel name', placeholder: 'Name, e.g. Home to purchase', maxlength: 200, oninput: (e) => { form.title = e.target.value; } });
  const rows = steps.map((text, i) => {
    const s = (() => { try { return parseStep(text); } catch { return { kind: text.startsWith('event:') ? 'event' : 'page', value: text.replace(/^(page|event):/, ''), prefix: false }; } })();
    const set = (kind, value) => { steps[i] = `${kind}:${value}`; };
    const kind = h('select', { class: 'ctl fn-kind', 'aria-label': `Step ${i + 1} kind`, onchange: (e) => { set(e.target.value, input.value); input.placeholder = e.target.value === 'event' ? 'add_to_cart' : '/checkout or /products/*'; input.setAttribute('list', e.target.value === 'event' ? 'fn-events' : ''); } },
      h('option', { value: 'page', selected: s.kind === 'page' }, 'Viewed page'), h('option', { value: 'event', selected: s.kind === 'event' }, 'Event'));
    const input = h('input', { class: 'nb-in fn-val', type: 'text', value: s.value + (s.prefix ? '*' : ''), 'aria-label': `Step ${i + 1}`, list: s.kind === 'event' ? 'fn-events' : '', placeholder: s.kind === 'event' ? 'add_to_cart' : '/checkout or /products/*', oninput: (e) => set(kind.value, e.target.value.trim()) });
    return h('li', { class: 'fn-edit' }, kind, input,
      steps.length > MIN_STEPS && h('button', { class: 'iconbtn', type: 'button', 'aria-label': `Remove step ${i + 1}`, onclick: () => { steps.splice(i, 1); draw(); } }, '×'));
  });
  return h('form', { class: 'nb-form', onsubmit: (e) => { e.preventDefault(); runFunnel('form', steps); } },
    h('p', { class: 'faint' }, 'Users of the question on screen who did each step, in this order, each after the one before. Live funnels cover up to 28 days.'),
    title,
    h('ol', { class: 'fn-edits' }, rows),
    h('datalist', { id: 'fn-events' }, COMMON_EVENTS.map((k) => h('option', { value: k }))),
    h('div', { class: 'nb-row' },
      steps.length < MAX_STEPS && h('button', { class: 'btn', type: 'button', onclick: () => { steps.push('event:'); draw(); } }, 'Add step'),
      h('button', { class: 'btn btn-primary', type: 'submit' }, 'Run'),
      h('button', { class: 'btn', type: 'button', onclick: () => save({ kind: 'funnel', title: (form.title || '').trim() || steps.map((x) => x.replace(/^(page|event):/, '')).join(' → ').slice(0, 200), steps: [...steps], question: onScreen().question }) }, 'Save funnel'),
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => { form = null; runs.delete('form'); draw(); } }, 'Cancel')),
    funnelResult('form'));
}

function editor() {
  if (form.kind === 'funnel') return funnelEditor();
  const title = h('input', { class: 'nb-in', type: 'text', value: form.title || '', 'aria-label': 'Title', maxlength: 200 });
  const body = h('textarea', { class: 'nb-in', rows: 4, 'aria-label': 'Note', placeholder: 'What did we find? Why does it matter?' });
  const next = h('input', { class: 'nb-in', type: 'text', 'aria-label': 'Next step', placeholder: 'Next step (optional)', maxlength: 2000 });
  return h('form', { class: 'nb-form', onsubmit: (e) => { e.preventDefault(); save({ ...form, title: title.value.trim(), body: body.value || null, next_step: next.value || null }); } },
    form.kind === 'analysis' && h('p', { class: 'faint' }, 'Saves the question on screen, its dates and its totals.'),
    title, body, next,
    h('div', { class: 'nb-row' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save'), h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => { form = null; draw(); } }, 'Cancel')));
}

// Bodies written by Ask (tables, charts, a saved chat) are shown as a page; the text stays editable under "Edit text".
const formatted = (body) => /\n\|.*\|\s*\n\s*\|?\s*:?-{2,}|```chart|\*\*You:\*\*/.test(`\n${body || ''}`);
function askAbout(n) {
  const resume = sessionIn(n.body);
  if (n.question && !resume) location.hash = n.question;
  openAsk(resume ? { resume, title: split(n.title).name } : { text: `About my notebook entry “${split(n.title).name}”: ` });
}

function item(n) {
  const site = n.site_id && siteName(n.site_id);
  const t = n.totals, { project, name } = split(n.title);
  const keep = (key) => (e) => { const v = e.target.value || null; if (v !== n[key]) change(n.id, { [key]: v }); };
  return h('article', { class: `nb-item is-${n.status}` },
    h('div', { class: 'nb-row' },
      h('input', { class: 'nb-in nb-title', type: 'text', value: name, 'aria-label': `Name of ${name}`, title: 'Rename: type a new name and press Enter', maxlength: 200, onchange: (e) => rename(n, e.target.value), onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } }),
      h('select', { class: 'ctl nb-status', 'aria-label': `Status of ${name}`, onchange: (e) => change(n.id, { status: e.target.value }) },
        STATUS.map(([v, l]) => h('option', { value: v, selected: v === n.status }, l)))),
    h('p', { class: 'nb-meta' }, n.kind === 'analysis' ? 'Analysis' : n.kind === 'funnel' ? 'Funnel' : 'Note', ' · ', num(F.stamp(Date.parse(n.updated_at), 'UTC')), ' UTC',
      n.created_by === 'claude' ? ' · by Claude' : '', site ? ` · ${site}` : '', n.from_date ? [' · ', num(`${n.from_date} to ${n.to_date}`)] : ''),
    t && h('p', { class: 'nb-meta' }, 'When saved: ', num(F.int(t.users)), ' users, ', num(F.int(t.converted)), ' converted', t.rate != null ? [' (', num(F.pct(t.rate)), ')'] : ''),
    nowShown(n),
    n.kind === 'funnel' && n.steps && h('ol', { class: 'fn-list' }, n.steps.map((t) => h('li', {}, (() => { try { return stepLabel(parseStep(t)); } catch { return t; } })()))),
    n.kind === 'funnel' && n.steps && h('div', { class: 'nb-row' }, h('button', { class: 'btn', type: 'button', onclick: () => runFunnel(n.id, n.steps) }, 'Run on the question on screen')),
    n.kind === 'funnel' && funnelResult(n.id),
    formatted(n.body) && h('div', { class: 'nb-md ask-text' }, ...render(n.body)),
    formatted(n.body)
      ? h('details', { class: 'nb-edit' }, h('summary', {}, 'Edit text'), h('textarea', { class: 'nb-in', rows: 6, 'aria-label': `Note on ${name}`, onchange: keep('body') }, n.body))
      : h('textarea', { class: 'nb-in', rows: 3, 'aria-label': `Note on ${name}`, placeholder: 'Add a note', onchange: keep('body') }, n.body || ''),
    h('input', { class: 'nb-in', type: 'text', 'aria-label': `Next step for ${name}`, placeholder: 'Next step', value: n.next_step || '', onchange: keep('next_step') }),
    h('div', { class: 'nb-row' },
      n.question && h('button', { class: 'btn', type: 'button', onclick: () => { location.hash = n.question; } }, 'Open this question'),
      h('button', { class: 'btn', type: 'button', onclick: () => askAbout(n) }, sessionIn(n.body) ? 'Continue this chat' : 'Ask about this'),
      h('button', { class: 'btn btn-quiet nb-delete', type: 'button', 'aria-label': `Delete ${name}`, onclick: () => remove(n) }, 'Delete'),
      h('span', { class: 'spacer' }),
      h('label', { class: 'nb-move' }, h('span', {}, 'Project'),
        h('select', { class: 'ctl', 'aria-label': `Project of ${name}`, onchange: (e) => moveTo(n, e.target.value || null) },
          h('option', { value: '', selected: !project }, 'None'), projects().map((p) => h('option', { value: p, selected: p === project }, p))))));
}

function draw() {
  if (!box) return;
  const memory = data.store === 'memory', all = projects(), into = all.includes(currentProject()) ? currentProject() : null;
  const loose = data.notes.filter((n) => !split(n.title).project);
  box.replaceChildren(...[
    h('div', { class: 'nb-head' },
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { form = onScreen(); draw(); } }, 'Save this analysis'),
      h('button', { class: 'btn', type: 'button', onclick: () => { form = { kind: 'note', title: '' }; draw(); } }, 'New note'),
      h('button', { class: 'btn', type: 'button', onclick: () => { form = { kind: 'funnel', title: '', steps: ['event:add_to_cart', 'event:checkout_start', 'event:purchase'] }; runs.delete('form'); draw(); } }, 'New funnel'),
      h('button', { class: 'btn', type: 'button', onclick: () => { naming = ''; draw(); } }, 'New project')),
    naming === '' && nameForm('', 'Name of the new project', addProject),
    all.length > 0 && h('label', { class: 'nb-row nb-into' }, h('span', {}, 'Save new entries into'),
      h('select', { class: 'ctl', onchange: (e) => { setCurrentProject(e.target.value || null); } },
        h('option', { value: '', selected: !into }, 'No project'), all.map((p) => h('option', { value: p, selected: p === into }, p)))),
    memory && h('p', { class: 'nb-warn' }, 'Kept in memory until the notebook’s database table is approved and created. It is lost if the workbench restarts.'),
    problem && h('p', { class: 'nb-warn', role: 'alert' }, problem),
    form && editor(),
    all.map((p) => folder(p, data.notes.filter((n) => split(n.title).project === p))),
    all.length > 0 && loose.length > 0 && h('h3', { class: 'nb-loose' }, 'No project'),
    data.notes.length ? loose.map(item) : !all.length && h('p', { class: 'faint nb-empty' }, 'Nothing saved yet. Save the analysis on screen, or ask Claude in the terminal: wb save "title" "note".'),
  ].flat().filter(Boolean));
}
