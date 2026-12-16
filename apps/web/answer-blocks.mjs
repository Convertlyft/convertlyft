// The answer markup, read once (DESIGN v2 D8).
//
// ONE PARSER, TWO EMITTERS. The model's prose carries a deliberately tiny
// line grammar — `## ` and `### ` text-only headings, `- ` list items,
// `**bold**` inline — and nothing else. This module turns the server's
// `parts` (text runs and server-rendered cite runs, in order) into blocks;
// the React answer renders the blocks, and the public share page emits
// escaped HTML from the same blocks. Two surfaces, one reading of every line.
//
// NO MARKDOWN ENGINE, NO HTML. Everything that is not one of the three
// markers above is a text run, verbatim — a `<img …>` in the model's text is
// the characters `<img …>`, and a cite run's value is whatever the server
// rendered, untouched. Plain ESM with no imports so the share function can
// load it under Vercel's node runtime as-is.
//
// ONE EXCEPTION, SUBTRACTIVE. A model writes `/start` in backticks out of
// habit, and D8 has no code run — so a paired backtick is dropped and the
// text between reads as text: /start, in the same face as the words around
// it. Nothing is added; a lone backtick stays the character it is.

/** `[{t:'text',s}|{t:'cite',id,s}]` → lines, each a list of runs. Cite runs
 *  are atomic; text runs split on newlines. */
function toLines(parts) {
  const lines = [[]];
  for (const part of parts) {
    if (part.t === 'cite') {
      lines[lines.length - 1].push({ t: 'cite', id: part.id, s: String(part.s ?? '') });
      continue;
    }
    const pieces = String(part.s ?? '').split('\n');
    pieces.forEach((piece, i) => {
      if (i > 0) lines.push([]);
      if (piece !== '') lines[lines.length - 1].push({ t: 'text', s: piece });
    });
  }
  return lines;
}

/** The block type a line's leading text names, and the text with the marker
 *  removed. `##` glued to a word is prose, not a heading. */
function classify(runs) {
  const first = runs[0];
  if (!first || first.t !== 'text') return { type: 'p', runs };
  const m = /^(##|###|-)\s+/.exec(first.s);
  if (!m) return { type: 'p', runs };
  const rest = first.s.slice(m[0].length);
  const type = m[1] === '##' ? 'h2' : m[1] === '###' ? 'h3' : 'li';
  const tail = rest === '' ? runs.slice(1) : [{ t: 'text', s: rest }, ...runs.slice(1)];
  return { type, runs: tail };
}

/** Backticks, paired left to right across the whole line, are removed; the
 *  text between them is plain text, never a code run. An odd marker at the
 *  end has no partner and stays on the page. Cite runs are untouched. */
function stripCode(runs) {
  const markers = runs.reduce((n, r) => (r.t === 'text' ? n + (r.s.split('`').length - 1) : n), 0);
  const paired = markers - (markers % 2);
  let seen = 0;
  return runs.map((run) => {
    if (run.t !== 'text') return run;
    const pieces = run.s.split('`');
    let s = pieces[0];
    for (let i = 1; i < pieces.length; i += 1) {
      if (seen < paired) seen += 1;
      else s += '`';
      s += pieces[i];
    }
    return { t: 'text', s };
  });
}

/** Bold markers, paired left to right across the whole line. An odd marker
 *  at the end has no partner and stays on the page as the two characters it
 *  is. Cite runs sit inside a bold span without becoming bold themselves. */
function applyBold(runs) {
  const markers = runs.reduce(
    (n, r) => (r.t === 'text' ? n + (r.s.split('**').length - 1) : n),
    0,
  );
  const paired = markers - (markers % 2);
  const out = [];
  let seen = 0;
  let bold = false;
  const push = (t, s) => {
    if (s === '') return;
    const last = out[out.length - 1];
    if (last && last.t === t && t !== 'cite') last.s += s;
    else out.push({ t, s });
  };
  for (const run of runs) {
    if (run.t === 'cite') {
      out.push({ t: 'cite', id: run.id, s: run.s });
      continue;
    }
    const pieces = run.s.split('**');
    pieces.forEach((piece, i) => {
      if (i > 0) {
        if (seen < paired) {
          bold = !bold;
          seen += 1;
        } else {
          push(bold ? 'b' : 'text', '**');
        }
      }
      push(bold ? 'b' : 'text', piece);
    });
  }
  return out;
}

/**
 * The blocks an answer is made of.
 *
 * `parts` is the server's ordered run list. When it is empty (an old row, a
 * buffered body that never carried it, the router lane) the flat `answer` is
 * read instead, as text runs only — no cite run is ever invented client-side.
 *
 * @returns {Array<{type:'h2'|'h3'|'p'|'li', runs:Array<{t:'text'|'b',s:string}|{t:'cite',id:string,s:string}>}>}
 */
export function blocksFrom(parts, answer) {
  const source =
    Array.isArray(parts) && parts.length > 0 ? parts : [{ t: 'text', s: String(answer ?? '') }];
  const blocks = [];
  for (const line of toLines(source)) {
    if (line.length === 0) continue;
    const { type, runs } = classify(line);
    const styled = applyBold(stripCode(runs));
    if (styled.length === 0) continue;
    blocks.push({ type, runs: styled });
  }
  return blocks;
}
