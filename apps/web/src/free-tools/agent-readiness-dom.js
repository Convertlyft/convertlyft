/**
 * CVL-558 — the DOM helpers for the free /agent-readiness result, split out of agent-readiness-result.js (review 2026-10-29:
 * that file was over the 500-line rule). Text only: every node is built with createElement and filled with textContent.
 */

export function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'text') node.textContent = String(v);
    else if (k === 'className') node.className = v;
    else node.setAttribute(k, String(v));
  }
  for (const c of children) if (c) node.appendChild(c);
  return node;
}

export const p = (text, className) => el('p', { className: className ?? 'body', text });

/** CVL-614 #11 (owner: option b): `node` filled with `text`, each check code in it (X-01, W-D03, W-A01 …) that the check
 *  table has (`ids`) a link to that check's row (#check-<code>), so a code reads as a reference. Text nodes only. */
export function withCodes(node, text, ids) {
  const s = String(text ?? '');
  let at = 0;
  for (const m of s.matchAll(/\b[A-Z]-[A-Z]?\d{2}\b/g)) {
    if (!ids.has(m[0])) continue;
    node.appendChild(document.createTextNode(s.slice(at, m.index)));
    node.appendChild(el('a', { href: `#check-${m[0]}`, className: 'ar-code', text: m[0] }));
    at = m.index + m[0].length;
  }
  node.appendChild(document.createTextNode(s.slice(at)));
  return node;
}

/** Pressing a code opens the folded sections around its row; the link's own jump then lands on it. */
export function opensFolds(box) {
  box.addEventListener('click', (e) => {
    const a = e.target?.closest?.('a.ar-code');
    const row = a && document.getElementById(a.getAttribute('href').slice(1));
    for (let d = row?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
  });
  return box;
}

export function table(caption, head, rows) {
  const wrap = el('div', { className: 'ar-table', tabindex: '0', role: 'region', 'aria-label': caption });
  const t = el('table', null, el('caption', { className: 'sr-only', text: caption }));
  t.appendChild(el('thead', null, el('tr', null, ...head.map((h) => el('th', { scope: 'col', text: h })))));
  const body = el('tbody');
  for (const r of rows) body.appendChild(el('tr', r.attrs ?? null, ...r.cells.map((c, i) => (typeof c === 'object' && c ? el('td', null, c) : el(i === 0 ? 'th' : 'td', i === 0 ? { scope: 'row', text: c } : { text: c })))));
  t.appendChild(body);
  wrap.appendChild(t);
  return wrap;
}
