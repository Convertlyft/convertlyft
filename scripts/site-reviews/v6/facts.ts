/**
 * CVL-583 v6 — the review's facts: every number the writer may use, built in code from the reads (reads.ts), each with
 * its evidence. A fact is read from one answer at one JSON path (`src`), or worked out from other facts (`from` + `how`),
 * so the verifier can check every printed number against what the reads returned. The writer never writes a digit: it
 * names a fact as {{id}} and the server prints the fact's `display`.
 */
import type { Gathered } from './reads';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Cls = 'measured' | 'indexed' | 'estimated';
export interface Fact {
  id: string;
  /* [removed when published: a note that named a real site or a private business detail] */
  display: string;
  value: number | string | null;
  /** What it is, for the writer ("visits on Phones, 1–28 Oct"). */
  meaning: string;
  cls: Cls;
  src?: { label: string; path: string };
  from?: string[];
  how?: string;
}
export type Part = 'a' | 'b' | 'c' | 'd' | 'e';

const n = (x: number, d = 0) => x.toLocaleString('en-US', { maximumFractionDigits: d });
export const fmt = {
  n,
  count: (x: number, one: string, many: string) => `${n(x)} ${x === 1 ? one : many}`,
  pct: (x: number, d = 1) => `${n(x * 100, d)}%`,
  ms: (x: number) => (x >= 1000 ? `${n(x / 1000, 1)} s` : `${n(x)} ms`),
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "1–28 Oct", "30 Sep–6 Oct": a window in the report's words. */
export function daysWords(from: string, to: string): string {
  const [, fm, fd] = from.split('-').map(Number); const [, tm, td] = to.split('-').map(Number);
  return fm === tm ? `${fd}–${td} ${MONTHS[tm! - 1]}` : `${fd} ${MONTHS[fm! - 1]}–${td} ${MONTHS[tm! - 1]}`;
}

/**
 * Visitor-written text, before it goes into a prompt or onto a page (Orch review #1802): an email address, a long token
 * (24+ hex characters, or 32+ letters and digits with both cases and a digit) and a web address's query string are cut.
 */
export function redact(s: string): string {
  return s.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[an email]')
    .replace(/(\/[^\s?#"'<>]*)\?[^\s#"'<>)]*/g, '$1')
    .replace(/\b[0-9a-f]{24,}\b/gi, '[a token]')
    .replace(/\b(?=[A-Za-z0-9_]*[a-z])(?=[A-Za-z0-9_]*[A-Z])(?=[A-Za-z0-9_]*\d)[A-Za-z0-9_]{32,}\b/g, '[a token]');
}

/** An item's field in an answer's list ("pages[2].visits"); the key stays a plain word, never copy. */
export const path = (list: string, i: number, key: string): string => `${list}[${i}].${key}`;

/** A JSON path into an answer ("rows[2].visits"), read the same way the verifier reads it. */
export function at(root: unknown, path: string): unknown {
  return path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean).reduce<unknown>((v, k) => (v == null ? undefined : (v as Any)[k]), root);
}

export class FactBook {
  readonly facts = new Map<string, Fact & { part: Part }>();
  /** The site's result in words ("sale", "enquiry"): every count of results says it, never a bare "1 visit". */
  constructor(readonly g: Gathered, readonly result = 'result') {
    // The review's days and the days before, as facts: the writer never types a date.
    for (const [k, d, meaning] of [['w', g.windows.W, 'the review’s days'], ['b', g.windows.B, 'the days before, compared with']] as const) {
      const words = daysWords(d.from, d.to);
      this.facts.set(`window_${k}`, { id: `window_${k}`, part: 'a', display: words, value: words, meaning, cls: 'measured', how: `${d.from} to ${d.to}, UTC days` });
    }
    // The writer's payload names the review's days "window": {{window}} is the same fact as {{window_w}}.
    this.facts.set('window', { ...this.facts.get('window_w')!, id: 'window' });
  }

  /** A fact read from an answer. Absent (the read failed, or the value is not a number/text) adds nothing. */
  read(part: Part, id: string, label: string, path: string, meaning: string, cls: Cls, show: (v: number) => string = (v) => n(v)): Fact | null {
    // A figure object ({state, value, display}) reads as its value; in-process tools answer bare numbers.
    const got = at(this.g.answers[label], path);
    const boxed = got !== null && typeof got === 'object' && !Array.isArray(got) && 'value' in (got as Any);
    if (boxed) path = `${path}.value`;
    const raw = boxed ? (got as Any).value : got;
    // A list of words (a funnel's unknown events) reads as one line.
    const v = Array.isArray(raw) && raw.length && raw.every((x) => typeof x === 'string') ? raw.join(', ') : raw;
    if (typeof v !== 'number' && typeof v !== 'string') return null;
    // Text a visitor may have written prints redacted (and so reaches the writer redacted); the value stays the evidence.
    const f = { id, part, display: typeof v === 'number' ? show(v) : redact(v), value: v, meaning, cls, src: { label, path } };
    this.facts.set(id, f);
    return f;
  }

  /** A fact worked out from others: every input must exist, and `how` says the arithmetic in words. */
  derive(part: Part, id: string, from: string[], how: string, calc: (...v: number[]) => number | null, show: (v: number) => string, meaning: string): Fact | null {
    const ins = from.map((x) => this.facts.get(x)?.value);
    if (ins.some((v) => typeof v !== 'number')) return null;
    const v = calc(...(ins as number[]));
    if (v === null || !Number.isFinite(v)) return null;
    const cls = from.some((x) => this.facts.get(x)?.cls === 'estimated') ? 'estimated' : from.some((x) => this.facts.get(x)?.cls === 'indexed') ? 'indexed' : 'measured';
    const f = { id, part, display: show(v), value: v, meaning, cls, from, how } as Fact & { part: Part };
    this.facts.set(id, f);
    return f;
  }

  get(id: string) { return this.facts.get(id); }
  /** A part's facts, the skills' signals (sig_*) first. */
  of(part: Part) { return [...this.facts.values()].filter((f) => f.part === part).sort((x, y) => Number(y.id.startsWith('sig_')) - Number(x.id.startsWith('sig_'))); }
}

/** Counts and shares that say what they count (Orch 30 Oct #2): "1 visit with a sale", "100% first visits". */
export const label = {
  results: (b: FactBook, group = '') => (v: number) => fmt.count(v, `visit${group} with ${/^[aeiou]/.test(b.result) ? 'an' : 'a'} ${b.result}`, `visits${group} with ${/^[aeiou]/.test(b.result) ? 'an' : 'a'} ${b.result}`),
  visits: (group = '') => (v: number) => fmt.count(v, `visit${group}`, `visits${group}`),
  firsts: (group = '') => (v: number) => `${fmt.pct(v, 0)} of visits${group} were first visits`,
  engaged: (group = '') => (v: number) => `${fmt.ms(v)} engaged${group} (median)`,
};

export const answerRows = (g: Gathered, label: string, ...keys: string[]): Any[] => {
  const o = g.answers[label];
  for (const k of keys) if (Array.isArray(o?.[k])) return o[k];
  return [];
};
