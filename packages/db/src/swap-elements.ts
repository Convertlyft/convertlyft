/**
 * G3 (SPEED-SCALE-BUILD): the parts of a live page an owner can pick for a
 * test, each with a selector they never have to see or type.
 *
 * Only what can be pointed at UNIQUELY is offered, because a selector that
 * matches two elements changes both: the main headline when there is one
 * `<h1>`, a heading or button with an `id`, and a link whose address appears
 * once. Everything else waits for the point-and-click picker (G7).
 *
 * A regex read of server HTML, not a DOM: it sees what the server sent, which
 * is what the tag sees before paint. Script and style bodies are dropped first
 * so markup inside a string literal is never offered.
 * ponytail: regex over HTML — a real parser only if pages with odd markup show
 * up missing elements.
 */
export interface PageElement {
  readonly selector: string;
  readonly kind: 'Main headline' | 'Heading' | 'Link' | 'Button';
  /** The words on it today — every variant starts as a copy of these. */
  readonly text: string;
}

const MAX_ELEMENTS = 40;
const MAX_TEXT = 160;

// The named entities pages actually carry (typography, arrows, symbols). Numeric references are
// decoded generally; an unknown name is left as written rather than guessed.
// ponytail: a short table, not the full HTML5 list (2,231 names); add a name when a page shows one.
const ENTITIES: Record<string, string> = {
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', laquo: '«', raquo: '»', sbquo: '‚', bdquo: '„',
  mdash: '—', ndash: '–', hellip: '…', middot: '·', bull: '•', times: '×', divide: '÷',
  rarr: '→', larr: '←', uarr: '↑', darr: '↓', harr: '↔', check: '✓',
  copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', para: '¶', sect: '§',
  euro: '€', pound: '£', yen: '¥', cent: '¢',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (m, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[ref] ?? m;
  });
}

function textOf(inner: string): string {
  return decodeEntities(inner.replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
}

const cssString = (value: string): string => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const ID_RE = /^[A-Za-z][\w-]*$/;

export function pageElements(html: string): PageElement[] {
  const body = html.replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, '');
  const found: Array<{ at: number; tag: string; attrs: string; text: string }> = [];
  const re = /<(h1|h2|h3|a|button)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    const text = textOf(m[3] ?? '');
    if (text === '' || text.length > MAX_TEXT) continue;
    found.push({ at: m.index, tag: m[1]!.toLowerCase(), attrs: m[2] ?? '', text });
  }
  const count = (pred: (f: (typeof found)[number]) => boolean): number => found.filter(pred).length;
  const out: PageElement[] = [];
  for (const f of found) {
    const id = attr(f.attrs, 'id');
    const usableId = id !== null && ID_RE.test(id) && count((g) => attr(g.attrs, 'id') === id) === 1;
    if (f.tag === 'h1') {
      if (count((g) => g.tag === 'h1') === 1) out.push({ selector: 'h1', kind: 'Main headline', text: f.text });
      else if (usableId) out.push({ selector: `#${id}`, kind: 'Heading', text: f.text });
    } else if (f.tag === 'h2' || f.tag === 'h3' || f.tag === 'button') {
      if (usableId) out.push({ selector: `#${id}`, kind: f.tag === 'button' ? 'Button' : 'Heading', text: f.text });
    } else {
      const href = attr(f.attrs, 'href');
      if (usableId) {
        out.push({ selector: `#${id}`, kind: 'Link', text: f.text });
      } else if (
        href &&
        href !== '/' &&
        !/^(#|javascript:|mailto:|tel:)/i.test(href) &&
        count((g) => g.tag === 'a' && attr(g.attrs, 'href') === href) === 1
      ) {
        out.push({ selector: `a[href="${cssString(href)}"]`, kind: 'Link', text: f.text });
      }
    }
    if (out.length >= MAX_ELEMENTS) break;
  }
  return out;
}
