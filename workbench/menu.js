// The value menu. Click any value on the screen and the same three cuts are
// offered everywhere: keep only it, leave it out, or group by its field. The
// fourth line opens the users behind it.
import { h, icon, num } from './dom.js';
import { DIM } from './defs.js';
import { int } from './format.js';

const menu = () => document.getElementById('vmenu');
let anchor = null, acted = false;

export function initMenu() {
  const m = menu();
  m.addEventListener('toggle', (e) => {
    if (e.newState === 'closed' && !acted && anchor?.isConnected) anchor.focus();
  });
  m.addEventListener('keydown', (e) => {
    const items = [...m.querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    const to = e.key === 'ArrowDown' ? (i + 1) % items.length : e.key === 'ArrowUp' ? (i - 1 + items.length) % items.length : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    items[to].focus();
  });
}

/** c: { dim, value, n, filters?, t? } where `filters` are the cuts that define the row. */
export function openMenu(at, c, act, state) {
  const m = menu(), def = DIM[c.dim];
  const mine = c.filters || [{ dim: c.dim, op: 'is', value: c.value }];
  // With values already kept on this field, a new one can be kept as well (A or B) instead of replacing them.
  // A value already left out (by the values kept, or by "is not") is not offered to exclude again.
  const mineNow = state.filters.filter((f) => f.dim === c.dim), kept = mineNow.filter((f) => f.op === 'is').map((f) => f.value);
  const isKept = kept.includes(String(c.value)), isOut = kept.length ? !isKept : mineNow.some((f) => f.op === 'not' && f.value === String(c.value));
  const items = [
    !(isKept && kept.length === 1) && ['only', `Only ${c.value}`, () => act.only(c.dim, c.value)],
    kept.length > 0 && !isKept && ['only', `Also keep ${c.value}`, () => act.also(c.dim, c.value)],
    !isOut && ['not', `Exclude ${c.value}`, () => act.exclude(c.dim, c.value)],
    // Two groups at most: a third would push one out without a word.
    !state.group.includes(c.dim) && state.group.length < 2 && ['group', `Group by ${def.label}`, () => act.group(c.dim)],
    c.n != null && ['open', ['See these ', num(int(c.n)), ' users'], () => act.open(mine, c.t || null, c.n, at.dataset.fid)],
  ].filter(Boolean);

  anchor = at;
  acted = false;
  m.replaceChildren(
    h('div', { class: 'vmenu-head' }, `${def.label}: ${c.value}`),
    ...items.map(([ic, label, run]) => h('button', { type: 'button', role: 'menuitem', onclick: () => { acted = true; m.hidePopover(); run(); } }, icon(ic), h('span', {}, label))),
  );
  m.showPopover();

  // Under the value when there is room, above it when there is not.
  const a = at.getBoundingClientRect();
  const top = a.bottom + 4 + m.offsetHeight > innerHeight - 8 ? Math.max(8, a.top - m.offsetHeight - 4) : a.bottom + 4;
  m.style.left = `${Math.max(8, Math.min(a.left, innerWidth - m.offsetWidth - 8))}px`;
  m.style.top = `${top}px`;
  m.querySelector('button').focus();
}
