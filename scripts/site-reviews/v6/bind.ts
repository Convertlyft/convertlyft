/**
 * CVL-583 v6 — every number a sentence prints, bound to the fact it comes from (owner, 30 Oct: "rework for natural
 * prose"). The writer phrases the facts freely; a number prints only when one fact holds it:
 *  - the same value, to the sentence's own rounding ("0.4%" binds 0.42%; "5,000" never binds 5,012);
 *  - the same unit beside it ("visits", "people", "%", "s", "position 7.4");
 *  - when the fact belongs to a group (a device, a source, a page, an error), a word of that group within a few words,
 * [removed when published: a note that named a real site or a private business detail]
 * A fact's own words printed whole (a page, an error's plain name, the review's dates) bind as they stand. Anything
 * left with a digit is refused. cvl_check_claim's binder is not exported (check-claim.ts numeralOfDisplay); its other
 * rules still run on the bound sentence (verify.ts).
 */
import type { FactBook } from './facts';

interface Num { n: number; dp: number; unit: string; at: number; end: number }
interface Shape { id: string; n: number; dp: number; unit: string; group: string[]; who: boolean }

/** Words that name no group: units, numbers' companions and joining words. */
const STOP = new Set(['the', 'and', 'with', 'that', 'from', 'were', 'was', 'for', 'into', 'its', 'this', 'are', 'not', 'but', 'than', 'per', 'all',
  'visit', 'visits', 'people', 'person', 'time', 'times', 'shown', 'share', 'who', 'clicked', 'click', 'clicks', 'load', 'loads', 'view', 'views',
  'press', 'presses', 'event', 'events', 'day', 'days', 'order', 'orders', 'median', 'last', 'position', 'first', 'result', 'results']);
const stem = (w: string) => w.toLowerCase().replace(/ies$/, 'y').replace(/(?:es|s)$/, '');
const UNIT: Record<string, string> = { '%': '%', percent: '%', s: 's', sec: 's', second: 's', ms: 'ms', millisecond: 'ms', person: 'people', people: 'people' };
const unitOf = (w: string) => UNIT[w.toLowerCase()] ?? UNIT[stem(w)] ?? stem(w);
/** The nouns a count is of: "37 Add to cart presses" counts presses, "1 visit on Phones" visits. */
const NOUNS = new Set(['visit', 'people', 'click', 'press', 'time', 'view', 'load', 'event', 'recording', 'order', 'page', 'search', 'day',
  'form', 'error', 'link', 'keyword', 'checkout', 'session', 'sale', 'enquiry', 'sign-up', 'query', 'domain', 'site', 'issue', 'step', 'product']);
const words = (s: string) => s.toLowerCase().match(/[a-z][a-z'-]*/g) ?? [];

/* [removed when published: a note that named a real site or a private business detail] */
function numbers(text: string): Num[] {
  const out: Num[] = [];
  for (const m of text.matchAll(/(?<![\w.,/-])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?![\w/-]|[.,]\d)/g)) {
    const after = text.slice(m.index! + m[0].length);
    const before = text.slice(0, m.index!);
    const u = /^\s?(%)|^\s?(ms|s)\b|^\s+([a-z][a-z-]*)/i.exec(after);
    let unit = u ? unitOf(u[1] ?? u[2] ?? u[3]!) : '';
    // A word before the noun ("Add to cart presses", "on-site searches"): the noun within the next four words.
    if (u?.[3] && !NOUNS.has(unit)) { const noun = (after.match(/[a-z][a-z-]*/gi) ?? []).slice(0, 4).map(unitOf).find((w) => NOUNS.has(w)); if (noun) unit = noun; }
    if (/\bposition\s*$/i.test(before)) unit = 'position';
    if (/(?:AED|USD|EUR|GBP|SAR|[$€£])\s?$/.test(before)) unit = 'money';
    out.push({ n: Number(`${m[1]!.replace(/,/g, '')}${m[2] ? `.${m[2]}` : ''}`), dp: m[2]?.length ?? 0, unit, at: m.index!, end: m.index! + m[0].length });
  }
  // "1 of 2 visits": the first number counts what the second does.
  out.forEach((x, i) => { if (x.unit === 'of' && out[i + 1]) x.unit = out[i + 1]!.unit; });
  return out;
}

/** What each numeric fact prints: its number, unit and group words, read off its own display. */
function shapes(book: FactBook): Shape[] {
  const out: Shape[] = [];
  const groupOf = (s: string, unit: string) => [...new Set(words(s).filter((w) => w.length >= 3 && !STOP.has(w) && stem(w) !== stem(unit)).map(stem))];
  for (const f of book.facts.values()) {
    // A text fact that prints numbers ("84 — weakest: Experience 46"): each of them, owned by its words and meaning.
    if (typeof f.value === 'string' && !/^window/.test(f.id)) {
      for (const t of numbers(f.display)) out.push({ id: f.id, n: t.n, dp: t.dp, unit: t.unit, group: groupOf(`${f.display} ${f.meaning}`, t.unit), who: false });
      continue;
    }
    if (typeof f.value !== 'number') continue;
    const first = numbers(f.display)[0];
    if (!first) continue;
    const unit = first.unit;
    const group = [...new Set(words(f.display).filter((w) => w.length >= 3 && !STOP.has(w) && stem(w) !== stem(unit)).map(stem))];
    // The device and source names alone (the visits facts), not what their visits did.
    out.push({ id: f.id, n: first.n, dp: first.dp, unit, group, who: /^(?:device_\w+_visits_|src_\w+_visits_|country\d_visits)/.test(f.id) });
  }
  return out;
}

export interface Bound { ids: string[]; error: string | null }

/** The facts a sentence prints, or why a number in it is none of them. `placed`: facts already set in it as {{id}}. */
export function bind(book: FactBook, text: string, placed: string[] = []): Bound {
  const ids: string[] = [...placed];
  let rest = text.replace(/(\d)\s?-\s?(\d)/g, '$1–$2');
  // The sentence as written, for the words around a number (masking below keeps every index).
  const base = rest;
  // Words a fact prints whole bind as they stand, longest first ("/products/…", "19–25 Oct", an error's plain name), never
  // inside a longer number or word. A number's fact always binds below, by value, unit and group.
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A name (a funnel's, a page's, a search) of eight characters or more binds too, so its words are never judged as ours.
  const whole = [...book.facts.values()].filter((f) => typeof f.value !== 'number' && f.display.length >= 3 && (/[\d/]/.test(f.display) || f.display.length >= 8)).sort((a, b) => b.display.length - a.display.length);
  // A placed fact's words are that fact: masked first, so its numbers are never bound again to another.
  for (const f of [...placed.map((id) => book.get(id)!), ...whole]) {
    const re = new RegExp(`(?<![\\w.,/-])${esc(f.display)}(?![\\w/-]|[.,]\\d)`, 'gi');
    if (re.test(rest)) { ids.push(f.id); rest = rest.replace(re, (m) => ` ${'◆'.repeat(Math.max(1, m.length - 2))} `); }
  }
  // A day or a year a fact holds ("2026-10-27", a crawl's date): it binds to that fact as it stands.
  rest = rest.replace(/\b\d{4}[-–]\d{2}[-–]\d{2}\b/g, (m) => ([...book.facts.values()].some((f) => `${f.display} ${f.meaning} ${String(f.value)}`.includes(m.replace(/–/g, '-'))) ? '◆'.repeat(m.length) : m));
  // A code token a fact holds part of ("/cdn/shop/t/2/assets/theme.js" in an error's location), as a developer quotes it.
  const texts = [...book.facts.values()].filter((f) => typeof f.value === 'string').map((f) => f.display);
  rest = rest.replace(/[^\s"“”'(),;]*\d[^\s"“”'(),;]*[/._][^\s"“”'(),;]*|[^\s"“”'(),;]*[/._][^\s"“”'(),;]*\d[^\s"“”'(),;]*/g, (m) => {
    const t = m.replace(/[.:]+$/, '');
    // Code is what holds a / or _, or a . before a letter ("theme.js", "hero.jpg", "loadItems_fn", "assets/2").
    // Anything else is a number, whatever is stuck to it ("12.4", "£12.40", "US$12.40", "Rs12.40", "+12.4%", "12.4s":
    // Orch review #1802 r2, r3), and binds by value, unit and group below.
    return t.length >= 4 && /[/_]|\.[A-Za-z]/.test(t) && texts.some((d) => d.includes(t)) ? '◆'.repeat(m.length) : m;
  });
  const all = shapes(book);
  const known = new Set(all.map((s) => s.unit));
  // The device and source names: one printed right after a number says whose it is.
  const whos = new Set(all.filter((s) => s.who).flatMap((s) => s.group));
  const near = (at: number, end: number, span: number, unit: string) => {
    const pre = words(base.slice(0, at)).slice(-span); const post = words(base.slice(end)).slice(0, span);
    // The words right after a count of visits, its own noun left out, say whose visits they are ("on Phones").
    const after = post.slice(0, 4).map(stem).filter((w) => unitOf(w) !== unit).slice(0, 3);
    return { around: new Set([...pre, ...post].map(stem)), after: unit === 'visit' ? after : [] };
  };
  const found = numbers(rest);
  // "Of the 2 visits that entered payment details, 1 placed no order": a number with no unit of its own counts what the
  // number before it counted.
  found.forEach((t, i) => { if (!known.has(t.unit) && i > 0) t.unit = found[i - 1]!.unit; });
  for (const t of found) {
    if (t.n >= 1000 && !(t.n >= 1900 && t.n <= 2100 && !t.dp) && !rest.slice(t.at, t.end).includes(',')) return { ids, error: `"${rest.slice(t.at, t.end)}": write it as the fact does (${t.n.toLocaleString('en-US')})` };
    // The sentence's rounding of the fact, down to one decimal place at most (0.42% as 0.4%, never 1.9% as 2%).
    const same = all.filter((s) => s.unit === t.unit && Number(s.n.toFixed(t.dp)) === t.n && t.dp >= Math.min(s.dp, 1));
    const label = rest.slice(t.at, t.end + 12).trim();
    // [removed when published: a note that named a real site or a private business detail]
    const said = rest.slice(t.at, t.end + 8).match(/^[\d.,]+\s?[a-z%]+/i)?.[0];
    if (!same.length && said && ids.some((id) => `${book.get(id)!.meaning} ${book.get(id)!.display}`.includes(said))) { rest = `${rest.slice(0, t.at)}${' '.repeat(t.end - t.at)}${rest.slice(t.end)}`; continue; }
    if (!same.length) return { ids, error: `"${label}…": no fact holds this number with this unit` };
    const { around, after } = near(t.at, t.end, 6, t.unit);
    const fits = same.filter((s) => (!s.group.length || s.group.some((g) => around.has(g))) && !after.some((w) => whos.has(w) && !s.group.includes(w)));
    if (!fits.length) return { ids, error: `"${label}…": say whose it is (${[...new Set(same.flatMap((s) => s.group))].slice(0, 4).join(', ') || 'its group'})` };
    // The fact whose group the sentence names most.
    const best = fits.sort((a, b) => b.group.filter((g) => around.has(g)).length - a.group.filter((g) => around.has(g)).length)[0]!;
    ids.push(best.id);
    rest = `${rest.slice(0, t.at)}${' '.repeat(t.end - t.at)}${rest.slice(t.end)}`;
  }
  if (/\d/.test(rest.replace(/◆/g, ''))) return { ids, error: `a number no fact holds: "${/[^\s]*\d[^\s]*/.exec(rest)![0]}"` };
  return { ids: [...new Set(ids)], error: null };
}
