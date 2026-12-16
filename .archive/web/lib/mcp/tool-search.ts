/**
 * Backlog 100 — how cvl_search_tools ranks. Plain word matching, no model:
 * a tool's name and title weigh most, then its lead (the first sentence and
 * any "the reading for …" phrase), then the rest of its description. Common
 * words people use for a figure map to the words the tools use (errors →
 * issues, credits → usage, traffic → sessions). A question that asks for no
 * change ranks reads above writes and spends.
 */

export interface SearchDoc {
  name: string;
  title: string;
  description: string;
  /** read / view rank first for a question; write / spend only when the query asks for an action. */
  changes: boolean;
}

const STOP = new Set([
  'a', 'an', 'the', 'me', 'my', 'i', 'we', 'our', 'of', 'for', 'on', 'to', 'in', 'at', 'by', 'and', 'or', 'is', 'are', 'was',
  'do', 'does', 'did', 'can', 'what', 'which', 'who', 'why', 'how', 'where', 'when', 'show', 'see', 'get', 'tell', 'give',
  'list', 'about', 'this', 'that', 'it', 'its', 'site', 'website', 'cvl', 'there', 'any', 'all', 'with', 'from',
]);

/** Enough stemming for plural and -ing forms: rankings → rank, errors → error, clicks → click. */
export function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  if (w.length > 5 && w.endsWith('ed')) w = w.slice(0, -2);
  return w;
}

const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
const terms = (s: string) => tokens(s).map(stem);

/** What people say → what the tools say. Keys and values are stems. */
const SYNONYMS: Record<string, string[]> = {
  error: ['issue', 'crash', 'bug', 'exception', 'javascript'],
  bug: ['error', 'issue'],
  crash: ['error', 'issue'],
  credit: ['usage', 'budget', 'limit'],
  used: ['usage'],
  spend: ['usage', 'budget', 'credit'],
  traffic: ['session', 'visitor', 'visit', 'channel'],
  visit: ['session', 'visitor'],
  signup: ['conversion', 'convert', 'form'],
  sale: ['conversion', 'revenue', 'purchase'],
  conversion: ['convert'],
  daily: ['day', 'today', 'window'],
  summary: ['key', 'figure', 'headline', 'overview'],
  overview: ['key', 'figure', 'summary'],
  rank: ['ranking', 'position'],
  position: ['rank'],
  slow: ['speed', 'fast', 'load'],
  speed: ['fast', 'load'],
  stuck: ['struggle', 'friction'],
  frustration: ['rage'],
  recording: ['replay', 'recording'],
  replay: ['recording'],
  // Blind eval 2026-10-13: how models asked for the live watcher.
  watcher: ['watch'],
  alert: ['watch'],
  anomaly: ['watch'],
  broken: ['watch', 'issue'],
};

/** Words that ask for a change. A query with none of them is a question. */
const ACTIONS = new Set(
  ['track', 'untrack', 'add', 'set', 'mark', 'pin', 'dismiss', 'start', 'run', 'buy', 'apply', 'undo', 'propose', 'remember',
    'record', 'make', 'generate', 'create', 'map', 'ship', 'stop', 'queue', 'crawl', 'research', 'fetch'].map(stem),
);

export function isQuestion(query: string): boolean {
  return !terms(query).some((t) => ACTIONS.has(t));
}

interface Fields { name: string[]; title: string[]; lead: string[]; rest: string[] }

function fieldsOf(doc: SearchDoc): Fields {
  const desc = doc.description;
  const firstStop = desc.search(/\.\s/);
  const first = firstStop < 0 ? desc : desc.slice(0, firstStop);
  const reading = /reading for ([^.]*)/i.exec(desc)?.[1] ?? '';
  return { name: terms(doc.name.replace(/^cvl_/, '')), title: terms(doc.title), lead: terms(`${first} ${reading}`), rest: terms(desc) };
}

const has = (field: string[], term: string) => field.some((w) => w === term || (term.length >= 4 && w.startsWith(term)));

/** The query's terms, each with its weight: the words as typed count fully, a synonym a little less. */
function queryTerms(query: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of terms(query)) {
    if (STOP.has(t)) continue;
    out.set(t, 1);
    for (const s of SYNONYMS[t] ?? []) if (!out.has(s)) out.set(s, 0.8);
  }
  return out;
}

/**
 * 0 for no match. An exact tool name always wins.
 *
 * BLIND EVAL 2026-10-13 (nine models, live door). Models type tool names, often
 * several at once, so each `cvl_…` word is a name: exact first, a tool it starts
 * second, and a query made only of names that are no tool matches nothing. And a
 * tool matches only when a query word hits its name, title or lead — one word
 * somewhere in a long description padded every answer with the same tools
 * (cvl_seo_audit, cvl_dead_clicks, cvl_page_speed), and an empty answer is the
 * honest one when nothing fits.
 */
export function scoreDoc(doc: SearchDoc, query: string): number {
  const q = query.trim().toLowerCase();
  if (doc.name === q) return 1000;
  const named: string[] = [...(q.match(/\bcvl_[a-z0-9_]+/g) ?? [])];
  if (named.includes(doc.name)) return 1000;
  if (named.some((n) => doc.name.startsWith(n))) return 500;
  if (named.length && q.split(/[\s,]+/).filter(Boolean).every((w) => w.startsWith('cvl_'))) return 0;
  const f = fieldsOf(doc);
  let s = 0;
  let titled = false;
  let leads = 0;
  for (const [t, weight] of queryTerms(query)) {
    const hit = (has(f.name, t) ? 3 : 0) + (has(f.title, t) ? 3 : 0) + (has(f.lead, t) ? 2 : 0) + (has(f.rest, t) ? 1 : 0);
    if (has(f.name, t) || has(f.title, t)) titled = true;
    if (weight === 1 && has(f.lead, t)) leads += 1;
    s += hit * weight;
  }
  // A name or title hit, or the lead answering two of the words typed.
  if (!titled && leads < 2) return 0;
  if (s > 0 && doc.changes && isQuestion(query)) s *= 0.5;
  return s;
}

/** The docs that match, best first; ties keep the given order. */
export function rank<T extends SearchDoc>(docs: readonly T[], query: string): Array<{ doc: T; score: number }> {
  return docs
    .map((doc, i) => ({ doc, score: scoreDoc(doc, query), i }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ doc, score }) => ({ doc, score }));
}

/** A description's first sentence, for a compact answer. */
export function oneLine(description: string): string {
  const stop = description.search(/\.(\s|$)/);
  const line = stop < 0 ? description : description.slice(0, stop + 1);
  return line.length > 220 ? `${line.slice(0, 219)}…` : line;
}
