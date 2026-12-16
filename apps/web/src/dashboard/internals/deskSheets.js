// CVL-942 — "AI at work", worksheets (owner, 16 Nov: "include new worksheet"; tabs of desks, like sheets in a
// spreadsheet). Each worksheet holds its own desk (internals/desk.js); the first is the desk as it was, named Overview.
// Pure: the room keeps these in state and saves them in this browser (deskStore.js), so a load trusts nothing it reads.
import { DESK } from '../../../../../packages/db/src/owner-words';
import { deskStart } from './desk';

/** @typedef {{ order: string[], off: string[], full: string | null, size: Record<string, { w?: string, h?: string }>, added?: string[] }} Desk */
/** @typedef {{ v: number, active: string, sheets: { id: string, name: string, desk: Desk }[] }} Sheets */
/** @typedef {{ id: string, name?: string, panes?: string[] }} SheetAsk */
/** @typedef {{ sheet: { id: string, name: string, desk: Desk }, index: number }} Closed */

const MAX_NAME = 40;
const W = ['half', 'full'];
const H = ['normal', 'tall'];

const clean = (name) => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
const blank = (panes) => ({ order: [...panes], off: [], full: null, size: {} });
const same = (a, b) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

/** "Worksheet N", N the first number from 2 no tab already carries. */
function numbered(s) {
  const taken = new Set(s.sheets.map((x) => x.name));
  for (let n = 2; ; n++) {
    const name = DESK.sheet.numbered.replace('{n}', String(n));
    if (!taken.has(name)) return name;
  }
}

/** @returns {Sheets} */
export const sheetsStart = () => ({ v: 1, active: 'overview', sheets: [{ id: 'overview', name: DESK.sheet.overview, desk: deskStart() }] });

/** A new worksheet, last and open, holding only `panes`. @param {Sheets} s @param {SheetAsk} ask @returns {Sheets} */
export function sheetAdd(s, { id, name, panes = [] }) {
  return { ...s, active: id, sheets: [...s.sheets, { id, name: clean(name) || numbered(s), desk: blank(panes) }] };
}

/**
 * The worksheet the AI asks for: panes this build does not know are dropped; a name already on a tab (any case) opens
 * that tab and puts on it only the panes it lacks, so asking twice never makes a second tab.
 */
/** @param {Sheets} s @param {SheetAsk} ask @param {readonly string[]} known @returns {Sheets} */
export function sheetOpenFor(s, { id, name, panes = [] }, known) {
  const ok = [...new Set(panes)].filter((p) => known.includes(p));
  const wanted = clean(name);
  const there = wanted ? s.sheets.find((x) => same(x.name, wanted)) : null;
  if (!there) return sheetAdd(s, { id, name: wanted, panes: ok });
  const opened = sheetChange(s, there.id, (d) => ok.reduce((acc, p) => (
    acc.order.includes(p) ? { ...acc, off: acc.off.filter((q) => q !== p) } : { ...acc, order: [...acc.order, p] }
  ), d));
  return { ...opened, active: there.id };
}

/** @type {(s: Sheets, id: string) => Sheets} */
export const sheetSelect = (s, id) => (s.sheets.some((x) => x.id === id) ? { ...s, active: id } : s);

/** @param {Sheets} s @param {string} id @param {string} name @returns {Sheets} */
export function sheetRename(s, id, name) {
  const c = clean(name);
  return c ? { ...s, sheets: s.sheets.map((x) => (x.id === id ? { ...x, name: c } : x)) } : s;
}

/** Closes `id`; its neighbour opens. The last worksheet never closes. `closed` is what Undo puts back. */
/** @param {Sheets} s @param {string} id @returns {{ sheets: Sheets, closed: Closed | null }} */
export function sheetClose(s, id) {
  const index = s.sheets.findIndex((x) => x.id === id);
  if (index < 0 || s.sheets.length < 2) return { sheets: s, closed: null };
  const rest = s.sheets.filter((x) => x.id !== id);
  const active = s.active === id ? (rest[index] ?? rest[index - 1]).id : s.active;
  return { sheets: { ...s, active, sheets: rest }, closed: { sheet: s.sheets[index], index } };
}

/** @param {Sheets} s @param {Closed | null} closed @returns {Sheets} */
export function sheetRestore(s, closed) {
  if (!closed || s.sheets.some((x) => x.id === closed.sheet.id)) return s;
  const sheets = [...s.sheets];
  sheets.splice(Math.min(closed.index, sheets.length), 0, closed.sheet);
  return { ...s, active: closed.sheet.id, sheets };
}

/** @type {(s: Sheets, id?: string) => Desk} */
export const sheetDesk = (s, id = s.active) => (s.sheets.find((x) => x.id === id) ?? s.sheets[0]).desk;

/** @type {(s: Sheets, id: string, fn: (d: Desk) => Desk) => Sheets} */
export const sheetChange = (s, id, fn) => ({ ...s, sheets: s.sheets.map((x) => (x.id === id ? { ...x, desk: fn(x.desk) } : x)) });

/** A saved desk, kept to what this build knows. */
function deskOf(d, known) {
  const order = [...new Set((Array.isArray(d.order) ? d.order : []).filter((p) => typeof p === 'string' && known.includes(p)))];
  const off = (Array.isArray(d.off) ? d.off : []).filter((p) => order.includes(p));
  const size = {};
  for (const [p, v] of Object.entries(d.size && typeof d.size === 'object' ? d.size : {})) {
    if (!order.includes(p) || !v || typeof v !== 'object') continue;
    const one = { ...(W.includes(v.w) ? { w: v.w } : {}), ...(H.includes(v.h) ? { h: v.h } : {}) };
    if (Object.keys(one).length) size[p] = one;
  }
  // what Convertlyft put on (owner, 17 Nov): kept to panes still showing
  const added = Array.isArray(d.added) ? { added: [...new Set(d.added.filter((p) => order.includes(p) && !off.includes(p)))] } : {};
  return { order, off: [...new Set(off)], full: order.includes(d.full) && !off.includes(d.full) ? d.full : null, size, ...added };
}

/** What this browser saved, or a fresh start when nothing usable is there (none, broken, another version). */
/** @param {string | null} raw @param {readonly string[]} known @returns {Sheets} */
export function sheetsLoad(raw, known) {
  let s;
  try { s = JSON.parse(raw ?? ''); } catch { return sheetsStart(); }
  if (!s || s.v !== 1 || !Array.isArray(s.sheets) || !s.sheets.length) return sheetsStart();
  const ids = new Set();
  const sheets = [];
  for (const x of s.sheets) {
    if (!x || typeof x.id !== 'string' || ids.has(x.id) || typeof x.name !== 'string' || !x.desk || typeof x.desk !== 'object') return sheetsStart();
    ids.add(x.id);
    const desk = deskOf(x.desk, known);
    // Persona round 2 (17 Nov): an Overview saved before This week existed gets it, in the third place.
    if (x.id === 'overview' && known.includes('plan') && !desk.order.includes('plan')) desk.order.splice(Math.min(2, desk.order.length), 0, 'plan');
    sheets.push({ id: x.id, name: clean(x.name) || DESK.sheet.overview, desk });
  }
  return { v: 1, active: ids.has(s.active) ? s.active : sheets[0].id, sheets };
}

/** @type {(s: Sheets) => string} */
export const sheetsSave = (s) => JSON.stringify(s);
