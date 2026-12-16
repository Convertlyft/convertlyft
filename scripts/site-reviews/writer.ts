/**
 * CVL-519 S4 — the writer: one model call per review puts each item's counts into plain words. The model never writes
 * a number or a page: it names a fact as {{id}} and the server fills it from the review's own facts, so every figure
 * in the PDF is one the reads returned. Each item is checked on its own: no digit outside a fact, no fact it was not
 * given, no banned or AI-tell word, no cause verb (every item is counted side by side, none is proven), at most 70
 * words. A failing item loses only its words; the counts stay, and so does the review.
 *
 * The job now writes with v6 (v6/writer.ts); this writer serves the public sample page (review-sample.ts).
 */
import { BANNED, RESULTS } from '../../packages/db/src/owner-words';
import type { ReviewFacts } from './facts';

export type ItemKey = 'pages' | 'checkout' | 'errors' | 'visitors' | 'search';
export type FactTable = Record<string, string>;
export type Said = Partial<Record<ItemKey, string>>;

const n = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: 1 });
/** A count with its own noun ("1 sale", "627 visits", "no pages"), so the model never has to agree a word with a number. */
const of = (x: number, one: string, many: string) => (x === 0 ? `no ${many}` : `${n(x)} ${x === 1 ? one : many}`);

/**
 * The facts each item may name, formatted as the PDF prints them, each carrying its whole meaning ("1 page below its
 * kind", not "1"), so a sentence built from them stays true however the model arranges them. Items with nothing to say
 * are absent.
 */
export function factTables(f: ReviewFacts): Partial<Record<ItemKey, FactTable>> {
  const t: Partial<Record<ItemKey, FactTable>> = {};
  const type = f.headline.siteType;
  const r = RESULTS[(type in RESULTS ? type : 'unknown') as keyof typeof RESULTS];
  const results = (x: number) => of(x, r.one, r.many);
  const visits = (x: number) => of(x, 'visit', 'visits');
  const worst = f.pages?.below[0];
  if (f.pages && worst) {
    t.pages = { pages_judged: `${of(f.pages.judged, 'page', 'pages')} judged against their kind`,
      pages_below: of(f.pages.below.length, 'page below its kind', 'pages below their kind'),
      pages_above: of(f.pages.above.length, 'page above its kind', 'pages above their kind'),
      // No page_kind: given one, the model hung it on the judged count ("Within Product pages, 8 pages judged"); the table names it.
      page: worst.path, page_visits: visits(worst.visits), page_results: results(worst.converted),
      results_expected_at_kind_rate: `${results(worst.expected)} expected at its kind's rate` };
  }
  const press = f.checkout?.addToCart;
  if (press && press.unanswered > 0) {
    t.checkout = { add_to_cart_presses: of(press.presses, 'press of Add to cart', 'presses of Add to cart'),
      presses_not_followed_by_an_item: `${of(press.unanswered, 'press', 'presses')} not followed by an item in the cart` };
  }
  const err = f.errors?.[0];
  if (err && err.people > 0) {
    t.errors = { errors_listed: `${of(f.errors!.length, 'error', 'errors')} listed`, error: err.title, people_who_hit_it: of(err.people, 'person', 'people'),
      visits_on_buying_pages: `${visits(err.buyingVisits)} on pages where people buy` };
  }
  const marked = f.visitors?.marked[0];
  if (f.visitors && marked) {
    t.visitors = { all_visits: visits(f.visitors.totals.visits), group: `the visits ${marked.by === 'country' ? 'from' : 'landing on'} ${marked.key}`,
      group_visits: visits(marked.visits), visits_without_group: `${visits(marked.withoutVisits)} without them`,
      results_without_group: `${results(marked.withoutConverted)} without them` };
  }
  const s = f.search;
  if (s?.google) {
    t.search = { google_clicks: `${of(s.google.clicks, 'click', 'clicks')} from Google`, times_shown: `shown ${of(s.google.impressions, 'time', 'times')} in Google`,
      ...(s.google.prevClicks === null ? {} : { google_clicks_before: `${of(s.google.prevClicks, 'click', 'clicks')} the period before` }),
      ...(s.rivals[0] ? { rival: s.rivals[0].domain, rival_shares: `${n(s.rivals[0].shared)} of your ${of(s.rivals[0].of, 'money search', 'money searches')}` } : {}) };
  }
  return t;
}

const PLACE = /\{\{(\w+)\}\}/g;
const AI_TELLS = ['leverage', 'unlock', 'delve', 'crucial', 'robust', 'seamless', 'elevate', 'game-changer', 'dive into', "it's worth noting", 'not only'];
// Cause words claim a reason; a review only ever counts things side by side (critiques 6).
const CAUSE = ['cause', 'caused', 'causes', 'causing', 'because', 'due to', 'led to', 'cost you', 'costing', 'lost', 'losing', 'broke', 'drove', 'driving'];
const FORBIDDEN = [...Object.keys(BANNED), ...AI_TELLS, ...CAUSE];
const has = (text: string, word: string) => new RegExp(`(^|[^a-z])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i').test(text);

/** One item's words checked against its own facts: filled when they pass, else the reason they were dropped. */
export function checkItem(text: string, table: FactTable): { ok: true; text: string } | { ok: false; why: string } {
  const bare = text.replace(PLACE, ' ');
  if (/\d/.test(bare)) return { ok: false, why: 'a number not taken from the facts' };
  const unknown = [...text.matchAll(PLACE)].map((m) => m[1]!).find((k) => !(k in table));
  if (unknown) return { ok: false, why: `a fact it was not given: ${unknown}` };
  const word = FORBIDDEN.find((w) => has(bare, w));
  if (word) return { ok: false, why: `the word "${word}"` };
  if (bare.trim().split(/\s+/).length > 70) return { ok: false, why: 'longer than 70 words' };
  if (!bare.trim()) return { ok: false, why: 'no words' };
  return { ok: true, text: text.replace(PLACE, (_, k: string) => table[k]!).trim() };
}

export const SPINE = [
  'You write the plain-English opening of each section of a website owner\'s site review.',
  'The data is a JSON object: `items`, one fact table per section, and `result`, the site\'s word for what visitors do (e.g. sales).',
  'Reply with JSON only: {"items":[{"key":"<section>","text":"<one or two short sentences>"}]}, one entry per section you were given.',
  'Never write a digit. Write every number, page, site or error by its fact name in double braces, exactly as given, e.g. {{page_visits}}.',
  'Each fact already says what it counts (e.g. "627 visits", "no pages above their kind"): write each fact once and add none of its words again.',
  'Example: "{{page}} had {{page_results}} from {{page_visits}}, against {{results_expected_at_kind_rate}}. Open it beside your best page of the same kind."',
  'Use only the fact names in that section\'s table. Do not explain why something happened: these are counts side by side, not causes.',
  'So never write: because, caused, led to, due to, lost, cost, broke, drove.',
  'Say what the counts show and what the owner would check first. No sales talk, no exclamation marks, no jargon.',
].join('\n');

export interface WriterDeps {
  /** USD a UTC month; 0 or less = no call. */
  cap: number;
  /** This month's spend so far on the writer, from vendor_calls. */
  spent: () => Promise<number>;
  /** The model call: the payload in, the model's text out (narrateRun on the `site_review` class in the job). */
  call: (payload: unknown) => Promise<string>;
}

/** The words for each item that passed its checks; {} when the cap is 0 or spent, or the reply is not usable. */
export async function writeItems(facts: ReviewFacts, deps: WriterDeps): Promise<Said> {
  const tables = factTables(facts);
  if (Object.keys(tables).length === 0 || deps.cap <= 0 || (await deps.spent()) >= deps.cap) return {};
  const reply = await deps.call({ result: facts.headline.labels.result, items: tables });
  let items: unknown;
  try { items = (JSON.parse(reply.replace(/^```(?:json)?\s*|\s*```$/g, '')) as { items?: unknown }).items; } catch { return {}; }
  const said: Said = {};
  for (const item of Array.isArray(items) ? items : []) {
    const key = (item as { key?: unknown })?.key as ItemKey;
    const text = (item as { text?: unknown })?.text;
    if (!(key in tables) || typeof text !== 'string' || said[key]) continue;
    const checked = checkItem(text, tables[key]!);
    if (checked.ok) said[key] = checked.text;
    else console.warn(`[site-reviews] ${facts.review.id} ${key} words dropped: ${checked.why}`);
  }
  return said;
}
