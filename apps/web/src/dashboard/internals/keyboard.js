import { ROOMS } from '../../../../../packages/db/src/owner-words';
// L9 (docs/design/SPEED-SCALE-BUILD.md; master plan 7.9): THE KEYBOARD LAYER.
//
// `g` then a letter jumps to a room; `?` opens the shortcut sheet; `j` / `k` move through the
// rows a list marks with `data-kbd-item` inside <main>, and Enter opens the row (a link or a
// button opens itself; anything else is clicked). Ctrl/⌘+K belongs to Search (components/
// Search.jsx), so it is listed here and never handled twice. No shortcut fires while typing in a
// field, and a key held with Ctrl, ⌘ or Alt is left to the browser and the OS.
//
// WCAG 2.1.4 (character key shortcuts): the single-key shortcuts can be turned off from the sheet
// (saved in this browser), and the sheet can always be opened from the Ctrl/⌘+K palette
// (OPEN_SHEET_EVENT), so they can be turned back on. While any dialog is open nothing fires: the
// room underneath never changes behind it.
//
// The sheet is built from JUMPS and LIST_KEYS — the same lists the handler reads — so what the
// sheet says and what the keys do cannot drift (sheetRows).

/** `g` + key → room. Every page here is a sidebar room (a test holds them to NAV_PAGES). */
export const JUMPS = Object.freeze([
  { key: 'h', page: 'home', label: ROOMS.home.menu },
  { key: 'w', page: 'insights', label: ROOMS.insights.menu },
  { key: 'l', page: 'live', label: ROOMS.live.menu },
  { key: 'e', page: 'errors', label: ROOMS.errors.menu },
  { key: 'f', page: 'friction', label: ROOMS.friction.menu },
  { key: 'a', page: 'analytics', label: ROOMS.analytics.menu },
  { key: 'u', page: 'funnels', label: ROOMS.funnels.menu },
  { key: 'p', page: 'analytics', params: { tab: 'pages' }, label: 'Pages' }, // CVL-388 S15b: Traffic › Pages, once Journeys
  { key: 's', page: 'sessions', label: ROOMS.sessions.menu },
  { key: 'o', page: 'seo', label: ROOMS.seo.menu },
  { key: 'c', page: 'channels', label: ROOMS.connections.menu },
]);

const LIST_KEYS = Object.freeze([
  { keys: ['j'], what: 'Next row in a list' },
  { keys: ['k'], what: 'Previous row in a list' },
  { keys: ['Enter'], what: 'Open the row' },
]);

/** Every row of the sheet, in order. */
export function sheetRows() {
  return [
    ...JUMPS.map((j) => ({ keys: ['g', j.key], what: `Go to ${j.label}` })),
    ...LIST_KEYS,
    { keys: ['Ctrl/⌘', 'K'], chord: true, what: 'Search pages, errors and visits' },
    { keys: ['?'], what: 'Show these shortcuts' },
  ];
}

/** True while the person is typing: a field, a text area, a select, or editable text. */
export function isTyping(el) {
  if (!el || typeof el !== 'object') return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(el.isContentEditable || el.getAttribute?.('contenteditable') === 'true' || el.closest?.('[contenteditable="true"]'));
}

/** Search (the Ctrl/⌘+K palette) fires this to open the sheet, even with the shortcuts off. */
export const OPEN_SHEET_EVENT = 'cvl:keyboard-shortcuts';

const OFF_KEY = 'cvl_kbd_off';
/** Single-key shortcuts on for this browser (on unless turned off; a store that cannot be read means on). */
export function shortcutsOn() {
  try {
    return globalThis.localStorage?.getItem(OFF_KEY) !== '1';
  } catch {
    return true;
  }
}
export function setShortcutsOn(on) {
  try {
    if (on) globalThis.localStorage?.removeItem(OFF_KEY);
    else globalThis.localStorage?.setItem(OFF_KEY, '1');
  } catch {
    // not saved: the choice lasts for this page only
  }
  memo = on;
}
let memo = null;
const isOn = () => memo ?? shortcutsOn();

const MODAL = '[aria-modal="true"], [role="dialog"]';
const SEQUENCE_MS = 1000;
const ITEM = 'main [data-kbd-item]';

/** The key handler, with its world passed in (KeyboardLayer gives the real one; tests give theirs). */
export function createKeyboard({ win = window, navigate, openSheet }) {
  let pendingG = 0; // when `g` was pressed, 0 when it is not waiting
  const doc = win.document;

  const move = (step) => {
    const items = [...doc.querySelectorAll(ITEM)];
    if (!items.length) return;
    const at = items.indexOf(doc.activeElement);
    const next = at === -1 ? (step > 0 ? 0 : items.length - 1) : Math.min(items.length - 1, Math.max(0, at + step));
    items[next].focus();
    items[next].scrollIntoView?.({ block: 'nearest' });
  };

  const onKey = (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!isOn() || isTyping(e.target) || doc.querySelector(MODAL)) {
      pendingG = 0;
      return;
    }
    const key = e.key;
    if (pendingG && Date.now() - pendingG <= SEQUENCE_MS) {
      pendingG = 0;
      const jump = JUMPS.find((j) => j.key === key.toLowerCase());
      if (jump) {
        e.preventDefault();
        if (jump.params) navigate(jump.page, jump.params);
        else navigate(jump.page);
      }
      return;
    }
    pendingG = 0;
    if (key === 'g') {
      pendingG = Date.now();
      return;
    }
    if (key === '?') {
      e.preventDefault();
      openSheet();
      return;
    }
    if (key === 'j' || key === 'k') {
      e.preventDefault();
      move(key === 'j' ? 1 : -1);
      return;
    }
    if (key === 'Enter') {
      const el = e.target;
      // A link or a button opens itself on Enter; any other marked row is clicked.
      if (el?.matches?.('[data-kbd-item]') && !el.matches('a[href], button, [role="button"]')) {
        e.preventDefault();
        el.click();
      }
    }
  };

  return {
    start: () => win.addEventListener('keydown', onKey),
    stop: () => win.removeEventListener('keydown', onKey),
  };
}
