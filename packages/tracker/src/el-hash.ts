/*! convertlyft element key. Ports clarity-js 0.8.71 layout/selector.ts and core/hash.ts, Copyright (c) Microsoft Corporation, MIT License; modified by Convertlyft. Full notice: packages/tracker/THIRD-PARTY-NOTICES.md */
/**
 * F1 (SPEED-SCALE-BUILD) — the element key heatmaps and replays share.
 *
 * A port of clarity-js 0.8.71 `layout/selector.ts` and `core/hash.ts` (Copyright (c) Microsoft
 * Corporation, MIT; packages/tracker/THIRD-PARTY-NOTICES.md). The recorder computes both
 * selectors for every node while it walks the page; the main tag computes them for the one
 * element clicked, so the walk's state is rebuilt from the DOM here. The key is the recorder's
 * `hash.join('.')` for the same element: tests/el-hash.test.ts checks it against the recorder's
 * own discovery code. Written small on purpose: it ships in the 18 KB main tag.
 *
 * Alpha: tag path with sibling index; elements with stable classes are numbered in page order
 * among those sharing their tag path and classes. Beta: :nth-of-type throughout. Both switch to
 * `#id` when the id looks hand-written (no digits, not a state word).
 */

type N = Element & ShadowRoot;
type Sel = [string, string];

const ok = (v: string | null): boolean => !!v && !/\d|load|active|fixed|visible|focus|show|collaps|animat/i.test(v);

/** Clarity's string hash (C# GetHashCode, two interleaved djb2 halves), base 36. */
export function hash(s: string): string {
  let a = 5381;
  let b = 5381;
  for (let i = 0; i < s.length; i += 2) {
    a = ((a << 5) + a) ^ s.charCodeAt(i);
    if (i + 1 < s.length) b = ((b << 5) + b) ^ s.charCodeAt(i + 1);
  }
  return Math.abs(a + b * 11579).toString(36);
}

const tagOf = (n: N): string =>
  n.nodeType == 11 ? '*S' : n.nodeType == 9 ? '*D' : (n.namespaceURI == 'http://www.w3.org/2000/svg' ? 'svg:' : '') + n.tagName;
const up = (n: N): N => (n.nodeType == 11 ? n.host : n.parentElement || n.parentNode) as N;
const classesOf = (n: N, tag: string): string =>
  tag == 'BODY' || n.nodeType != 1 ? '' : (n.getAttribute('class') || '').trim().split(/\s+/).filter(ok).join('.');
const domPath = (prefix: string): string => prefix.split('>').map((p) => p.split(/[.~]/)[0]).join('>');

function sel(n: N, m: Map<N, Sel>): Sel {
  let s = m.get(n);
  if (s) return s;
  const t0 = tagOf(n);
  const p = up(n);
  if (t0 == 'HTML') s = ['HTML', 'HTML'];
  else if (!p || /^(\*D|STYLE|TITLE|LINK|META)$/.test(t0)) s = ['', ''];
  else {
    const pre = sel(p, m);
    const tag = t0.replace('svg:', '');
    let pos = 1;
    for (let x = n.previousSibling as N; x; x = x.previousSibling as N) if (x.nodeType == 1 && tagOf(x) == t0) pos++;
    const cls = classesOf(n, tag);
    const id = n.nodeType == 1 && n.getAttribute('id');
    s = [0, 1].map((beta) => {
      const prefix = pre[beta] + '>';
      if (id && ok(id)) {
        const i = prefix.lastIndexOf('*S');
        return (i < 0 ? '' : prefix.slice(0, prefix.indexOf('>', i) + 1)) + '#' + id;
      }
      if (beta || !cls) return prefix + tag + (cls ? '.' + cls : '') + (beta ? ':nth-of-type(' + pos + ')' : '~' + (pos - 1));
      // The recorder numbers these in the order it met them (breadth first, so page order among
      // elements sharing a tag path). ponytail: counted within this element's own root; a key
      // shared across two shadow roots would number differently from the recorder.
      const key = domPath(prefix) + tag + '.' + cls;
      const all = (n.getRootNode() as N).querySelectorAll('*');
      let i = 0;
      for (let j = 0; all[j] != n; j++) {
        const c = all[j] as N;
        if (classesOf(c, tag) == cls && tagOf(c).replace('svg:', '') == tag && domPath(sel(up(c), m)[0] + '>') + tag + '.' + cls == key) i++;
      }
      return key + '~' + i;
    }) as Sel;
  }
  m.set(n, s);
  return s;
}

/** The element's key, as the recorder writes it in its click events: alpha hash "." beta hash. */
export const elKey = (el: Element): string => sel(el as N, new Map()).map((s) => (s ? hash(s) : '')).join('.');

function box(el: Element): number[] | null {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? [Math.floor(r.left + pageXOffset), Math.floor(r.top + pageYOffset), Math.floor(r.width), Math.floor(r.height)] : null;
}

/** Where on the element a page point fell, each axis out of 32767; walks up (10 levels) when the point is outside. */
export function inElement(el: Element | null, x: number, y: number): number[] {
  let b = box(el!);
  if (!b) return [0, 0];
  let e: number[] = [];
  for (let i = 0; i < 11 && el; i++, el = el.parentElement) {
    if (i) b = box(el);
    if (b) e = [Math.max(Math.floor(((x - b[0]!) / b[2]!) * 32767), 0), Math.max(Math.floor(((y - b[1]!) / b[3]!) * 32767), 0)];
    if (e[0]! <= 32767 && e[1]! <= 32767) break;
  }
  return e;
}

/** What a click, rage click or dead click carries for heatmaps (F1). */
export function spot(el: Element, e: MouseEvent): Record<string, unknown> {
  const b = box(el);
  const kb = e.detail == 0 && b;
  const x = kb ? Math.round(b[0]! + b[2]! / 2) : Math.round(e.pageX || 0);
  const y = kb ? Math.round(b[1]! + b[3]! / 2) : Math.round(e.pageY || 0);
  const [ex, ey] = inElement(el, x, y);
  return { k: elKey(el), ex, ey, px: x, py: y, vw: innerWidth, vh: innerHeight };
}
