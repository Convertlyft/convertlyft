import type { ReplayFrame, ReplayNode } from './replay-frames';
import { readText } from './replay-frames';
import { TAG_NAME_RE } from './replay-parse';
import { absolutizeCssUrls } from '../../../../../packages/tracker/src/replay-visual';

/**
 * Turning a replay FRAME back into a document the visitor was looking at.
 *
 * The output is an HTML string meant for a sandboxed iframe's `srcdoc`
 * (sandbox WITHOUT allow-scripts — nothing in here can ever execute, and the
 * builder makes that structural rather than incidental: `script`, `style`,
 * `link`, `iframe`, `object`, `embed` and `noscript` nodes are never emitted
 * as themselves, attributes are limited to id/class/style plus a media URL,
 * and every text and attribute value is escaped at the boundary below).
 *
 * WHAT A VISUAL RECORDING MAY SHOW, owner-locked: static page text with its
 * words, the page's stylesheets — same-origin ones delivered on the frame as
 * `css` and injected as a <style> we generate, CDN-served ones delivered as
 * `css_links` and emitted as <link> so the viewer's browser loads them from
 * the site the way the visitor's did — and media by URL. What it may NEVER
 * show is typed values: input/textarea/select render as bullet fills computed
 * from a LENGTH, exactly like the structural player, even though the real
 * page's text is visible around them.
 *
 * The payload is not trusted input — it crossed a CORS-* ingest keyed on a
 * public workspace key. `replay-frames` has already shape-validated it; this
 * builder adds the second property: even a hostile-but-valid tree cannot
 * produce markup that runs, navigates, or injects CSS we did not generate.
 * (`style` attribute VALUES are page CSS by design in this mode — sandboxed
 * CSS without scripts cannot exfiltrate anything because there is nothing
 * executable to receive it, and the iframe carries no credentials: opaque
 * origin, no allow-same-origin.)
 *
 * The ONE element this builder emits that the tree cannot ask for is the
 * stylesheet link. `link` stays banned as a TAG — a hostile tree still cannot
 * add a sheet — and the only hrefs that become markup are the ones the reader
 * already filtered to http(s) in `css_links`. A stylesheet is a subresource,
 * not code: the sandbox that stops scripts running has never stopped a page
 * painting, which is the whole reason this works without a CSS proxy.
 */

/** Elements this builder will never emit, whatever the tree says. */
const BANNED_TAGS = new Set(['script', 'style', 'link', 'meta', 'base', 'iframe', 'object', 'embed', 'noscript']);
/** Serialized with no closing tag and no children. */
const VOID_TAGS = new Set(['area', 'br', 'col', 'hr', 'img', 'input', 'source', 'track', 'wbr']);
/** Total elements one document may emit — a valid tree is still untrusted
 *  input, and a playback that hangs the dashboard is a finding, not a quirk. */
const NODE_BUDGET = 6_000;

const escapeText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string): string => escapeText(s).replace(/"/g, '&quot;');

/**
 * The player's own stylesheet, injected alongside the captured ones. It draws
 * the things a recording represents symbolically — masked bars, media
 * placeholders, excluded regions — and freezes animation: a recorded page's
 * keyframes looping forever is CPU spent on a lie about "what the visitor
 * saw" (they saw one pass, at one scroll offset).
 */
const PLAYER_CSS = `
  .cvl-masked{display:inline-block;height:.72em;background:currentColor;opacity:.22;border-radius:2px;vertical-align:middle;}
  .cvl-media{display:inline-flex;align-items:center;justify-content:center;background:#64748b;opacity:.3;color:#fff;font:11px system-ui,sans-serif;border-radius:3px;}
  .cvl-skipped{display:inline-block;padding:1px 6px;border:1px dashed #94a3b8;color:#64748b;font:11px system-ui,sans-serif;border-radius:3px;}
  input,textarea,select,button,a{pointer-events:none;}
  *,*::before,*::after{animation-play-state:paused !important;caret-color:transparent !important;}
`;

interface Ctx {
  fills: ReplayFrame['fills'];
  left: number;
  /** The recorded page URL, for relative url(...) in style attributes. */
  pageUrl: string;
}

function renderNode(node: ReplayNode, ctx: Ctx, depth: number): string {
  if (ctx.left <= 0 || depth > 24) return '';

  if (node.t === 'text') {
    const text = readText(node.v);
    if (text.masked) {
      // The one masked shape a visual recording can still contain: text the
      // SITE marked un-maskable is impossible here, but a recording can mix
      // modes across page loads (the flag can flip mid-session), so the bar
      // stays a first-class rendering, not an error path.
      if (text.length === 0) return '';
      return `<span class="cvl-masked" style="width:${Math.min(text.length, 60) * 0.45}em"></span>`;
    }
    return escapeText(text.text);
  }

  ctx.left--;
  // The parser already normalises tags (replay-parse); this holds the same
  // line for any tree that did not come through it.
  const tag = node.tag && TAG_NAME_RE.test(node.tag) ? node.tag.toLowerCase() : 'div';

  if (BANNED_TAGS.has(tag)) return '';
  // CVL-400 row 4 review 5: a mask toggle's subtree over the recorder's size cap ships as a
  // truncated stub — the page did not exclude it, so it is not named as excluded.
  if (node.skipped) return `<span class="cvl-skipped">${node.truncated ? 'too large to record' : 'excluded from recording'}</span>`;

  // id / class / style, escaped. Media needs these as much as anything else
  // does — an image stripped of its class falls out of the page's own CSS and
  // lays the page out wrong, which is what it used to do.
  let attrs = '';
  if (node.id) attrs += ` id="${escapeAttr(node.id)}"`;
  if (node.class) attrs += ` class="${escapeAttr(node.class)}"`;
  if (node.style) attrs += ` style="${escapeAttr(absolutizeCssUrls(node.style, ctx.pageUrl))}"`;

  if (node.masked_media) {
    // Media is a URL reference when the recorder had one (visual mode),
    // geometry otherwise. Bytes are never in the recording to begin with.
    if (tag === 'img' && typeof node.src === 'string' && node.src) {
      const dims = `${typeof node.w === 'number' ? ` width="${node.w}"` : ''}${typeof node.h === 'number' ? ` height="${node.h}"` : ''}`;
      return `<img${attrs} src="${escapeAttr(node.src)}"${dims} alt="">`;
    }
    const w = Math.min(node.w ?? 80, 1200);
    const h = Math.min(node.h ?? 40, 1200);
    const cls = `cvl-media${node.class ? ` ${escapeAttr(node.class)}` : ''}`;
    const id = node.id ? ` id="${escapeAttr(node.id)}"` : '';
    return `<span${id} class="${cls}" style="width:${w}px;height:${h}px">${node.w ?? '?'}×${node.h ?? '?'}</span>`;
  }

  if (tag === 'svg') {
    // An <svg> with no width, height or viewBox is 300x150 — the replaced
    // [removed when published: a note that named a real site or a private business detail]
    // 24px header icons became 300x150 each and squeezed the primary nav from
    // 869px to 27px, so the menu wrapped one letter per line. The recorded
    // box puts it back. Nothing is drawn inside: path geometry is not
    // captured, so the icon is an empty space of the right size rather than a
    // guess at a shape.
    const dims = `${typeof node.w === 'number' ? ` width="${node.w}"` : ''}${typeof node.h === 'number' ? ` height="${node.h}"` : ''}`;
    return `<svg${attrs}${dims}></svg>`;
  }

  if (node.input_type !== undefined) {
    // The locked core, in the player's hands: a field renders its FILL as
    // bullets computed from a length. There is no value in the recording to
    // render, and this branch would have nothing to interpolate if there were.
    const filled = ctx.fills.get(node.i) ?? node.value_len ?? 0;
    const dots = filled > 0 ? '•'.repeat(Math.min(filled, 32)) : '';
    const type = /^[a-z]+$/.test(node.input_type) ? node.input_type : 'text';
    if (tag === 'textarea') return `<textarea disabled rows="2">${dots}</textarea>`;
    if (tag === 'select') return `<select disabled><option>${dots}</option></select>`;
    if (type === 'checkbox' || type === 'radio') return `<input type="${type}" disabled>`;
    return `<input type="${escapeAttr(type)}" disabled value="${dots}">`;
  }

  if (VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;

  const kids = (node.c ?? []).map((k) => renderNode(k, ctx, depth + 1)).join('');
  return `<${tag}${attrs}>${kids}</${tag}>`;
}

/**
 * The frame as a full HTML document for the iframe's srcdoc.
 *
 * Scroll is baked in, not scripted: `body` is shifted up by the recorded
 * offset, because a sandboxed iframe without allow-same-origin cannot be
 * scrolled by the parent, and one without allow-scripts cannot scroll itself.
 * The caller re-generates on a scroll bucket, never per tick — see the
 * player's memo key.
 */
export function buildVisualDocument(frame: ReplayFrame): string {
  // SEC-11: a captured rule containing `</style` would close our element and
  // let the rest of the string parse as markup. `<\/style` is the same CSS to
  // the CSS parser and nothing to the HTML tokenizer.
  //
  // CVL-473: relative url(...) in captured CSS and style attributes is made
  // absolute against the recorded page HERE, not with a <base>: a srcdoc frame
  // inherits the dashboard's CSP, whose `base-uri 'self'` blocks a base on the
  // site's origin, so fonts and backgrounds resolved against convertlyft.example
  // and 404'd. Recorders since CVL-473 already send sheet-relative url()s as
  // absolute; this covers older recordings and inline styles. Media `src` is
  // absolute at capture (`el.src`).
  let pageUrl = '';
  try {
    if (frame.origin) pageUrl = new URL(frame.url ?? '/', frame.origin).href;
  } catch {
    /* an origin that is not a URL resolves nothing */
  }
  const css = absolutizeCssUrls((frame.css ?? []).join('\n'), pageUrl).replace(/<\/style/gi, '<\\/style');
  const scroll = Math.max(0, Math.round(frame.scroll_y));
  // Cascade order, and it is load-bearing: the site's linked sheets first
  // (on a themed store they are nearly all of the styling), then the rules we
  // could read, then the player's own overrides last so masking and frozen
  // animation always win however specific the page's own CSS is.
  const sheets = (frame.css_links ?? [])
    .map((href) => `<link rel="stylesheet" href="${escapeAttr(href)}">`)
    .join('');
  const injected = `${sheets}${css ? `<style>${css}</style>` : ''}<style>${PLAYER_CSS}\nbody{position:relative;top:-${scroll}px;}</style>`;

  const ctx: Ctx = { fills: frame.fills, left: NODE_BUDGET, pageUrl };
  const tree = frame.tree;

  let body: string;
  if (!tree || tree.t !== 'el') {
    body = '';
  } else if ((tree.tag ?? '').toLowerCase() === 'html') {
    // The recorder roots at documentElement. Our injected assets go INSIDE the
    // page's own head when it has one — a style element is honored wherever it
    // lands, but head is where the page's own order keeps the cascade honest.
    const kids = tree.c ?? [];
    const head = kids.find((k) => k.t === 'el' && (k.tag ?? '').toLowerCase() === 'head');
    let inner = '';
    if (head) {
      inner = kids
        .map((k) => (k === head ? `<head>${injected}${(head.c ?? []).map((c) => renderNode(c, ctx, 1)).join('')}</head>` : renderNode(k, ctx, 1)))
        .join('');
    } else {
      inner = `<head>${injected}</head>` + kids.map((k) => renderNode(k, ctx, 1)).join('');
    }
    body = `<html${tree.class ? ` class="${escapeAttr(tree.class)}"` : ''}>${inner}</html>`;
  } else {
    body = `<html><head>${injected}</head><body>${renderNode(tree, ctx, 0)}</body></html>`;
  }

  return `<!doctype html>${body}`;
}
