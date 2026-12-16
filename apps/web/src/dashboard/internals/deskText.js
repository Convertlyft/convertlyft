// Owner, 17 Nov, on a long answer in "What they did": "the formatting of text is poor". The engine writes short
// paragraphs, "- " and "1. " lists, bold lead lines and `code` marks; these turn that text into blocks the side
// column draws (DeskSide's Answer). Pure, and it never produces HTML: every part is a string React escapes.
// ponytail: the few marks the engine writes, not Markdown; links, tables and nested lists stay as plain text.

/** @typedef {{ t: 'text' | 'code' | 'b', v: string }} Part */
/** @typedef {{ type: 'p' | 'h', parts: Part[] } | { type: 'ul' | 'ol', items: Part[][], start?: number } | { type: 'table', head: Part[][] | null, rows: Part[][][] }} Block */

// Owner, 17 Nov: a pane's answer came with a table. A run of "| … |" lines is one; a "|---|" rule under the first makes it
// the head.
const TABLE = /^\s*\|.*\|\s*$/;
const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => inlineParts(c.trim()));
const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBER = /^\s*(\d+)[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,4}\s+(.*)$/;
const BOLD_LINE = /^\s*\*\*([^*]+)\*\*\s*$/;

/** `code` and **bold** inside one line; a mark left open stays as it was written. @param {string} s @returns {Part[]} */
export function inlineParts(s) {
  const parts = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*/g;
  let at = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index > at) parts.push({ t: 'text', v: s.slice(at, m.index) });
    parts.push(m[1] !== undefined ? { t: 'code', v: m[1] } : { t: 'b', v: m[2] });
    at = re.lastIndex;
  }
  if (at < s.length) parts.push({ t: 'text', v: s.slice(at) });
  return parts;
}

/** An answer as paragraphs, headings and lists. @param {string} text @returns {Block[]} */
export function answerBlocks(text) {
  const blocks = [];
  let para = null; // the lines of the paragraph being read
  let list = null; // the list being read: { type, items: string[], start }
  let table = null; // the table's lines being read
  const flush = () => {
    if (para) blocks.push({ type: 'p', parts: inlineParts(para.join(' ')) });
    if (list) blocks.push({ type: list.type, items: list.items.map(inlineParts), ...(list.type === 'ol' ? { start: list.start } : {}) });
    if (table) {
      const headed = table.length > 1 && RULE.test(table[1]);
      const rows = table.filter((l) => !RULE.test(l)).map(cells);
      blocks.push({ type: 'table', head: headed ? rows[0] : null, rows: headed ? rows.slice(1) : rows });
    }
    para = null;
    list = null;
    table = null;
  };
  for (const line of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim()) { flush(); continue; }
    if (TABLE.test(line)) { if (!table) { flush(); table = []; } table.push(line); continue; }
    if (table) flush();
    const bullet = BULLET.exec(line);
    const number = bullet ? null : NUMBER.exec(line);
    const kind = bullet ? 'ul' : number ? 'ol' : null;
    if (kind) {
      if (!list || list.type !== kind) { flush(); list = { type: kind, items: [], start: number ? Number(number[1]) : 1 }; }
      list.items.push((bullet ? bullet[1] : number[2]).trim());
      continue;
    }
    const head = HEADING.exec(line) ?? BOLD_LINE.exec(line);
    if (head) { flush(); blocks.push({ type: 'h', parts: inlineParts(head[1].trim()) }); continue; }
    // an indented line under a list item carries on that item
    if (list && /^\s+/.test(line)) { list.items[list.items.length - 1] += ` ${line.trim()}`; continue; }
    if (list) flush();
    (para ??= []).push(line.trim());
  }
  flush();
  return blocks;
}
