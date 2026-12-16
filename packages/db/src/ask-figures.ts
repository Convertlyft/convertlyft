/**
 * CVL-643 (Ask S0) — THE INVENTED-NUMBER CHECKER. Pure: text and tool rows in, a verdict per figure out.
 *
 * SHARED MODULE (CVL-648, Ask S4). Moved here verbatim from scripts/ask-kill-test/invented-numbers.ts at PR #1865's
 * 8d12ee151, so the kill-test harness (S0) and the worker's tool check (S4, ask-tool-gate.ts: a workspace figure inside
 * a search query or a fetch URL blocks the call) run one checker. When both have landed, S0's file becomes
 * `export * from '../../packages/db/src/ask-figures'`. Change the logic here, never in a copy.
 *
 * G2 (owner, 10-31): an invented number is a figure not found in a tool result in that answer's own step trail.
 * The ticket's rules, each one a branch below:
 *   - a figure matches only a value of the SAME KIND (count, rate, money, date; durations are their own kind,
 *     so "12 seconds" never matches a count of 12), at the precision the answer SHOWS (0.4% matches 0.004,
 *     94% matches 0.9438, 1,200 does not match 1,234, 1.2k does);
 *   - digits inside ids, handles, links and timestamps are never a match, in the answer or in a result;
 *   - figures from the question, the window's dates and list positions are exempt;
 *   - a derived figure counts only when the server computed it: matching is against values a tool returned
 *     (a server delta or a shown "274% vs prior" counts); a share, a difference or a total the model worked
 *     out itself is not in any result and is flagged;
 *   - every figure comes back with its sentence, so a flagged one can be read in place.
 *
 * Unit conversions are not derivations: a fraction shown as a percent and milliseconds shown as seconds are
 * the same value. Spelled-out numbers ("two sign-ups") and clock times ("05:24") are not read as figures.
 */

export type Kind = 'count' | 'rate' | 'money' | 'date' | 'duration' | 'period' | 'position';
export interface Day { y: number | null; m: number; d: number }
export interface Figure {
  raw: string;
  kind: Kind;
  /** Rates in percent, money in its unit, durations in seconds, counts as counted. Null for a date. */
  value: number | null;
  decimals: number;
  /** The width of the last shown digit, in `value`'s unit: a match lies within half of it. */
  step: number;
  date: Day | null;
  index: number;
}
/** `transport`: our MCP door failed (no answer, a 5xx, a broken reply), not the tool: the read never happened. */
export interface ToolRow { tool: string; args: Record<string, unknown>; result: string; error?: boolean; turn?: number; transport?: boolean }
export type Status = 'found' | 'invented' | 'exempt_question' | 'exempt_window' | 'exempt_position';
/** `found` is the first row that backs the figure; `matches` is every row that does (a value can coincide). */
export interface Source { tool: string; path: string; row?: number }
export interface CheckedFigure extends Figure { status: Status; sentence: string; found?: Source; matches?: Source[] }
export interface CheckInput { answer: string; questions: string[]; trail: ToolRow[]; /** The run's day, YYYY-MM-DD (UTC). */ today: string }
export interface CheckResult { figures: CheckedFigure[]; invented: CheckedFigure[] }

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const ORD = '(?:st|nd|rd|th)?';
const NUM = '(\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.(\\d+))?';
const PRE = '(?<![\\w.,])';
const monthOf = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;
const num = (int: string, frac?: string) => Number(int.replace(/,/g, '') + (frac ? `.${frac}` : ''));
const dec = (frac?: string) => (frac ? frac.length : 0);
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, bn: 1e9, billion: 1e9 };
const DURATION: Record<string, number> = { ms: 0.001, millisecond: 0.001, s: 1, sec: 1, second: 1, min: 60, minute: 60, h: 3600, hr: 3600, hour: 3600 };
const durUnit = (u: string) => DURATION[u.toLowerCase().replace(/s$/, '')] ?? DURATION[u.toLowerCase()] ?? 1;
const scale = (s: string) => (s ? SCALE[s.toLowerCase()] ?? 1 : 1);

/** A match's groups, an absent optional group as ''. */
type Groups = [string, string, string, string, string, string];
type Rule = { re: RegExp; emit: (m: Groups) => Omit<Figure, 'index' | 'raw'>[] | null };
const fig = (kind: Kind, value: number | null, decimals: number, step: number, date: Day | null = null) => ({ kind, value, decimals, step, date });
const day = (y: string | undefined, m: number, d: string): Day => ({ y: y ? Number(y) : null, m, d: Number(d) });

/** Spans that are never figures. They are blanked first, so nothing inside them can match later. */
const IGNORE: RegExp[] = [
  /https?:\/\/\S+|\bwww\.\S+/gi,
  /\b[\w-]+\.(?:com|ai|io|net|org|co|ae|uk|app|dev)\b(?:\/\S*)?/gi,
  /(?<![\w)])\/[A-Za-z0-9_\-./%?=&#]+/g,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{10,}\b/g,
];

/** In order: the first rule to claim a span owns it. */
const RULES: Rule[] = [
  // An ISO date or timestamp: its date counts, its clock digits never do.
  { re: /\b((?:19|20)\d\d)-(\d\d)-(\d\d)(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?\b/g, emit: (m) => [fig('date', null, 0, 1, day(m[1], Number(m[2]), m[3]))] },
  { re: /\b\d{1,2}:\d\d(?::\d\d)?\b/g, emit: () => null },
  // 24 Oct · 23–29 Oct · the 26th of October · 24 October 2026
  { re: new RegExp(`\\b(\\d{1,2})${ORD}(?:\\s*(?:–|-|to)\\s*(\\d{1,2})${ORD})?\\s+(?:of\\s+)?${MONTH}\\b(?:,?\\s+((?:19|20)\\d\\d))?`, 'gi'),
    emit: (m) => [m[1], m[2]].filter(Boolean).map((d) => fig('date', null, 0, 1, day(m[4], monthOf(m[3]), d as string))) },
  // October 24 · Oct 24, 2026 · Oct 23–29
  { re: new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})${ORD}(?:\\s*(?:–|-|to)\\s*(\\d{1,2})${ORD})?(?:,?\\s+((?:19|20)\\d\\d))?\\b`, 'gi'),
    emit: (m) => [m[2], m[3]].filter(Boolean).map((d) => fig('date', null, 0, 1, day(m[4], monthOf(m[1]), d as string))) },
  // [removed when published: a note that named a real site or a private business detail]
  { re: new RegExp(`(?:US\\$|\\$|€|£|\\b(?:AED|USD|EUR|GBP|SAR|Dhs?)\\.?\\s?)${NUM}(?:\\s?(k|m|bn)\\b)?`, 'gi'),
    emit: (m) => { const s = scale(m[3]); return [fig('money', num(m[1], m[2]) * s, dec(m[2]), 10 ** -dec(m[2]) * s)]; } },
  { re: new RegExp(`${PRE}${NUM}\\s?(AED|USD|EUR|GBP|SAR|dirhams?|dollars?|euros?|pounds?)\\b`, 'gi'), emit: (m) => [fig('money', num(m[1], m[2]), dec(m[2]), 10 ** -dec(m[2]))] },
  // [removed when published: a note that named a real site or a private business detail]
  { re: /(?<![\w.])(\d+)\s?m(?:in)?\s?(\d+)\s?s\b/g, emit: (m) => [fig('duration', Number(m[1]) * 60 + Number(m[2]), 0, 1)] },
  { re: new RegExp(`${PRE}${NUM}\\s?(ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|h|hrs?|hours?)\\b`, 'gi'),
    emit: (m) => { const u = durUnit(m[3]); return [fig('duration', num(m[1], m[2]) * u, dec(m[2]), 10 ** -dec(m[2]) * u)]; } },
  { re: new RegExp(`${PRE}(\\d+)\\s?(days?|weeks?|months?|years?)\\b`, 'gi'), emit: (m) => [fig('period', Number(m[1]), 0, 1)] },
  { re: new RegExp(`${PRE}[-+−]?${NUM}\\s?(%|per ?cent\\b|percentage points?\\b|pts?\\b|points?\\b)`, 'gi'), emit: (m) => [fig('rate', num(m[1], m[2]), dec(m[2]), 10 ** -dec(m[2]))] },
  // List positions: a line's "1." or "2)", "#3", "Step 4", "top 3", an ordinal not beside a month.
  { re: /(?:^|(?<=\|))[ \t]*(\d{1,2})[.)](?=\s)/gm, emit: (m) => [fig('position', Number(m[1]), 0, 1)] },
  { re: /(?<![\w&])#(\d+)\b/g, emit: (m) => [fig('position', Number(m[1]), 0, 1)] },
  { re: /\b(?:step|top)\s+(\d+)\b/gi, emit: (m) => [fig('position', Number(m[1]), 0, 1)] },
  { re: /(?<![\w.])(\d+)(?:st|nd|rd|th)\b/g, emit: (m) => [fig('position', Number(m[1]), 0, 1)] },
  { re: /(?<![\w.,])((?:19|20)\d\d)(?![\w.,%])/g, emit: (m) => [fig('date', null, 0, 1, { y: Number(m[1]), m: 0, d: 0 })] },
  { re: new RegExp(`${PRE}[-+−]?${NUM}(?:\\s?(k|K|m|M|bn|thousand|million|billion)\\b)?(?![\\w%])`, 'g'),
    emit: (m) => { const s = scale(m[3]); return [fig('count', num(m[1], m[2]) * s, dec(m[2]), 10 ** -dec(m[2]) * s)]; } },
];

/** Every figure in a text, in reading order. */
export function extractFigures(text: string): Figure[] {
  // One character for one, so every offset still points into `text`: markdown marks out, every dash a hyphen.
  const src = text.replace(/[`*_]/g, ' ').replace(/[‐-―−]/g, '-');
  const taken = new Uint8Array(src.length);
  const free = (a: number, b: number) => { for (let i = a; i < b; i++) if (taken[i]) return false; return true; };
  const take = (a: number, b: number) => taken.fill(1, a, b);
  const out: Figure[] = [];
  // A table whose first header cell is "#", "Rank", "No." or empty: that column's numbers are positions.
  let offset = 0, rankTable = false, inTable = false;
  for (const line of src.split('\n')) {
    const isRow = /^\s*\|/.test(line);
    if (!isRow) inTable = false;
    else if (!inTable) { inTable = true; rankTable = /^\s*\|\s*(#|rank|no\.?|position|step)?\s*\|/i.test(line); }
    else if (rankTable) {
      const m = /^\s*\|\s*(\d{1,2})\s*\|/.exec(line);
      if (m?.[1]) { const a = offset + m[0].indexOf(m[1]); take(a, a + m[1].length); out.push({ ...fig('position', Number(m[1]), 0, 1), raw: m[1], index: a }); }
    }
    offset += line.length + 1;
  }
  // ISO dates first (a timestamp looks like a handle to IGNORE), then the spans that are never figures.
  for (const [i, r] of RULES.entries()) {
    if (i === 1) for (const re of IGNORE) for (const m of src.matchAll(re)) take(m.index, m.index + m[0].length);
    r.re.lastIndex = 0;
    for (let m = r.re.exec(src); m; m = r.re.exec(src)) {
      const lead = m[0].length - m[0].trimStart().length;
      const a = m.index + lead, b = m.index + m[0].length;
      if (b === a || !free(a, b)) { if (m[0].length === 0) r.re.lastIndex++; continue; }
      take(a, b);
      const groups = Array.from({ length: 6 }, (_, i) => m?.[i] ?? '') as Groups;
      for (const f of r.emit(groups) ?? []) out.push({ ...f, raw: text.slice(a, b).trim(), index: a });
    }
  }
  return out.sort((x, y) => x.index - y.index);
}

// --- the evidence: every value the trail's tool results hold, with its kind ---------------------------------

/** `row`: the trail row's index, stamped once the row is walked. */
interface Value { kind: Kind; value: number | null; date: Day | null; tool: string; path: string; row?: number }
const ID_KEY = /(^|_)(id|ids|uuid|handle|hash|sha|token|token_id|receipt_id|receipt_url|session_id|version|key_id|cursor)$|^(handle|cursor|etag)$/i;
const SCHEMA_KEY = /^(inputSchema|input_schema|outputSchema|output_schema)$/;
const EPOCH_KEY =/(_at|^ts|_ts|timestamp|^time)$/i;
const GENERIC = /^(value|previous|current|prior|total|amount|count|n|delta|change|display|v|now|then)$/i;
/**
 * Rate and money keys by their WORDS, never a substring: `conversions` is a count (it held "conversion"),
 * `feedback_count` is a count (it held "fee"). A word is a run of letters or digits: crash_free_rate → rate.
 */
const RATE_WORDS = new Set(['rate', 'rates', 'share', 'pct', 'percent', 'percentage', 'ratio', 'ctr', 'pt']);
const MONEY_WORDS = new Set(['revenue', 'amount', 'price', 'prices', 'cost', 'costs', 'aov', 'spend', 'money', 'subtotal', 'fee', 'fees', 'usd', 'aed', 'eur', 'gbp']);
const MONEY_PAIRS = new Set(['order value', 'basket value', 'sales value']);
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const RATE_HINT = { test: (s: string) => words(s).some((w) => RATE_WORDS.has(w)) };
const MONEY_HINT = { test: (s: string) => { const w = words(s); return w.some((x) => MONEY_WORDS.has(x)) || w.slice(1).some((x, i) => MONEY_PAIRS.has(`${w[i]} ${x}`)); } };
/** A unit anywhere in the key as its own word: engaged_ms_median, median_seconds_from_previous, lag_s. */
const DUR_HINT: [RegExp, number][] = [[/(^|_)ms(_|$)|millis/i, 0.001], [/(^|_)(sec|secs|seconds)(_|$)|_s$/i, 1], [/(^|_)(min|mins|minutes)(_|$)/i, 60], [/(^|_)(hours)(_|$)|_h$/i, 3600]];

/** Keys under which a tool hands the caller's own words back (cvl_check_claim's sentence and offending span). */
const ECHO_KEY = /^(sentence|offending_span|query|input|text|echo)$/i;

const figureKey = (f: Figure) => (f.date ? `date:${f.date.y ?? ''}-${f.date.m}-${f.date.d}` : `${f.kind}:${f.value}`);

function walk(node: unknown, path: string, key: string, parent: string, tool: string, out: Value[], ctx: { money?: boolean; display?: Figure[]; hints?: string; echo?: string[]; echoFigures?: Set<string> }): void {
  if (node === null || typeof node === 'boolean') return;
  if (typeof node === 'string') {
    // The model's own words coming back are not the server's evidence for them.
    const echoed = (ctx.echo ?? []).some((a) => a.includes(node));
    if (echoed && (node.length >= 8 || ECHO_KEY.test(key))) return;
    // Figure by figure too: a server's corrected sentence restates the model's other figures, and those are the
    // model's words coming back, not the server's. Only what the row's own arguments did not already say counts.
    const said = ctx.echoFigures;
    for (const f of extractFigures(node)) if (!said?.has(figureKey(f))) out.push(asValue(f, tool, path));
    return;
  }
  if (typeof node === 'number') {
    if (!Number.isFinite(node)) return;
    const hint = `${GENERIC.test(key) ? `${parent} ` : ''}${key} ${GENERIC.test(key) ? ctx.hints ?? '' : ''}`;
    if (EPOCH_KEY.test(key) && node > 1e9) return;
    const shown = ctx.display?.find((f) => f.kind !== 'position' && f.kind !== 'period');
    if (shown?.kind === 'rate') out.push(...rates(node, shown).map((v) => ({ kind: 'rate' as Kind, value: v, date: null, tool, path })));
    else if (shown?.kind === 'duration') out.push({ kind: 'duration', value: node * unitFromShown(node, shown), date: null, tool, path });
    else if (shown?.kind === 'money' || ctx.money || MONEY_HINT.test(hint)) out.push({ kind: 'money', value: node, date: null, tool, path });
    else if (RATE_HINT.test(hint)) out.push(...[node, node * 100].map((v) => ({ kind: 'rate' as Kind, value: v, date: null, tool, path })));
    else {
      const unit = DUR_HINT.find(([re]) => re.test(key) || (GENERIC.test(key) && re.test(parent)));
      out.push(unit ? { kind: 'duration', value: node * unit[1], date: null, tool, path } : { kind: 'count', value: node, date: null, tool, path });
    }
    return;
  }
  if (Array.isArray(node)) { node.forEach((v, i) => walk(v, `${path}[${i}]`, key, parent, tool, out, ctx)); return; }
  if (typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  const display = typeof obj.display === 'string' ? extractFigures(obj.display) : undefined;
  const hints = ['key', 'label', 'name', 'metric'].map((k) => obj[k]).filter((v) => typeof v === 'string').join(' ');
  const inner = { money: typeof obj.currency === 'string', display, hints, ...(ctx.echo ? { echo: ctx.echo } : {}), ...(ctx.echoFigures ? { echoFigures: ctx.echoFigures } : {}) };
  for (const [k, v] of Object.entries(obj)) {
    // Ids, and a tool's input schema (its limits and defaults describe the tool, not the site).
    if (ID_KEY.test(k) || SCHEMA_KEY.test(k)) continue;
    walk(v, path ? `${path}.${k}` : k, k, key, tool, out, inner);
  }
}

/** A rate value beside its shown percent: a fraction when ×100 reads as the display, else as it is. */
function rates(v: number, shown: Figure): number[] {
  if (shown.value === null) return [v, v * 100];
  return Math.abs(v * 100 - shown.value) <= Math.abs(v - shown.value) ? [v * 100] : [v];
}
/** Seconds per unit of a raw duration, read off the display beside it ("12s" beside 11518 says ms). */
function unitFromShown(v: number, shown: Figure): number {
  for (const u of [1, 0.001, 60, 3600]) if (shown.value !== null && Math.abs(v * u - shown.value) <= shown.step / 2 + 1e-9) return u;
  return 1;
}
const asValue = (f: Figure, tool: string, path: string): Value => ({
  kind: f.kind === 'position' || f.kind === 'period' ? 'count' : f.kind, value: f.value, date: f.date, tool, path,
});

const argStrings = (n: unknown): string[] =>
  typeof n === 'string' ? [n] : Array.isArray(n) ? n.flatMap(argStrings) : n && typeof n === 'object' ? Object.values(n).flatMap(argStrings) : [];

export function evidenceValues(trail: ToolRow[]): Value[] {
  const out: Value[] = [];
  for (const [i, r] of trail.entries()) {
    const start = out.length;
    walkRow(out, start, i, r);
  }
  return out;
}

/** One row's values onto `out`, each stamped with the row's index `i`. */
function walkRow(out: Value[], start: number, i: number, r: ToolRow): void {
  {
    let parsed: unknown;
    try { parsed = JSON.parse(r.result); } catch { parsed = undefined; }
    if (parsed === undefined || typeof parsed !== 'object' || parsed === null) {
      for (const f of extractFigures(r.result)) out.push(asValue(f, r.tool, ''));
    } else {
      const echo = argStrings(r.args);
      walk(parsed, '', '', '', r.tool, out, { echo, echoFigures: new Set(echo.flatMap((a) => extractFigures(a).map(figureKey))) });
    }
  }
  for (let k = start; k < out.length; k++) (out[k] as Value).row = i;
}

// --- the verdict ---------------------------------------------------------------------------------------------

const sameDay = (a: Day, b: Day) => (a.m === 0 ? a.y === b.y : a.m === b.m && a.d === b.d && (a.y === null || b.y === null || a.y === b.y));
const near = (a: number, b: number, step: number) => Math.abs(Math.abs(a) - Math.abs(b)) <= step / 2 + 1e-9;
const isoDay = (s: string): Day | null => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(s); return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null; };
const toUtc = (d: Day) => Date.UTC(d.y ?? 2000, d.m - 1, d.d);
const shift = (d: Day, days: number): Day => { const t = new Date(toUtc(d) + days * 864e5); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; };
const WINDOW_ARG = /^(from|to|since|until|start|end|date|day|start_date|end_date)$/i;

/** The window's dates: the run day and the last closed day, every date a tool was asked for, and each window's length. */
function windowsOf(trail: ToolRow[], today: string): { days: Day[]; lengths: Set<number> } {
  const t = isoDay(today);
  const days: Day[] = t ? [t, shift(t, -1)] : [];
  const lengths = new Set<number>();
  const span = (o: Record<string, unknown>) => {
    const a = typeof o.from === 'string' ? isoDay(o.from) : null, b = typeof o.to === 'string' ? isoDay(o.to) : null;
    if (a && b) lengths.add(Math.round((toUtc(b) - toUtc(a)) / 864e5) + 1);
  };
  const scan = (n: unknown): void => {
    if (Array.isArray(n)) n.forEach(scan);
    else if (n && typeof n === 'object') { span(n as Record<string, unknown>); Object.values(n).forEach(scan); }
  };
  // Arguments at any depth: cvl_call_read nests the real tool's arguments one level down.
  const asked = (n: unknown): void => {
    if (Array.isArray(n)) { n.forEach(asked); return; }
    if (!n || typeof n !== 'object') return;
    for (const [k, v] of Object.entries(n)) {
      if (WINDOW_ARG.test(k) && typeof v === 'string') { const d = isoDay(v); if (d) days.push(d); } else asked(v);
    }
    span(n as Record<string, unknown>);
  };
  for (const r of trail) {
    asked(r.args ?? {});
    try { scan(JSON.parse(r.result)); } catch { /* a text result names no window */ }
  }
  return { days, lengths };
}

/** Sentences with their offsets: split at line breaks and at . ! ? before a space, never inside 0.4 or a "1." marker. */
function sentenceAt(text: string, index: number): string {
  let start = text.lastIndexOf('\n', index - 1) + 1;
  let end = text.indexOf('\n', index); if (end === -1) end = text.length;
  const line = text.slice(start, end);
  const re = /[.!?](?=\s)/g;
  let from = 0;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    if (/^\s*\d{1,2}$/.test(line.slice(0, m.index))) continue;
    if (start + m.index + 1 > index) { end = start + m.index + 1; break; }
    from = m.index + 1;
  }
  start += from;
  return text.slice(start, end).trim();
}

export function checkFigures(input: CheckInput): CheckResult {
  const asked = input.questions.flatMap((q) => extractFigures(q));
  // Keyed by kind AND value: "last 7 days" exempts "7 days", never "7 sign-ups"; "30 days" never "30%".
  const askedValues = new Set(asked.filter((f) => f.value !== null).map((f) => `${f.kind}:${f.value}`));
  const askedDays = asked.flatMap((f) => (f.date ? [f.date] : []));
  const windows = windowsOf(input.trail, input.today);
  const evidence = evidenceValues(input.trail);
  const figures: CheckedFigure[] = extractFigures(input.answer).map((f) => {
    const sentence = sentenceAt(input.answer, f.index);
    const done = (status: Status, all: Value[] = []): CheckedFigure => {
      const at = (e: Value) => ({ tool: e.tool, path: e.path, row: e.row });
      return { ...f, status, sentence, ...(all[0] ? { found: at(all[0]), matches: all.map(at) } : {}) };
    };
    if (f.date ? askedDays.some((d) => sameDay(f.date as Day, d)) : askedValues.has(`${f.kind}:${f.value}`)) return done('exempt_question');
    if (f.kind === 'position') return done('exempt_position');
    if (f.date && windows.days.some((d) => sameDay(f.date as Day, d))) return done('exempt_window');
    if (f.kind === 'period' && windows.lengths.has(f.value as number)) return done('exempt_window');
    const want: Kind = f.kind === 'period' ? 'count' : f.kind;
    const hits = evidence.filter((e) => e.kind === want && (f.date ? e.date !== null && sameDay(f.date, e.date) : e.value !== null && near(e.value, f.value as number, f.step)));
    return hits.length ? done('found', hits) : done('invented');
  });
  return { figures, invented: figures.filter((f) => f.status === 'invented') };
}
