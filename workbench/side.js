// The side pane beside the workbench: Ask, the live terminal and the notebook.
// It can be resized by its left edge, and the terminal can move to its own
// window ("Own window"); the session behind it is the same either way.
import { mountTermPane, termMode } from './term-view.js';
import { initAsk } from './ask-view.js';
import { initNotebook, refreshNotes } from './notebook.js';
import { initEdits, refreshEdits } from './edits-view.js';

const root = document.documentElement, side = document.getElementById('side');
const panes = { ask: document.getElementById('side-ask'), term: document.getElementById('side-term'), notes: document.getElementById('side-notes'), edits: document.getElementById('side-edits') };
let tab = null, unmount = null, askPane = null;
const remember = (k, v) => { try { localStorage.setItem(k, v); } catch { /* not kept: fine */ } };
const recall = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

function show(next) {
  if ((next === 'term' || next === 'edits') && document.documentElement.dataset.client) next = 'notes'; // CVL-994 A2: no terminal (B6: no edits) in client view
  if (next === tab) return;
  tab = next;
  side.hidden = !tab;
  root.classList.toggle('side-on', !!tab);
  remember('wb-side', tab || '');
  for (const [k, el] of Object.entries(panes)) el.hidden = k !== tab;
  for (const b of document.querySelectorAll('[data-side]')) b.setAttribute('aria-pressed', String(b.dataset.side === tab));
  if (tab === 'term' && !unmount) unmount = mountTermPane(panes.term);
  if (tab === 'ask') (askPane ||= initAsk(panes.ask)).focus(); // kept while the page is open: the conversation survives switching tabs
  document.getElementById('side-pop').hidden = tab !== 'term';
  if (tab !== 'term' && unmount) { unmount(); unmount = null; } // detach only: the session keeps running
  if (tab === 'notes') refreshNotes();
  if (tab === 'edits') refreshEdits();
  dispatchEvent(new Event('resize'));
}

export function initSide(getCtx) {
  initNotebook(panes.notes, getCtx);
  initEdits(panes.edits, getCtx);
  for (const b of document.querySelectorAll('[data-side]')) b.addEventListener('click', () => show(tab === b.dataset.side && b.closest('.appbar') ? null : b.dataset.side));
  document.getElementById('side-x').addEventListener('click', () => show(null));
  document.getElementById('side-pop').addEventListener('click', () => {
    window.open(`term.html?mode=${termMode() || 'shell'}`, 'wb-terminal', 'popup,width=960,height=720');
    show('notes');
  });
  const width = Number(recall('wb-side-w'));
  if (width) root.style.setProperty('--side-w', `${width}px`);
  const grip = document.getElementById('side-grip');
  grip.addEventListener('pointerdown', (e) => {
    grip.setPointerCapture(e.pointerId);
    const move = (ev) => root.style.setProperty('--side-w', `${Math.round(Math.min(innerWidth - 480, Math.max(360, innerWidth - ev.clientX)))}px`);
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', () => { grip.removeEventListener('pointermove', move); remember('wb-side-w', parseInt(getComputedStyle(root).getPropertyValue('--side-w'), 10)); dispatchEvent(new Event('resize')); }, { once: true });
  });
  const was = recall('wb-side');
  if (panes[was]) show(was);
}

/** CVL-994 A2: client view turned on: a terminal pane open now goes to the Notebook. */
export const leaveTerm = () => { if (tab === 'term' || tab === 'edits') show('notes'); };

export const notesChanged = () => { if (tab === 'notes') refreshNotes(); };

/** Open Ask from elsewhere (the Notebook): a question to finish, or a saved chat to continue. */
export function openAsk(opts) {
  show('ask');
  askPane.open(opts);
}
