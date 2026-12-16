// Tiny DOM builders. Text always goes in as a text node, never as HTML,
// so a value from the data can never run as markup.

function fill(el, props, kids) {
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null) continue;
    const aria = k.startsWith('aria-');
    if (v === false && !aria) continue;
    if (k === 'class') el.setAttribute('class', v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true && !aria ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export const h = (tag, props, ...kids) => fill(document.createElement(tag), props, kids);
export const s = (tag, props, ...kids) => fill(document.createElementNS('http://www.w3.org/2000/svg', tag), props, kids);

/** A figure in the mono voice. The words around it stay in the sans voice. */
export const num = (v) => h('span', { class: 'num' }, v);

/** The dashed flag every draft definition wears until the owner rules on it. */
export const draftFlag = () => h('span', { class: 'flag-draft internal' }, 'Draft');

/** A table that fits its panel keeps its header in view; one that does not scrolls sideways instead. */
export function fitTables() {
  for (const box of document.querySelectorAll('.tscroll')) {
    box.classList.remove('fits');
    box.classList.toggle('fits', box.scrollWidth <= box.clientWidth + 1);
  }
}

/** An icon from the sprite in index.html. Decorative: the control carries the name. */
export const icon = (name) => s('svg', { class: 'i', 'aria-hidden': 'true' }, s('use', { href: `#i-${name}` }));
