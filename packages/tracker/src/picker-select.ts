/**
 * G7 (SPEED-SCALE-BUILD): a selector for the element an owner clicked, that
 * matches it and nothing else. Steadiest handle first — an id, a test id, the
 * element's own classes (generated ones skipped), a link address — and only
 * then a structural path from the nearest ancestor with an id. Every candidate
 * is checked against the live document before it is returned.
 */

/** Hashed or numbered classes (css-1x2y3z, sc-abc123, jsx-4471) change between builds. */
const UNSTABLE_CLASS = /^(css|sc|jsx|emotion|svelte|astro|_)-|\d{3,}|^[a-z0-9]{6,}$/i;
const ATTRS = ['data-testid', 'data-test', 'data-cy', 'name', 'aria-label'];

function esc(value: string): string {
  // CVL-476: an old engine has no globalThis; read it only behind typeof.
  const css = typeof globalThis === 'undefined' ? undefined : (globalThis as { CSS?: { escape?: (s: string) => string } }).CSS;
  return css && css.escape ? css.escape(value) : value.replace(/([^\w-])/g, '\\$1');
}

const quote = (v: string): string => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function only(doc: Document, el: Element, sel: string): boolean {
  try {
    const all = doc.querySelectorAll(sel);
    return all.length === 1 && all[0] === el;
  } catch {
    return false;
  }
}

function step(el: Element): string {
  const tag = el.tagName.toLowerCase();
  let index = 1;
  for (let sib = el.previousElementSibling; sib; sib = sib.previousElementSibling) {
    if (sib.tagName === el.tagName) index += 1;
  }
  return `${tag}:nth-of-type(${index})`;
}

export function uniqueSelector(el: Element, doc: Document): string | null {
  const tag = el.tagName.toLowerCase();
  if (el.id && only(doc, el, `#${esc(el.id)}`)) return `#${esc(el.id)}`;
  for (const name of ATTRS) {
    const v = el.getAttribute(name);
    if (v && only(doc, el, `${tag}[${name}=${quote(v)}]`)) return `${tag}[${name}=${quote(v)}]`;
  }
  const classes = Array.from(el.classList).filter((c) => !UNSTABLE_CLASS.test(c));
  if (classes.length > 0) {
    const sel = `${tag}.${classes.map(esc).join('.')}`;
    if (only(doc, el, sel)) return sel;
  }
  const href = tag === 'a' ? el.getAttribute('href') : null;
  if (href && only(doc, el, `a[href=${quote(href)}]`)) return `a[href=${quote(href)}]`;

  // A path, from the nearest ancestor with a unique id (or the body).
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node !== doc.body && node !== doc.documentElement) {
    parts.unshift(step(node));
    const parent: Element | null = node.parentElement;
    if (parent && parent.id && only(doc, parent, `#${esc(parent.id)}`)) {
      const sel = `#${esc(parent.id)} > ${parts.join(' > ')}`;
      return only(doc, el, sel) ? sel : null;
    }
    node = parent;
  }
  const sel = `body > ${parts.join(' > ')}`;
  return only(doc, el, sel) ? sel : null;
}
