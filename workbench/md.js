// Claude's answers as a page: a small Markdown reader for Ask and the Notebook.
// It builds DOM nodes only (never HTML text), so nothing in an answer can run as code.
// Covers: paragraphs, # headings, - and 1. lists, | tables |, ``` code, **bold**, `code`,
// and ```chart blocks, drawn as bars:
//   ```chart
//   {"title": "Users by first channel", "unit": "users", "labels": ["paid_social", "paid_other"],
//    "series": [{"name": "First", "values": [4696, 1390]}, {"name": "Latest", "values": [4717, 1371]}]}
//   ```
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
const NUM = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

/** **bold** and `code` inside a line; everything else stays text. */
export function inline(text) {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).filter(Boolean).map((p) => (p.length > 4 && p.startsWith('**') && p.endsWith('**') ? el('strong', { textContent: p.slice(2, -2) })
    : p.length > 2 && p.startsWith('`') && p.endsWith('`') ? el('code', { textContent: p.slice(1, -1) }) : p));
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const isSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
// A cell that is a number (with %, commas, a currency word or a count in brackets after it) is set right-aligned.
const numeric = (c) => /^[-+]?[$€£]?[\d,.]+(%|\s*\w{0,3})?(\s*\(.*\))?$/.test(c);

function table(head, rows) {
  const right = head.map((_, i) => rows.length > 0 && rows.every((r) => !r[i] || numeric(r[i])));
  return el('div', { className: 'md-table' }, el('table', {},
    el('thead', {}, el('tr', {}, ...head.map((c, i) => el('th', { scope: 'col', className: right[i] ? 'num' : '' }, ...inline(c))))),
    el('tbody', {}, ...rows.map((r) => el('tr', {}, ...head.map((_, i) => el(i === 0 ? 'th' : 'td', { ...(i === 0 ? { scope: 'row' } : {}), className: right[i] ? 'num' : '' }, ...inline(r[i] ?? ''))))))));
}

/** A checked chart spec, or null when it is not one. */
function chartSpec(text) {
  let c; try { c = JSON.parse(text); } catch { return null; }
  const ok = c && Array.isArray(c.labels) && c.labels.length > 0 && c.labels.length <= 30 && Array.isArray(c.series) && c.series.length > 0 && c.series.length <= 3
    && c.series.every((s) => Array.isArray(s.values) && s.values.length === c.labels.length && s.values.every((v) => v === null || Number.isFinite(v)));
  return ok ? c : null;
}

function chart(c) {
  const max = Math.max(...c.series.flatMap((s) => s.values.map((v) => v ?? 0)), 0) || 1;
  const unit = typeof c.unit === 'string' ? c.unit.slice(0, 20) : '';
  const show = (v) => (v == null ? '–' : unit === '%' ? `${NUM.format(v)}%` : `${NUM.format(v)}${unit ? ` ${unit}` : ''}`);
  return el('figure', { className: 'md-chart' },
    c.title && el('figcaption', { textContent: String(c.title).slice(0, 160) }),
    c.series.length > 1 && el('div', { className: 'md-legend' }, ...c.series.map((s, i) => el('span', { className: `md-key s${i}`, textContent: String(s.name ?? `Series ${i + 1}`).slice(0, 40) }))),
    el('div', { className: 'md-bars', role: 'list' }, ...c.labels.map((label, j) => el('div', { className: 'md-row', role: 'listitem' },
      el('span', { className: 'md-label', textContent: String(label).slice(0, 80), title: String(label) }),
      el('div', { className: 'md-group' }, ...c.series.map((s, i) => el('div', { className: 'md-line' },
        el('span', { className: `md-bar s${i}`, style: `width:${Math.max(0, ((s.values[j] ?? 0) / max) * 75)}%` /* 75%: room left for the value */ }),
        el('span', { className: 'md-val', textContent: show(s.values[j]), ariaLabel: `${c.series.length > 1 ? `${s.name}: ` : ''}${show(s.values[j])}` }))))))));
}

/** Markdown text → a list of nodes. */
export function render(text) {
  const lines = String(text).replace(/\r/g, '').split('\n'), out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = line.match(/^```\s*(\w*)/);
    if (fence) {
      const body = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
      i++;
      const spec = fence[1] === 'chart' && chartSpec(body.join('\n'));
      out.push(spec ? chart(spec) : el('pre', { className: 'md-pre' }, el('code', { textContent: body.join('\n') })));
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
      const head = cells(line), rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(table(head, rows));
      continue;
    }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) { out.push(el(`h${h[1].length + 2}`, { className: 'md-h' }, ...inline(h[2]))); i++; continue; }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line), items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) items.push(el('li', {}, ...inline(lines[i++].replace(/^\s*([-*]|\d+\.)\s+/, ''))));
      out.push(el(ordered ? 'ol' : 'ul', { className: 'md-list' }, ...items));
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^```|^#{1,3}\s|^\s*([-*]|\d+\.)\s+/.test(lines[i]) && !(lines[i].includes('|') && isSep(lines[i + 1] || ''))) para.push(lines[i++]);
    out.push(el('p', { className: 'md-p' }, ...para.flatMap((l, k) => (k ? [el('br'), ...inline(l)] : inline(l)))));
  }
  return out;
}
