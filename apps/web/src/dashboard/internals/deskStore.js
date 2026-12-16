// CVL-942 — "AI at work": the worksheets are kept in this browser, per site (owner, 16 Nov: "This browser, for now").
// A private window or blocked site data refuses to keep them: they then last the visit, and nothing breaks.
import { sheetsLoad, sheetsSave, sheetsStart } from './deskSheets';

const key = (ws) => `cvl.desk.sheets.${ws}`;

// pu2-1 (17 Nov): each browser window keeps its own open worksheet (sessionStorage is one per window); the worksheets
// themselves are shared by every window of this browser.
const ACTIVE = (ws) => `cvl.desk.active.${ws}`;
const windowGet = (k) => { try { return window.sessionStorage.getItem(k); } catch { return null; } };
const windowSet = (k, v) => { try { window.sessionStorage.setItem(k, v); } catch { /* kept for the visit */ } };
/** `s` opened on this window's worksheet, when it still has it. */
export const onWindowSheet = (s, ws) => { const id = windowGet(ACTIVE(ws)); return id && s.sheets.some((x) => x.id === id) ? { ...s, active: id } : s; };
export const saveWindowSheet = (ws, id) => { if (ws) windowSet(ACTIVE(ws), id); };
/** ux3 major 3: this window's own id (kept for its reloads), so an answer is said stopped only where it ran. */
export function windowId() {
  let id = windowGet('cvl.desk.window');
  if (!id) { id = Math.random().toString(36).slice(2, 12); windowSet('cvl.desk.window', id); }
  return id;
}

export function loadSheets(ws, known) {
  try {
    return onWindowSheet(sheetsLoad(window.localStorage.getItem(key(ws)), known), ws);
  } catch {
    return sheetsStart();
  }
}

/** This browser's storage for the AI panel's width (react-resizable-panels), refusing quietly when it is blocked. */
export const safeStorage = {
  getItem: (k) => { try { return window.localStorage.getItem(k); } catch { return null; } },
  setItem: (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* kept for the visit */ } },
  removeItem: (k) => { try { window.localStorage.removeItem(k); } catch { /* nothing kept */ } },
};

/** Whether the AI panel is folded to its rail: one choice for the person, on every site. */
export const loadFolded = () => safeStorage.getItem('cvl.desk.ai.folded') === '1';
export const saveFolded = (on) => safeStorage.setItem('cvl.desk.ai.folded', on ? '1' : '0');

// Persona round 2 (ux-2, pu-3, sam-11): a reload wiped What they did and the pane threads. Kept per site, the last 80
// lines; a change's Undo (a function) is not kept, so a change from before the reload shows as done, without Undo.
const STREAM = (ws) => `cvl.desk.stream.${ws}`;
const THREADS = (ws) => `cvl.desk.threads.${ws}`;
const readJson = (k, fallback) => { try { const v = JSON.parse(safeStorage.getItem(k) ?? ''); return v ?? fallback; } catch { return fallback; } };
const plain = (x) => { const { undo: _undo, flying: _flying, ...rest } = x; return rest; };
// ux3 major 4: two windows answering at once each saved its list over the other's, and a reload lost an answer. Each
// window keeps its own list (sessionStorage, one per window); a new window starts from the list saved last.
const windowJson = (k) => { try { return JSON.parse(windowGet(k) ?? 'null'); } catch { return null; } };
export const loadStream = (ws) => { const v = windowJson(STREAM(ws)) ?? readJson(STREAM(ws), []); return Array.isArray(v) ? v.filter((x) => x && typeof x.key === 'string' && typeof x.kind === 'string') : []; };
export const saveStream = (ws, items) => { if (!ws) return; const json = JSON.stringify(items.slice(-80).map(plain)); windowSet(STREAM(ws), json); safeStorage.setItem(STREAM(ws), json); };
export const loadThreads = (ws) => { const v = readJson(THREADS(ws), {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
// pu2-2 / ui2-5 (17 Nov): the answer running and the questions waiting, so the desk can say next time what was cut short.
// rc4 M3: one record per window (two answering at once wrote over one record), under this window's id.
const ASKING = (ws) => `cvl.desk.asking.${ws}`;
const MINE = (ws) => `${ASKING(ws)}.${windowId()}`;
const askOf = (q) => (q && typeof q.text === 'string' ? { text: q.text, pane: typeof q.pane === 'string' ? q.pane : null } : null);
const askingOf = (v) => { const now = askOf(v); return now ? { ...now, waiting: (Array.isArray(v.waiting) ? v.waiting : []).map(askOf).filter(Boolean), window: typeof v.window === 'string' ? v.window : null, at: Number(v.at) || 0 } : null; };
export const saveAsking = (ws, v) => { if (!ws) return; if (v) safeStorage.setItem(MINE(ws), JSON.stringify(v)); else safeStorage.removeItem(MINE(ws)); };
/**
 * What a load says, each taken as it is said: this window's own answer cut short, and another window's that has gone
 * quiet (that window closed while it answered). Another window's still beating is left for it. A record kept before
 * the records were per window is read as another window's.
 */
export function takeAsking(ws, quietMs) {
  let keys = [];
  try { keys = Object.keys(window.localStorage).filter((k) => k === ASKING(ws) || k.startsWith(`${ASKING(ws)}.`)); } catch { return []; }
  const said = [];
  for (const k of keys) {
    const was = askingOf(readJson(k, null));
    if (was && k !== MINE(ws) && Date.now() - was.at < quietMs) continue;
    safeStorage.removeItem(k);
    if (was) said.push(was);
  }
  return said;
}
export const saveThreads = (ws, threads) => { if (ws) safeStorage.setItem(THREADS(ws), JSON.stringify(Object.fromEntries(Object.entries(threads).map(([k, v]) => [k, v.slice(-40)])))); };

/**
 * Whether the connected AI apps are folded under their one line (owner, 17 Nov): one choice, on every site. Folded
 * until the person opens them (owner, the same day: open, they left What they did "very small" on a laptop).
 */
export const loadAppsFolded = () => safeStorage.getItem('cvl.desk.apps.folded') !== '0';
export const saveAppsFolded = (on) => safeStorage.setItem('cvl.desk.apps.folded', on ? '1' : '0');

export function saveSheets(ws, sheets) {
  if (!ws) return;
  try {
    window.localStorage.setItem(key(ws), sheetsSave(sheets));
    saveWindowSheet(ws, sheets.active);
  } catch {
    /* this browser keeps nothing: the worksheets last the visit */
  }
}
