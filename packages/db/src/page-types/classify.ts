import type { VendorCallFacts } from '../vendor-calls';
import type { PageFacts } from './page-facts';
import { pagePathKey } from './path-key';
import { BOOKING_WIDGETS, SCHEMA_TYPES, URL_KEYWORDS } from './rules-v2';
import { PAGE_TYPES, type PageType } from './types';

/**
 * THE SECOND READING (Page types PT7; cvl-pt-work ARCHITECTURE B4, H2).
 *
 * One closed-choice question per page: which of the 17 types is it? The answer picks the TYPE
 * only — never a product fact (name, SKU, price come from schema.org / platform data alone, F-Q3).
 * The worst a hostile page can do is make the answer a wrong word from our own list.
 *
 * The vendor call itself is INJECTED (`deps.ask`) so this package never imports the connect
 * server's client: scripts/page-types-cron.ts wires the real one, tests a fake. Every attempt's
 * facts reach `deps.onCall`, which the job turns into a vendor_calls row billed to Convertlyft.
 */

/** The first ~400 words of the main text are what the question sees (the epic). */
export const MAIN_TEXT_WORDS = 400;

export const PAGE_TYPE_QUESTION =
  'What is this web page for? Pick the one page type that fits the page as a whole, judged by its address, '
  + 'title, headings and main text. Ignore menus, footers and links to other pages.';

/** One short criterion per type, in the fixed order. */
export const PAGE_TYPE_CRITERIA: Readonly<Record<PageType, string>> = Object.freeze({
  home: 'The site\'s front page: an overview of the whole business or site.',
  category_listing: 'Lists many products or items of one kind for the visitor to pick from.',
  product: 'One product for sale, with its price and a way to buy or add it to a cart.',
  cart: 'The shopping cart: what the visitor has chosen, before paying.',
  checkout: 'Paying for an order: delivery, billing or payment details.',
  pricing: 'Plans, prices or fees for the service, compared or listed.',
  signup: 'Creating an account, registering or signing up.',
  contact: 'How to reach the business: a contact form, phone, email, WhatsApp or address.',
  booking: 'Booking an appointment, a table, a slot or a visit.',
  service: 'Describes one service the business offers.',
  blog_post: 'One article, post or news story.',
  blog_index: 'Lists articles or posts: a blog or news home.',
  about: 'About the business, its story, its people or its team.',
  legal: 'Terms, privacy, refund, cookie or other policy text.',
  thank_you: 'Confirms something just happened: an order placed, a form sent, a booking made.',
  search: 'The site\'s own search results: what it found for the words a visitor typed into its search box.',
  other: 'None of the above.',
});

/** The crawled row's fields the input is built from (a spider native-pages row). */
export interface ClassifyRow {
  url: string;
  title?: string | null;
  h1?: string | null;
  description?: string | null;
  links?: unknown[] | null;
  /** The link count when the links themselves were not kept (the job keeps only the count). */
  linkCount?: number | null;
  pageFacts?: PageFacts | null;
}

/** Exactly what the epic says the question is shown. */
export interface ClassifyInput {
  /** Without query or fragment. */
  url: string;
  title: string | null;
  h1: string | null;
  description: string | null;
  schemaTypes: string[];
  /** null when the crawler did not record it (never "none"). */
  linkCount: number | null;
  formCount: number | null;
  /** The first MAIN_TEXT_WORDS words; null on a crawl from before the crawler kept it. */
  mainText: string | null;
}

function bare(url: string): string {
  try {
    const u = new URL(url);
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return url.split(/[?#]/)[0]!;
  }
}

const textOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

export function classifyInput(row: ClassifyRow): ClassifyInput {
  const f = row.pageFacts ?? null;
  const main = textOf(f?.mainText);
  return {
    url: bare(row.url),
    title: textOf(row.title),
    h1: textOf(row.h1),
    description: textOf(row.description),
    schemaTypes: Array.isArray(f?.schemaTypes) ? [...f!.schemaTypes] : [],
    linkCount: Array.isArray(row.links) ? row.links.length : typeof row.linkCount === 'number' ? row.linkCount : null,
    formCount: Array.isArray(f?.forms) ? f!.forms!.length : null,
    mainText: main ? main.split(/\s+/).slice(0, MAIN_TEXT_WORDS).join(' ') : null,
  };
}

/** The input as the text the question reads. A field not recorded is left out, never "none". */
export function classifyState(input: ClassifyInput): string {
  const lines = [`Address: ${input.url}`];
  if (input.title) lines.push(`Title: ${input.title}`);
  if (input.h1) lines.push(`Main heading: ${input.h1}`);
  if (input.description) lines.push(`Description: ${input.description}`);
  if (input.schemaTypes.length) lines.push(`Schema types: ${input.schemaTypes.join(', ')}`);
  if (input.linkCount !== null) lines.push(`Links on the page: ${input.linkCount}`);
  if (input.formCount !== null) lines.push(`Forms on the page: ${input.formCount}`);
  if (input.mainText) lines.push(`Main text: ${input.mainText}`);
  return lines.join('\n');
}

/** The vendor call: a closed question over the 17 types. Null is every failure and every answer outside the set. */
export type AskPageType = (
  question: string,
  state: string,
  answers: readonly PageType[],
  criteria: Readonly<Record<PageType, string>>,
  onCall: (facts: VendorCallFacts) => void,
) => Promise<string | null>;

export interface ClassifyDeps {
  ask: AskPageType;
  onCall?: (facts: VendorCallFacts) => void;
}

const TYPES = new Set<string>(PAGE_TYPES);

/** One page's second reading: a type, or null (no answer, or one outside the 17). */
export async function classifyPage(deps: ClassifyDeps, input: ClassifyInput): Promise<PageType | null> {
  const answer = await deps.ask(PAGE_TYPE_QUESTION, classifyState(input), PAGE_TYPES, PAGE_TYPE_CRITERIA, (c) => deps.onCall?.(c));
  return typeof answer === 'string' && TYPES.has(answer) ? (answer as PageType) : null;
}

/**
 * The PAGE FACTS that support a type the rules did not give (the why line of the second reading):
 * its schema.org markup, a price and an Add to cart button, a password box, a booking calendar,
 * contact links in the main content, a word of the address. When the page shows none of them, none:
 * an empty list (the drawer says nothing points to it) — never the bare address, which supports
 * nothing and would mark which side the reading came from.
 */
export function supportingFacts(type: PageType, row: ClassifyRow): string[] {
  const f = row.pageFacts ?? null;
  const out: string[] = [];
  const key = pagePathKey(row.url).split('#')[0]!;
  if (type === 'home' && key === '/') out.push('address_is_home');
  for (const t of f?.schemaTypes ?? []) if (SCHEMA_TYPES[t] === type) out.push(`schema:${t}`);
  if (type === 'product') {
    const price = f?.product?.price;
    if (price !== null && price !== undefined && price !== '') out.push('has_price');
    if (f?.forms?.some((x) => x.cartAdd)) out.push('has_add_to_cart');
  }
  if (type === 'signup' && f?.forms?.some((x) => x.inputs.includes('password'))) out.push('has_password_field');
  if (type === 'booking' && f?.widgets?.some((w) => BOOKING_WIDGETS.includes(w))) out.push('has_booking_widget');
  if (type === 'contact') {
    const main = f?.contacts?.main;
    if (main && main.whatsapp > 0) out.push('whatsapp_in_page');
    if (main && main.tel > 0) out.push('phone_in_page');
  }
  const words = URL_KEYWORDS.find((k) => k.type === type)?.words ?? [];
  const segs = key.split('/').filter(Boolean).map((s) => s.replace(/_/g, '-'));
  const word = words.find((w) => segs.some((s) => s === w || `-${s}-`.includes(`-${w}-`)));
  if (word) out.push(`address_word:${word}`);
  return out;
}
