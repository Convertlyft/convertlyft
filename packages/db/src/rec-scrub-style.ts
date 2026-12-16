import { scrubText, shapeMask } from './rec-scrub';

/**
 * CVL-386 (a): a style attribute's value, scrubbed for storage. It is CSS, the site's (as a <style> node's text, which
 * the rescrub leaves alone), but unlike a stylesheet it is set per element by the page's own script, so it can carry
 * the page's data. It never masks less than scrubText on the whole value (what master stores), with ONE relaxation:
 * where master masks a run that is exactly one lone CSS number of an ordinary property (not a --custom one, not inside
 * a url(), a quote or a comment), that number is kept, cut to at most 5 digits in all, 2 after the point
 * (`342.857142857px` → `342.85px`, `-1371.42857143px` → `-1371.4px`, `05012.34567px` → `05012px`). The one longer value
 * kept is `z-index: 2147483647` (int32 max, "always on top"), as z-index's whole value only (Orch 2 Nov).
 * CVL-386 (owner, 7 Nov): a wide-gamut colour, `color(display-p3 R G B)` (an SVG icon's fallback fill), keeps its
 * "3" and its three components as sent, when each is 0-1 with at most 6 decimals and they are the whole run.
 *   - Everything else is scrubText's: the parts above, a number with 6+ integer digits, a run of several numbers, and a
 *     run crossing a part's edge (`url(/a/050)1234567` is one run to master, so it stays masked).
 *   - A value whose escapes (`\34`), entities (`&#52;`) or non-ASCII digits (`４`, `٤`) hide a 9+ digit run is masked
 *     whole, as CSS numbers are ASCII.
 */
const PARTS = /url\((?:"[^"]*"|'[^']*'|[^)]*)\)?|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|\/\*[\s\S]*?(?:\*\/|$)/gi;
const DIGITS_RUN = /[+(]?\d[\d ().-]{5,}\d/g; // rec-scrub.ts's run
const LONG_RUN = /\d[\d ().-]{7,}\d/g; // 9+ characters, checked for 9+ digits
const NUMBER = /^(\d{1,5})(?:\.(\d+))?$/;
const PROPERTY = /^(\s*)(-?-?[a-z][a-z0-9-]*)(\s*:)/i;
const Z_TOP = /^(\s*)(2147483647)(\s*!\s*important)?\s*$/i;
const P3_PART = '(?:0?\\.\\d{1,6}|[01](?:\\.\\d{1,6})?)';
// Group 1 is the run master masks: "3 0.9216 0.0000 0.1059". An alpha after "/" is not part of it.
const P3 = new RegExp(`color\\(\\s*display-p(3\\s+${P3_PART}\\s+${P3_PART}\\s+${P3_PART})(?=\\s*(?:\\/\\s*${P3_PART}\\s*)?\\))`, 'gi');
const HOLD = '\u0001'; // a kept number's place while scrubText reads the rest: no rule of scrubText matches it

/** The text a reader sees: escapes and entities decoded, NFKC, every other script's decimal digit as an ASCII digit. */
function decoded(text: string): string {
  const cp = (n: number) => (Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
  return text
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h: string) => cp(parseInt(h, 16)))
    .replace(/&#(x[0-9a-f]+|\d+);?/gi, (_, n: string) => cp(n[0] === 'x' || n[0] === 'X' ? parseInt(n.slice(1), 16) : Number(n)))
    .normalize('NFKC')
    .replace(/(?![0-9])\p{Nd}/gu, '9');
}

/** Decoding shows a 9+ digit run the raw text does not hold as a run: masked whole. (NFKC of a letter, 𝒜 → A, shows none.) */
const runs = (text: string) => [...text.matchAll(LONG_RUN)].map((m) => m[0].replace(/\D/g, '')).filter((d) => d.length >= 9);
const hidesDigits = (text: string) => {
  const seen = runs(text);
  return runs(decoded(text)).some((d) => !seen.includes(d));
};

/** A kept value, by its place in the whole style value: [start, end, what is stored there when master masked it]. */
type Kept = [number, number, string];

/** The number as stored: at most 5 digits in all, at most 2 of them after the point. */
function cut(int: string, frac: string | undefined): string {
  const room = Math.min(2, 5 - int.length);
  return frac && room > 0 ? `${int}.${frac.slice(0, room)}` : int;
}

/** An ordinary property's value at `base`: each lone CSS number of ≤ 5 integer digits is held aside, the rest scrubbed. */
function declarationValue(text: string, base: number, kept: Kept[]): string {
  // Where each display-p3 colour's run ends (group 1 closes the match): a run is kept only when it is exactly one.
  const p3 = [...text.matchAll(P3)].map((m) => [m.index! + m[0].length - m[1]!.length, m.index! + m[0].length]);
  const held = text.replace(DIGITS_RUN, (run, at: number) => {
    if (p3.some(([a, b]) => a === at && b === at + run.length)) {
      kept.push([base + at, base + at + run.length, run]);
      return HOLD.repeat(run.length);
    }
    const lead = /^[+(]/.test(run) ? run[0]! : '';
    const n = NUMBER.exec(run.slice(lead.length));
    if (!n || lead === '+' || /[\w.#]/.test(text[at - 1] ?? '') || /[\d.]/.test(text[at + run.length] ?? '')) return run;
    const start = base + at + lead.length;
    kept.push([start, start + run.length - lead.length, cut(n[1]!, n[2])]);
    return lead + HOLD.repeat(run.length - lead.length);
  });
  // scrubText keeps every length (in UTF-16 units, as every index here), so each held number is put back where it was.
  const out = scrubText(held);
  let back = '';
  for (let i = 0; i < out.length; i++) back += out[i] === HOLD ? text[i] : out[i];
  return back;
}

export function scrubStyle(value: string): string {
  // Checked whole first: an entity's own ';' would otherwise split it across declarations.
  if (hidesDigits(value)) return shapeMask(value);
  const kept: Kept[] = [];
  let property = ''; // the declaration being read: '' before a name, '--…' for a custom one
  let valueAt = 0; // where its value starts in the whole style value
  const bare = (text: string, base: number) => {
    let at = base;
    return text.split(/(;)/).map((piece) => {
      const start = at;
      at += piece.length;
      if (piece === ';') {
        property = '';
        return piece;
      }
      if (hidesDigits(piece)) return shapeMask(piece);
      const m = PROPERTY.exec(piece);
      let head = '';
      let rest = piece;
      if (m) {
        property = m[2]!.toLowerCase();
        head = m[1]! + scrubText(m[2]!) + m[3]!;
        rest = piece.slice(m[0].length);
      }
      const restAt = start + head.length;
      if (m) valueAt = restAt;
      // The sentinel only as the declaration's WHOLE value, read in the original (a url() or a quote splits a piece).
      const z = property === 'z-index' && restAt === valueAt && Z_TOP.test(value.slice(valueAt).split(';')[0]!) ? Z_TOP.exec(rest) : null;
      if (z) {
        kept.push([restAt + z[1]!.length, restAt + z[1]!.length + 10, z[2]!]);
        return head + rest;
      }
      return head + (property && !property.startsWith('--') ? declarationValue(rest, restAt, kept) : scrubText(rest));
    }).join('');
  };
  let out = '';
  let last = 0;
  for (const m of value.matchAll(PARTS)) {
    out += bare(value.slice(last, m.index), last);
    out += hidesDigits(m[0]) ? shapeMask(m[0]) : scrubText(m[0]);
    last = m.index! + m[0].length;
  }
  out += bare(value.slice(last), last);

  // Never less than master: wherever scrubText on the whole value masks, so does this, unless master's masked run is
  // exactly one kept value (its lead "(" aside). A run crossing a part's edge, or holding a kept number and more, is
  // masked whole, as master stores it.
  const master = scrubText(value);
  // Every step keeps the length in UTF-16 units; were that ever not so, master's own output is stored (never less).
  if (out.length !== value.length || master.length !== value.length) return master;
  const honoured: Kept[] = [];
  for (const r of value.matchAll(DIGITS_RUN)) {
    if (r[0][0] === '+') continue;
    const s = r.index! + (r[0][0] === '(' ? 1 : 0);
    const k = kept.find(([a, b]) => a === s && b === r.index! + r[0].length);
    if (k && master[s] === '•') honoured.push(k);
  }
  const inHonoured = (i: number) => honoured.some(([a, b]) => i >= a && i < b);
  // By UTF-16 unit, as master's indexes are: an emoji (two units) before a run must not shift the mask (Orch r2).
  let merged = '';
  for (let i = 0; i < out.length; i++) merged += master[i] === '•' && value[i] !== '•' && !inHonoured(i) ? '•' : out[i];
  // Then each honoured number is cut, from the end so the places before it hold.
  for (const [a, b, stored] of honoured.sort((x, y) => y[0] - x[0])) merged = merged.slice(0, a) + stored + merged.slice(b);
  return merged;
}
