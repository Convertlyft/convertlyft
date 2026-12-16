import { captureStyles } from './replay-visual';

/**
 * THE SERIALIZERS — what leaves the page, in both modes, in one file.
 *
 * Split out of `replay.ts` in CVL-317; that file was over the 500-line ceiling
 * before this work added to it. The two serializers stay TOGETHER, which is
 * the property that matters: the masking guarantee is only readable if the
 * masked and unmasked paths can be diffed side by side.
 *
 * The guarantee, restated because splitting a file is exactly when one gets
 * lost: `input`, `textarea` and `select` return their value's LENGTH and never
 * its content, in visual mode exactly as in structural mode, and every
 * `data-cvl-no-capture` subtree is a stub in both. What visual mode changes is
 * static page content — text keeps its words, media gain a URL, stylesheets
 * are captured — and it changes nothing at all about typed values.
 */

/** The serializer's child ceiling. Shared with applyPatches on purpose: when
 *  only the serializer knew it, appending to a full parent rebuilt 61 children
 *  where a fresh walk had 60, and playback diverged from the real page. */
export const MAX_CHILDREN = 60;

export const UNMASK_ATTR = 'data-cvl-unmask';
export const NO_CAPTURE_ATTR = 'data-cvl-no-capture';
// BUG-17: the attribute the tag DOCUMENTS for masking element text. Autocapture
// honoured it; the replay serializers never referenced it, so visual mode
// shipped masked blocks verbatim. Honoured in visual mode from here on.
export const MASK_ATTR = 'data-cvl-mask';
/** CVL-400 TRK-080: the NEAREST marker wins, so a mask nested in an unmasked region stays masked. */
export function isMasked(el: Element): boolean {
  return el.closest?.(`[${MASK_ATTR}],[${UNMASK_ATTR}]`)?.hasAttribute(MASK_ATTR) === true;
}

/** Text becomes its shape, never its content. */
export function maskText(text: string): string {
  const t = text.trim();
  return t ? `▢${t.length}` : '';
}

/**
 * SEC-07 — what a page most often prints about the person reading it, reduced
 * to its shape before it leaves: email addresses, IBANs and any run of 9+
 * digits (a phone, a card, an account; a leading + with 7+). Prices, dates and
 * counts are shorter and survive. Over-masking a
 * long id costs a replay a few characters; under-masking costs a person.
 */
// #1473 review: an address starts only at the start or after a character that cannot be in it, so a long
// run with no @ is scanned once, not once per position (200k letters took 43 s).
const EMAIL = /(^|[^A-Z0-9._%+-])([A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,})/gi;
// #1473 review: a digit is ASCII, Arabic-Indic, extended Arabic-Indic or fullwidth (each block's zero
// sits at a multiple of 16, so a digit's value is its code & 15), and a run is matched in one linear
// pass: digits joined by separators, never a separator class that can also end the run.
const DIGITS_RUN = /[+(]?[\d\u0660-\u0669\u06f0-\u06f9\uff10-\uff19](?:[\s().-]*[\d\u0660-\u0669\u06f0-\u06f9\uff10-\uff19])*/g;
// CVL-753: an IBAN, spaced or not, any case, masked only when it passes ISO 13616 mod-97 (as rec-scrub.ts),
// so a file id of that shape is not. parseInt(c, 36) reads a letter of either case as 10-35. Unlike rec-scrub.ts it does
// not retry a match that ran on into the next word (heatmap.js's 3,700 B budget); that IBAN's digits are still a 9+ run.
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/gi;
const mod97 = (m: string) => {
  let x = 0;
  for (const c of m.slice(4) + m.slice(0, 4)) if (c > ' ') x = (x * (c > '9' ? 100 : 10) + parseInt(c, 36)) % 97;
  return x == 1;
};
/**
 * CVL-400 row 4 review 7: the heatmap label's key/value rule (redact() in tracker.ts did not fit the
 * heatmap budget). A key word (the tracker's list) then its = or : masks the value after it, across any
 * separator (password=#x, password==x, token: "x"). One exemption, for a label's page/visit counter:
 * "session: 3 pages" stays — a session's number of up to 3 digits (a 4–8 digit code or PIN still masks).
 * A bare Bearer/Basic masks the token after it only when it is credential-shaped, as in redact(): 8+ of
 * [A-Za-z0-9._~+/=-] with a digit, an "=" or 16+ chars — so "Basic plan", "Basic WordPress" and
 * "Bearer of news" stay.
 */
const KV = /((?:pass(?:wd|word|phrase|code)?|pwd|token|secret|auth(?:orization)?|cookie|session(?:id)?|(?:api|access|secret|private|token|pass)[_-]?key)["']?\s*[=:]\W*(?:(?:bearer|basic|token)\s+)?)([^\s"',;&]+)/gi;
export function scrubText(text: string): string {
  // Review 7 / #1473: invisible characters go first, so none can split a key, email or number: soft
  // hyphen, combining grapheme joiner, Hangul fillers, Mongolian vowel separator, zero-width space, word
  // joiner, the invisible operators, the BOM and the bidi/format marks (LRM/RLM, ALM, embeddings and
  // isolates, interlinear annotation; Arabic and Hebrew copy carries them by accident). U+2028/U+2029 stay: they are line breaks (\s), and a key
  // split by a line break is the accepted tab/space case. A joiner (U+200C/U+200D) goes too when it
  // touches an ASCII character (pass<ZWJ>word=, 4111<ZWJ>1111): every rule below reads ASCII. Between
  // emoji or letters of other scripts it stays, so a joined emoji is not split. One pass over each run.
  return text.replace(/[\u00ad\u034f\u061c\u115f\u1160\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\u3164\ufeff\uffa0\ufff9-\ufffb]/g, '')
    .replace(/([\0-\x7f])?[\u200c\u200d]+/g, (m, a, i, s) => a || (s.charCodeAt(i + m.length) < 128 ? '' : m))
    .replace(KV, (m, k, v) => /^session\W*\d{1,3}$/i.test(m) ? m : k + maskText(v))
    .replace(/\b((?:bearer|basic)\s+)([\w.~+\/=-]{8,})/gi, (m, a, c) => /\d|=|.{16}/.test(c) ? a + maskText(c) : m).replace(EMAIL, (_, p, e) => p + maskText(e)).replace(IBAN, (m) => (mod97(m) ? maskText(m) : m)).replace(DIGITS_RUN, (run) => {
    // [removed when published: a note that named a real site or a private business detail]
    const d = run.replace(/[\s().+-]/g, '').length;
    return (run.startsWith('+') && d > 6) || d > 8 ? maskText(run) : run;
  });
}

/**
 * CVL-400 row 4 — THE text rule, one function for every lane that ships a text
 * node's words: structural replay (first walk and patches), visual replay
 * (first walk and patches) and the heatmap label.
 *  1. Off-limits text never ships (offLimits: textarea, select, a
 *     data-cvl-no-capture region, contenteditable). data-cvl-unmask never
 *     overrides it.
 *  2. Otherwise the NEAREST data-cvl-mask / data-cvl-unmask marker decides, so
 *     an unmask inside a mask is the customer's opt-in and a mask inside an
 *     unmask stays masked.
 *  3. With no marker above it, `unmarked` decides — the one thing the lanes
 *     honestly differ on: structural mode passes false (text ships only under
 *     data-cvl-unmask); visual mode and the heatmap label pass true (page copy
 *     ships, visual mode after scrubText).
 */
export function textMayShip(node: Text, unmarked: boolean): boolean {
  if (offLimits(node)) return false;
  const m = node.parentElement?.closest?.(`[${MASK_ATTR}],[${UNMASK_ATTR}]`);
  return m ? !m.hasAttribute(MASK_ATTR) : unmarked;
}

/**
 * Regions no mutation may ever describe.
 *
 * The INITIAL walk is safe by construction: it returns at a no-capture element
 * and returns at a field without descending, so it never reaches the text
 * inside either. The patch path had no such structure — a MutationObserver
 * hands you the changed node directly, with no memory of what it sits inside.
 * So a draft restored into a <textarea>, an <option> appended to a <select>, or
 * anything rendered into a no-capture container after load was serialized as if
 * it were ordinary page furniture.
 *
 * closest() includes the element itself, so this covers both the marked node
 * and everything under it.
 */
export function offLimits(node: Node): boolean {
  const el = node.nodeType === 1 ? (node as Element) : (node as Text).parentElement;
  if (!el || typeof el.closest !== 'function') return false;
  // BUG-23: text typed into a contenteditable editor arrives as ordinary text
  // nodes, not field values — without this it shipped verbatim in visual mode
  // while the masking guarantee promised typed text never leaves.
  if ((el as HTMLElement).isContentEditable === true) return true;
  return el.closest(`[${NO_CAPTURE_ATTR}],textarea,select`) != null;
}

/**
 * CVL-400 row 4 — whether the heatmap may name this TARGET at all: a field, a
 * no-capture region, contenteditable content (on it or above it), or a target
 * whose nearest marker is data-cvl-mask. What it CONTAINS is not refused here:
 * elementText builds the label from the text nodes textMayShip passes, so one
 * masked span or nested input no longer blanks body, main and every wrapper.
 */
export function textOffLimits(el: Element): boolean {
  return el.closest(`input,textarea,select,[${NO_CAPTURE_ATTR}]`) != null || (el as HTMLElement).isContentEditable === true || isMasked(el);
}

/**
 * Visual mode's inline style. BUG-32: query strings in url() references can
 * carry signed tokens — the same discipline scrubUrl enforces everywhere else
 * in the tag. CVL-400 row 4: a masked element's image references never ship (a
 * background-image avatar's path can name the person, like a masked img's).
 * Review 3: a url() match is beaten by case (URL()), escapes (u\72l()) and
 * image-set("…"), so on a masked element whole DECLARATIONS go instead:
 * background*, content, mask*, list-style*, border-image*, cursor, and any
 * whose value holds url( / image( / image-set( / src(. Layout stays. A style
 * with any backslash ships empty: an escape can hide a ; or a quote, so its
 * declaration boundaries cannot be trusted. Declarations split on ; outside
 * quotes and parens, so url("a;b") cannot leave a fragment behind.
 */
export function visualStyle(el: Element, style: string): string {
  return !isMasked(el)
    ? style.replace(/(url\(\s*['"]?[^'")?]+)\?[^'")]*/g, '$1')
    : style.indexOf('\\') >= 0
      ? ''
      : (style.match(/(?:[^;"'(]|"[^"]*"?|'[^']*'?|\((?:[^)"']|"[^"]*"?|'[^']*'?)*\)?)+/g) || [])
          .filter((d) => !/^\s*(-\w+-)?(background|mask|list-style|border-image|cursor|content\s*:)|(url|src|image(-set)?)\(/i.test(d))
          .join(';');
}

/**
 * Stable node identity, so a patch can say "this node changed" instead of
 * shipping the document to locate it. Ids live in a WeakMap keyed on the real
 * node, so nothing is retained once the page drops it.
 */
let nextId = 1;
let ids = new WeakMap<Node, number>();
export function idOf(node: Node): number {
  let id = ids.get(node);
  if (id === undefined) {
    id = nextId++;
    ids.set(node, id);
  }
  return id;
}
/** Test seam: a fresh document deserves fresh ids. */
export function resetIds(): void {
  nextId = 1;
  ids = new WeakMap<Node, number>();
}

export function serializeNode(node: Node, depth = 0): Record<string, unknown> | null {
  if (depth > 24) return null;

  if (node.nodeType === 3) {
    const raw = node.nodeValue || '';
    const v = textMayShip(node as Text, false) ? raw : maskText(raw);
    return { i: idOf(node), t: 'text', v };
  }

  if (node.nodeType !== 1) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();

  if (el.hasAttribute?.(NO_CAPTURE_ATTR)) return { i: idOf(el), t: 'el', tag, skipped: true };

  const out: Record<string, unknown> = { i: idOf(el), t: 'el', tag };
  // getAttribute, NOT `el.id`. A <form> exposes its named controls as its own
  // properties, so a form containing <input name="id"> — every Shopify
  // add-to-cart form — answers `el.id` with that INPUT element, which JSON
  // writes as `{}`. The reader then had a tree it could not validate and threw
  // the whole baseline away. The attribute map cannot be clobbered.
  const elId = el.getAttribute('id');
  if (elId) out.id = elId;
  const cls = el.getAttribute('class');
  if (cls) out.class = cls;

  // Media: geometry only. Its content is the page's content.
  // An <svg> with no width/height/viewBox lays out at 300x150 — the replaced
  // [removed when published: a note that named a real site or a private business detail]
  // became 300x150 each and squashed the primary nav from 869px to 27px, so
  // the menu wrapped one letter per line. Recording the box fixes the page's
  // shape; the children are not walked because path geometry is not something
  // the player draws, and skipping them also keeps 55 icons' worth of paths
  // [removed when published: a note that named a real site or a private business detail]
  if (tag === 'svg') {
    const r = (el as HTMLElement).getBoundingClientRect?.();
    if (r) {
      out.w = Math.round(r.width);
      out.h = Math.round(r.height);
    }
    return out;
  }

  // NOT `picture`: it paints nothing of its own, the <img> inside it does.
  // Treating the wrapper as opaque media discarded the only node that carried
  // [removed when published: a note that named a real site or a private business detail]
  // <img> on the same page rendered fine.
  if (tag === 'img' || tag === 'canvas' || tag === 'video') {
    const r = (el as HTMLElement).getBoundingClientRect?.();
    out.masked_media = true;
    if (r) {
      out.w = Math.round(r.width);
      out.h = Math.round(r.height);
    }
    return out;
  }

  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    const input = el as HTMLInputElement;
    out.input_type = input.type || tag;
    // The VALUE never leaves, masked or not — not even under an un-mask
    // attribute. Un-masking is for copy a site shows everyone; a typed value
    // was only ever shown to the person typing it.
    out.value_len = (input.value || '').length;
    return out;
  }

  const children: Array<Record<string, unknown>> = [];
  for (const child of Array.from(el.childNodes).slice(0, MAX_CHILDREN)) {
    const s = serializeNode(child, depth + 1);
    if (s) children.push(s);
  }
  if (children.length) out.c = children;
  return out;
}

export function snapshot(root: Element = document.documentElement): Record<string, unknown> {
  return {
    url: location.pathname,
    w: innerWidth,
    h: innerHeight,
    scroll_y: typeof scrollY === 'number' ? Math.round(scrollY) : 0,
    dom: serializeNode(root),
  };
}

/**
 * The visual serializer — runs only when the workspace opted in. Read it next
 * to `serializeNode`; the differences are the whole of what visual mode means:
 *
 *  - text nodes keep their WORDS (static page copy the site shows everyone).
 *    Whitespace-only nodes collapse to one space: they carry no copy but they
 *    do carry inline layout, and dropping them un-renders exactly the text
 *    runs this mode exists to preserve.
 *  - elements keep their inline `style` attribute — it is how the page looks,
 *    and the structural mode never carried it.
 *  - media keep a URL (`src`) so the player can draw the real image by
 *    reference. Bytes never leave; geometry still does.
 *  - `script`, `style`, `link`, `iframe`, `object`, `embed` and `noscript`
 *    are structure-only stubs: the player must never re-create them (their
 *    content is code or a network reference, not appearance), so their
 *    children are never walked. Styles arrive through `captureStyles` instead.
 *
 * Everything the privacy bounds lock stays locked, by sharing the structural
 * code path verbatim: `data-cvl-no-capture` subtrees are `skipped` stubs, and
 * `input` / `textarea` / `select` return before their value is ever read —
 * length only, in this mode exactly as in the other.
 */
export function serializeNodeVisual(node: Node, depth = 0): Record<string, unknown> | null {
  if (depth > 24) return null;

  if (node.nodeType === 3) {
    const raw = node.nodeValue || '';
    // BUG-17: data-cvl-mask keeps its promise in visual mode too.
    // SEC-10: text inside a contenteditable (or a no-capture region) is masked
    // on the FIRST walk too, not only when a mutation reports it.
    const v = !textMayShip(node as Text, true) ? maskText(raw) : raw.trim() ? scrubText(raw) : ' ';
    return { i: idOf(node), t: 'text', v };
  }

  if (node.nodeType !== 1) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();

  if (el.hasAttribute?.(NO_CAPTURE_ATTR)) return { i: idOf(el), t: 'el', tag, skipped: true };

  // Code and network references are not appearance. A stub keeps the tree
  // shaped like the page without the player ever re-creating the element.
  if (tag === 'script' || tag === 'style' || tag === 'link' || tag === 'iframe' || tag === 'object' || tag === 'embed' || tag === 'noscript') {
    return { i: idOf(el), t: 'el', tag, skipped: true };
  }

  const out: Record<string, unknown> = { i: idOf(el), t: 'el', tag };
  // getAttribute, NOT `el.id`. A <form> exposes its named controls as its own
  // properties, so a form containing <input name="id"> — every Shopify
  // add-to-cart form — answers `el.id` with that INPUT element, which JSON
  // writes as `{}`. The reader then had a tree it could not validate and threw
  // the whole baseline away. The attribute map cannot be clobbered.
  const elId = el.getAttribute('id');
  if (elId) out.id = elId;
  const cls = el.getAttribute('class');
  if (cls) out.class = cls;
  const style = el.getAttribute('style');
  if (style) out.style = visualStyle(el, style);

  // An <svg> with no width/height/viewBox lays out at 300x150 — the replaced
  // [removed when published: a note that named a real site or a private business detail]
  // became 300x150 each and squashed the primary nav from 869px to 27px, so
  // the menu wrapped one letter per line. Recording the box fixes the page's
  // shape; the children are not walked because path geometry is not something
  // the player draws, and skipping them also keeps 55 icons' worth of paths
  // [removed when published: a note that named a real site or a private business detail]
  if (tag === 'svg') {
    const r = (el as HTMLElement).getBoundingClientRect?.();
    if (r) {
      out.w = Math.round(r.width);
      out.h = Math.round(r.height);
    }
    return out;
  }

  // NOT `picture`: it paints nothing of its own, the <img> inside it does.
  // Treating the wrapper as opaque media discarded the only node that carried
  // [removed when published: a note that named a real site or a private business detail]
  // <img> on the same page rendered fine.
  if (tag === 'img' || tag === 'canvas' || tag === 'video') {
    const r = (el as HTMLElement).getBoundingClientRect?.();
    out.masked_media = true;
    if (r) {
      out.w = Math.round(r.width);
      out.h = Math.round(r.height);
    }
    // A reference, never bytes. `el.src` is the resolved absolute URL, so the
    // player does not have to guess the base a relative attribute was read
    // against — and only http(s) leaves the page: a `data:` URI is the image's
    // bytes wearing a URL's clothes, and bytes are never captured.
    const src = (el as HTMLImageElement).src;
    // BUG-32: path only — a signed CDN URL's query (X-Amz-Signature, ?email=)
    // is a secret wearing a query string; the path is enough to draw by.
    // CVL-400 row 4: a masked image keeps its box, never its path (the path can name the person).
    if (typeof src === 'string' && /^https?:\/\//.test(src) && !isMasked(el)) out.src = src.split('?')[0];
    return out;
  }

  // The VALUE never leaves — the locked core, identical in both modes.
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    const input = el as HTMLInputElement;
    out.input_type = input.type || tag;
    out.value_len = (input.value || '').length;
    return out;
  }

  const children: Array<Record<string, unknown>> = [];
  for (const child of Array.from(el.childNodes).slice(0, MAX_CHILDREN)) {
    const s = serializeNodeVisual(child, depth + 1);
    if (s) children.push(s);
  }
  if (children.length) out.c = children;
  return out;
}

/**
 * The visual full frame: the structural snapshot plus everything the player
 * needs to draw the page — origin (so relative URLs in captured CSS resolve
 * against the site, not the dashboard), the readable stylesheets, and the
 * honest count of the ones the browser refused.
 */
export function visualSnapshot(root: Element = document.documentElement): Record<string, unknown> {
  const styles = captureStyles();
  return {
    url: location.pathname,
    origin: location.origin,
    w: innerWidth,
    h: innerHeight,
    scroll_y: typeof scrollY === 'number' ? Math.round(scrollY) : 0,
    css: styles.css,
    css_blocked: styles.blocked,
    // URLs of the sheets the browser would not let us read. Kept so the player
    // can link them; a themed store serves nearly all of its CSS this way.
    css_links: styles.links,
    dom: serializeNodeVisual(root),
  };
}
