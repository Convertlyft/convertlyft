import type { PageFacts } from '../page-facts';
import { PAGE_TYPES, type PageType } from '../types';

/**
 * THE LABELS (Page types PT6; owner ruling PT-Q3).
 *
 * Two independent labellers, "agent labeller A" and "agent labeller B", each label every page of
 * the set from its recorded public content alone (never the rules' or the second reading's answer,
 * never the other labeller's). A label file is a JSON array `[{ "id": "<page id>", "type": "<one of
 * the 17>" }]`. The owner's own labels (labels/owner.json, same shape) settle a page.
 *
 *   gold      = the owner's label when there is one, else A when A == B;
 *   disputed  = A != B with no owner label: out of every precision figure, onto the owner's list.
 */

const TYPES = new Set<string>(PAGE_TYPES);

/** One label file as a map id → type. Refuses an unknown type, a page labelled twice, a malformed row. */
export function parseLabels(json: unknown, who: string): Map<string, PageType> {
  if (!Array.isArray(json)) throw new Error(`${who}: a label file is a JSON array of {id, type}`);
  const out = new Map<string, PageType>();
  for (const row of json as Array<{ id?: unknown; type?: unknown }>) {
    if (typeof row?.id !== 'string' || row.id === '') throw new Error(`${who}: a row without an id`);
    if (typeof row.type !== 'string' || !TYPES.has(row.type)) throw new Error(`${who}: ${row.id} has type "${String(row.type)}", not one of the 17`);
    if (out.has(row.id)) throw new Error(`${who}: ${row.id} is labelled twice`);
    out.set(row.id, row.type as PageType);
  }
  return out;
}

export function goldOf(
  a: ReadonlyMap<string, PageType>,
  b: ReadonlyMap<string, PageType>,
  owner: ReadonlyMap<string, PageType>,
): { gold: Map<string, PageType>; disputed: string[] } {
  const gold = new Map<string, PageType>();
  const disputed: string[] = [];
  for (const id of [...new Set([...a.keys(), ...b.keys(), ...owner.keys()])].sort()) {
    const o = owner.get(id);
    if (o) { gold.set(id, o); continue; }
    const x = a.get(id);
    const y = b.get(id);
    if (x && y && x === y) gold.set(id, x);
    else if (x && y) disputed.push(id);
  }
  return { gold, disputed };
}

/** A and B over the pages both labelled: raw agreement with n, and Cohen's kappa. */
export function agreement(a: ReadonlyMap<string, PageType>, b: ReadonlyMap<string, PageType>): { n: number; agree: number; rate: number | null; kappa: number | null } {
  const ids = [...a.keys()].filter((id) => b.has(id));
  const n = ids.length;
  if (n === 0) return { n, agree: 0, rate: null, kappa: null };
  const agree = ids.filter((id) => a.get(id) === b.get(id)).length;
  const po = agree / n;
  let pe = 0;
  for (const t of PAGE_TYPES) {
    const ca = ids.filter((id) => a.get(id) === t).length;
    const cb = ids.filter((id) => b.get(id) === t).length;
    pe += (ca / n) * (cb / n);
  }
  return { n, agree, rate: po, kappa: pe === 1 ? null : (po - pe) / (1 - pe) };
}

/** Pairs a reasonable person can read either way: always worth the owner's look. */
export const DEBATABLE_PAIRS: ReadonlyArray<readonly [PageType, PageType]> = [
  ['service', 'contact'],
  ['blog_index', 'category_listing'],
  ['about', 'contact'],
];

const partnersOf = (t: PageType): PageType[] =>
  DEBATABLE_PAIRS.flatMap(([x, y]) => (x === t ? [y] : y === t ? [x] : []));

export interface OwnerListPage {
  id: string;
  url: string;
  visits30d: number | null;
  summary: string;
}

export interface OwnerListRow extends OwnerListPage {
  a: PageType | null;
  b: PageType | null;
  disputed: boolean;
}

/**
 * The owner's short list, GLOBAL, by visits (most first): every disputed page the owner has not
 * settled, and every DEBATABLE one — labels that agree on one side of a debatable pair while a
 * reading (`readings`: rules v2 / second reading) said the other side.
 */
export function ownerList(
  pages: readonly OwnerListPage[],
  a: ReadonlyMap<string, PageType>,
  b: ReadonlyMap<string, PageType>,
  owner: ReadonlyMap<string, PageType>,
  readings: ReadonlyMap<string, readonly (PageType | null)[]>,
): OwnerListRow[] {
  const out: OwnerListRow[] = [];
  for (const p of pages) {
    if (owner.has(p.id)) continue;
    const x = a.get(p.id) ?? null;
    const y = b.get(p.id) ?? null;
    if (!x || !y) continue;
    const disputed = x !== y;
    const debatable = !disputed && (readings.get(p.id) ?? []).some((r) => r !== null && partnersOf(x).includes(r));
    if (disputed || debatable) out.push({ ...p, a: x, b: y, disputed });
  }
  return out.sort((p, q) => (q.visits30d ?? -1) - (p.visits30d ?? -1) || (p.id < q.id ? -1 : 1));
}

/** One line of page facts (never a reading, never a label): what a labeller and the owner see. */
export function factsSummary(f: PageFacts | null, linkCount: number | null): string {
  if (!f) return 'no page facts recorded';
  const parts: string[] = [];
  if (f.platform && f.platform !== 'other') parts.push(`platform ${f.platform}`);
  if (f.schemaTypes.length) parts.push(`schema: ${f.schemaTypes.join(', ')}`);
  if (f.ogType) parts.push(`og:type ${f.ogType}`);
  if (f.product) {
    const price = f.product.price !== null && f.product.price !== '' ? `price ${f.product.price}${f.product.currency ? ` ${f.product.currency}` : ''}` : 'no price';
    parts.push(`product markup (${price})`);
  }
  if (f.forms?.length) {
    const kinds = f.forms.map((x) => (x.cartAdd ? 'add to cart' : x.inputs.length ? x.inputs.join('+') : 'plain'));
    parts.push(`${f.forms.length} form(s): ${kinds.join('; ')}`);
  }
  if (f.ctas?.length) parts.push(`buttons in the page: ${f.ctas.join(', ')}`);
  if (f.ctasChrome?.length) parts.push(`buttons in header/footer: ${f.ctasChrome.join(', ')}`);
  if (f.widgets?.length) parts.push(`widgets: ${f.widgets.join(', ')}`);
  const c = f.contacts;
  if (c) {
    const say = (r: { tel: number; whatsapp: number; mailto: number }) =>
      [r.tel ? `${r.tel} phone` : '', r.whatsapp ? `${r.whatsapp} WhatsApp` : '', r.mailto ? `${r.mailto} email` : ''].filter(Boolean).join(', ');
    const main = say(c.main);
    const body = say(c.body);
    const chrome = say(c.chrome);
    if (main) parts.push(`contact links in the main content: ${main}`);
    if (body) parts.push(`contact links elsewhere in the body: ${body}`);
    if (chrome) parts.push(`contact links in header/footer: ${chrome}`);
  }
  if (typeof f.mainText === 'string') {
    const words = f.mainText.split(/\s+/).filter(Boolean).length;
    parts.push(words >= 400 ? '400+ words of main text' : `${words} words of main text`);
  }
  if (linkCount !== null) parts.push(`${linkCount} links`);
  if (f.lang) parts.push(`lang ${f.lang}`);
  return parts.join('; ') || 'nothing notable in the page facts';
}
