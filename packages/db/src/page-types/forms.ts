import { createHash } from 'node:crypto';
import type { VendorCallFacts } from '../vendor-calls';
import type { PageFacts } from './page-facts';
import { pagePathKey } from './path-key';
import { FORM_PURPOSES as FORM_PURPOSE_WORDS } from '../owner-words';

/**
 * WHAT EACH FORM IS FOR (Page types epic PT25, "Added 2026-10-15"; owner ruling E1, F-Q3).
 *
 * A DISTINCT FORM is a form's shape — the host it sends to, its method, the field types the crawler
 * records (PT4 `pageFacts.forms`: password, email, tel, date, number, file, search, cc), whether it adds
 * to a cart — plus where it sits. A shape found on SHARED_MIN_PAGES or more pages is ONE form (a footer
 * newsletter, an add-to-cart form on every product); a shape on fewer pages is each page's own. A page
 * [removed when published: a note that named a real site or a private business detail]
 * contact form beside the footer newsletter) — the second "slot" is grouped the same way.
 *
 * THE QUESTION IS SHOWN FORM METADATA ONLY (formState): where it sits (page addresses, no query), where
 * it sends (this site, or another site's host), the method, the field TYPES, cart add, and the closed
 * button codes the crawler recorded (page-facts-ctas.ts) — never a field value, a label, a page title,
 * the page's text or anything a visitor typed. The crawler records neither a form's id or name nor its
 * total field count, so neither is sent (the tracker has them; the crawl does not).
 *
 * SETTLED WITHOUT ASKING: an add-to-cart form or card fields (checkout), a search box (search).
 * Otherwise one closed question; agree with a reading → Estimated; disagree → Needs you with both in the
 * fixed purpose order; a lone answer no form fact supports → Needs you, except a lone "other", which is
 * Estimated (it only takes the form out of the counts); no answer → the reading, or Not sorted yet.
 */

// Forms S1 (owner 2026-10-16, GLOSSARY D25): cart, filter, picker and calculator are not forms.
export const FORM_PURPOSES = ['newsletter', 'lead', 'contact', 'signup', 'login', 'checkout', 'search', 'cart', 'filter', 'picker', 'calculator', 'other'] as const;
export type FormPurpose = (typeof FORM_PURPOSES)[number];
export type FormStatus = 'confirmed' | 'estimated' | 'needs_you' | 'not_sorted';

/** The owner's names; the room's copy (formPurposeCopy.js) is held equal to these by its test. */
export const FORM_PURPOSE_LABELS: Readonly<Record<FormPurpose, string>> = Object.freeze({ ...FORM_PURPOSE_WORDS });

/** CVL-403: owners on this many sites must agree before a form's bits get a shared name (tag-forms.ts SHARED_SITES). */
export const SHARED_FORM_SITES = 3;

/** Forms whose submit is intent: someone asking the business for something, or joining. */
export const INTENT_PURPOSES: ReadonlySet<FormPurpose> = new Set<FormPurpose>(['lead', 'contact', 'signup']);

/** CVL-403 (owner 2026-10-21): whether a form counts as a form — named Contact, Lead or Sign-up, Confirmed or Estimated.
 *  Unknown never counts. The SQL twin is form-store.ts countedFormSigsSql. */
export const countsAsForm = (status: string, purpose: FormPurpose | null): boolean =>
  (status === 'confirmed' || status === 'estimated') && purpose !== null && INTENT_PURPOSES.has(purpose);

/** A shape on this many pages or more is one form. */
export const SHARED_MIN_PAGES = 3;
/** Pages named in the question for a shared form. */
const EXAMPLE_PAGES = 3;

export const FORM_PURPOSE_QUESTION =
  'What is this form on a website for? Pick the one purpose that fits, judged only by the facts given about the form '
  + 'and where it sits on the site.';

export const FORM_PURPOSE_CRITERIA: Readonly<Record<FormPurpose, string>> = Object.freeze({
  newsletter: 'Signs the visitor up for emails or news, usually with one email field.',
  lead: 'Asks for a quote, a booking, a call back or another request the business follows up.',
  contact: 'Sends a message to the business: a general contact form.',
  signup: 'Creates an account.',
  login: 'Signs in to an existing account.',
  checkout: 'Buys something: adds to a cart, or takes delivery or payment details.',
  search: 'Searches the site.',
  cart: 'Adds a product to the cart, or picks its size, colour or quantity.',
  filter: 'Filters or sorts a list of products or posts.',
  picker: 'Switches the country, language or currency.',
  calculator: 'Works out a price or an amount on the page; nothing is sent.',
  other: 'None of the above: a review, a comment, a poll.',
});

/** The fields of a crawled row this file reads. */
export interface FormRow {
  url: string;
  pageFacts?: PageFacts | null;
}

export interface DistinctForm {
  /** sha256 of where it sits and its shape: the store key. */
  fingerprint: string;
  shared: boolean;
  /** Path keys of the pages holding it, in byte order. */
  pages: string[];
  /** The host it sends to, without www; null when it sends nowhere on the web (no http action). */
  actionHost: string | null;
  /** It sends to the site it sits on. */
  selfAction: boolean;
  method: 'get' | 'post';
  /** The crawler's field types, sorted. */
  inputs: string[];
  cartAdd: boolean;
  /** The crawler says it sends to the site's /search or says role="search" (seo-spider siteSearch, 2026-10-17). Not in the fingerprint. */
  siteSearch?: boolean;
  /** Closed button codes: its page's own (a page's form), or the site's header and footer ones (a shared form). */
  buttons: string[];
  buttonsWhere: 'page' | 'chrome';
}

const bare = (host: string) => host.toLowerCase().replace(/^www\./, '');
const hostOf = (url: string): string | null => {
  try {
    return bare(new URL(url).hostname);
  } catch {
    return null;
  }
};
const bytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

type Shape = Omit<DistinctForm, 'fingerprint' | 'shared' | 'pages' | 'buttons' | 'buttonsWhere'>;

function shapeKey(s: Shape): string {
  return JSON.stringify([s.selfAction ? '' : (s.actionHost ?? '-'), s.method, s.inputs, s.cartAdd]);
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** The distinct forms of one crawl. Deterministic: the same rows in any order give the same forms. */
export function distinctForms(rows: readonly FormRow[]): DistinctForm[] {
  // key: shape + slot (the n-th form of that shape on a page) → its pages, and each page's own button codes.
  const groups = new Map<string, { shape: Shape; slot: number; pages: Map<string, { ctas: string[]; chrome: string[] }> }>();
  for (const row of rows) {
    const forms = row?.pageFacts?.forms;
    if (!Array.isArray(forms) || forms.length === 0 || typeof row.url !== 'string') continue;
    const key = pagePathKey(row.url);
    if (key.length > 1024) continue;
    const pageHost = hostOf(row.url);
    const slots = new Map<string, number>();
    for (const f of forms) {
      const actionHost = typeof f?.actionHost === 'string' && f.actionHost !== '' ? bare(f.actionHost) : null;
      const shape: Shape = {
        actionHost,
        selfAction: actionHost !== null && actionHost === pageHost,
        method: f?.method === 'post' ? 'post' : 'get',
        inputs: [...new Set((Array.isArray(f?.inputs) ? f.inputs : []).filter((x): x is string => typeof x === 'string'))].sort(),
        cartAdd: f?.cartAdd === true,
        siteSearch: f?.siteSearch === true,
      };
      const sk = shapeKey(shape);
      const slot = (slots.get(sk) ?? 0) + 1;
      slots.set(sk, slot);
      const gk = `${sk}#${slot}`;
      let g = groups.get(gk);
      if (!g) groups.set(gk, (g = { shape, slot, pages: new Map() }));
      else if (shape.siteSearch) g.shape = { ...g.shape, siteSearch: true };
      g.pages.set(key, {
        ctas: Array.isArray(row.pageFacts?.ctas) ? row.pageFacts!.ctas!.filter((c) => typeof c === 'string') : [],
        chrome: Array.isArray(row.pageFacts?.ctasChrome) ? row.pageFacts!.ctasChrome!.filter((c) => typeof c === 'string') : [],
      });
    }
  }
  const out: DistinctForm[] = [];
  for (const g of groups.values()) {
    const sk = shapeKey(g.shape);
    const keys = [...g.pages.keys()].sort(bytes);
    if (keys.length >= SHARED_MIN_PAGES) {
      // The header and footer buttons most of its pages carry.
      const counts = new Map<string, number>();
      for (const p of g.pages.values()) for (const c of new Set(p.chrome)) counts.set(c, (counts.get(c) ?? 0) + 1);
      const buttons = [...counts.entries()].filter(([, n]) => n * 2 >= keys.length).map(([c]) => c).sort();
      out.push({ ...g.shape, fingerprint: sha(`shared|${sk}|${g.slot}`), shared: true, pages: keys, buttons, buttonsWhere: 'chrome' });
    } else {
      for (const key of keys) {
        out.push({
          ...g.shape, fingerprint: sha(`page|${key}|${sk}|${g.slot}`), shared: false, pages: [key],
          buttons: [...new Set(g.pages.get(key)!.ctas)].sort(), buttonsWhere: 'page',
        });
      }
    }
  }
  return out.sort((a, b) => bytes(a.fingerprint, b.fingerprint));
}

/** The question's state: form metadata only. A fact not recorded is left out, never "none". */
export function formState(f: DistinctForm): string {
  const examples = [...f.pages].sort((a, b) => a.length - b.length || bytes(a, b)).slice(0, EXAMPLE_PAGES);
  const lines = [
    f.shared ? `Where: ${f.pages.length} pages of the site, like ${examples.join(', ')}` : `Where: one page, ${f.pages[0]}`,
    f.actionHost === null ? 'Sends to: no web address' : f.selfAction ? 'Sends to: this site' : `Sends to: another site, ${f.actionHost}`,
    `Sent with: ${f.method}`,
    `Field types: ${f.inputs.length ? f.inputs.join(', ') : 'none of password, email, tel, date, number, file, search or card'}`,
  ];
  if (f.cartAdd) lines.push('Adds to a cart: yes');
  if (f.buttons.length) lines.push(`${f.buttonsWhere === 'page' ? 'Buttons on its page' : 'Buttons in the site’s header and footer'}: ${f.buttons.join(', ')}`);
  return lines.join('\n');
}

const ADDRESS_WORDS: Partial<Record<FormPurpose, readonly string[]>> = {
  contact: ['contact', 'contact-us', 'kontakt', 'contacto'],
  lead: ['quote', 'enquiry', 'inquiry', 'book', 'booking', 'appointment'],
  signup: ['signup', 'sign-up', 'register', 'join'],
  login: ['login', 'log-in', 'signin', 'sign-in', 'account'],
  search: ['search'],
  checkout: ['checkout', 'cart'],
  newsletter: ['newsletter', 'subscribe'],
};
const BUTTONS: Partial<Record<FormPurpose, readonly string[]>> = {
  newsletter: ['subscribe'],
  lead: ['get_quote', 'book_now'],
  contact: ['contact_us'],
  signup: ['sign_up', 'start_trial'],
  checkout: ['checkout', 'buy_now'],
  cart: ['add_to_cart'],
};

/** The FORM FACTS that support a purpose: its why line. Fixed order: fields, buttons, address, where. */
export function formFacts(purpose: FormPurpose, f: DistinctForm): string[] {
  const out: string[] = [];
  const has = (t: string) => f.inputs.includes(t);
  if (purpose === 'cart' && f.cartAdd) out.push('adds_to_cart');
  if (purpose === 'checkout' && has('cc')) out.push('has_card_fields');
  if (purpose === 'search' && has('search')) out.push('has_search_box');
  if (purpose === 'search' && f.siteSearch) out.push('sends_to_search');
  if (['newsletter', 'lead', 'contact', 'signup'].includes(purpose) && has('email')) out.push('has_email_field');
  if (['lead', 'contact'].includes(purpose) && has('tel')) out.push('has_phone_field');
  if (['signup', 'login'].includes(purpose) && has('password')) out.push('has_password_field');
  for (const b of BUTTONS[purpose] ?? []) if (f.buttons.includes(b)) out.push(`button:${b}`);
  const words = ADDRESS_WORDS[purpose] ?? [];
  if (!f.shared) {
    const segs = f.pages[0]!.split('/').filter(Boolean);
    const word = words.find((w) => segs.some((s) => s === w || `-${s}-`.includes(`-${w}-`)));
    if (word) out.push(`address_word:${word}`);
  }
  if (purpose === 'newsletter' && f.shared) out.push('shared');
  return out;
}

export interface FormRulesReading {
  purpose: FormPurpose;
  /** Settled: never asked (a cart add, card fields, a search box). */
  settled: boolean;
  facts: string[];
}

/** What the form's own facts say without asking. */
export function formRules(f: DistinctForm): FormRulesReading | null {
  const has = (t: string) => f.inputs.includes(t);
  const settled = (purpose: FormPurpose): FormRulesReading => ({ purpose, settled: true, facts: formFacts(purpose, f) });
  if (has('cc')) return settled('checkout');
  if (f.cartAdd) return settled('cart');
  if ((has('search') || f.siteSearch) && !has('email') && !has('password')) return settled('search');
  if (has('password')) {
    const purpose: FormPurpose = f.buttons.some((b) => b === 'sign_up' || b === 'start_trial') ? 'signup' : 'login';
    return { purpose, settled: false, facts: formFacts(purpose, f) };
  }
  return null;
}

export interface FormReading {
  status: Exclude<FormStatus, 'confirmed'>;
  purpose: FormPurpose | null;
  /** Needs you: the readings that fit (one or two), in the fixed purpose order. */
  candidates: FormPurpose[] | null;
  facts: Partial<Record<FormPurpose, string[]>>;
  notSortedReason: 'not_read_yet' | null;
  rulesPurpose: FormPurpose | null;
  askedPurpose: FormPurpose | null;
}

const ORDER = new Map<string, number>(FORM_PURPOSES.map((p, i) => [p, i]));

/** The reading the store holds, given the answer (`undefined`: not asked). */
export function formReading(f: DistinctForm, answer: FormPurpose | null | undefined): FormReading {
  const rules = formRules(f);
  const asked = rules?.settled ? null : (answer ?? null);
  const base = { rulesPurpose: rules?.purpose ?? null, askedPurpose: asked, notSortedReason: null };
  if (asked === null) {
    if (rules) return { ...base, status: 'estimated', purpose: rules.purpose, candidates: null, facts: { [rules.purpose]: rules.facts } };
    return { ...base, status: 'not_sorted', purpose: null, candidates: null, facts: {}, notSortedReason: 'not_read_yet' };
  }
  if (rules && rules.purpose === asked) return { ...base, status: 'estimated', purpose: asked, candidates: null, facts: { [asked]: rules.facts } };
  if (rules) {
    const candidates = [rules.purpose, asked].sort((a, b) => ORDER.get(a)! - ORDER.get(b)!);
    return { ...base, status: 'needs_you', purpose: null, candidates, facts: { [rules.purpose]: rules.facts, [asked]: formFacts(asked, f) } };
  }
  // Owner 2026-11-11: the model's lone "other" is taken as Estimated. It names nothing countable and only takes the
  // form out of the counts, so the owner is not asked. Every other lone answer still needs a form fact, or the owner.
  if (asked === 'other') return { ...base, status: 'estimated', purpose: 'other', candidates: null, facts: { other: [] } };
  const facts = formFacts(asked, f);
  if (facts.length === 0) return { ...base, status: 'needs_you', purpose: null, candidates: [asked], facts: { [asked]: [] } };
  return { ...base, status: 'estimated', purpose: asked, candidates: null, facts: { [asked]: facts } };
}

const BUTTON_WORDS: Record<string, string> = {
  subscribe: 'Subscribe', get_quote: 'Get a quote', book_now: 'Book now', contact_us: 'Contact us', sign_up: 'Sign up',
  start_trial: 'Start free trial', checkout: 'Checkout', buy_now: 'Buy now', add_to_cart: 'Add to cart',
};
const FIELD_WORDS: Record<string, string> = {
  has_email_field: 'an email field', has_phone_field: 'a phone field', has_password_field: 'a password field',
  has_search_box: 'a search box', has_card_fields: 'card fields',
};

const joined = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** The why line in the owner's words, from form facts only. `pages`: how many pages a shared form is on. */
export function formWhy(codes: readonly string[], pages?: number): string {
  const has: string[] = [];
  const rest: string[] = [];
  let adds = false;
  for (const c of codes) {
    if (FIELD_WORDS[c]) has.push(FIELD_WORDS[c]!);
    else if (c.startsWith('button:') && BUTTON_WORDS[c.slice(7)]) has.push(`a ${BUTTON_WORDS[c.slice(7)]} button`);
    else if (c === 'adds_to_cart') adds = true;
    else if (c.startsWith('address_word:')) rest.push(`its page address has “${c.slice(13)}”`);
    else if (c === 'shared') rest.push(typeof pages === 'number' && pages > 0 ? `on ${pages} pages` : 'on many pages');
    else if (c === 'listing_pages_only') rest.push('used only on search and collection pages, with many fields');
    else if (c === 'product_pages_only') rest.push('used only on product pages');
    else if (c === 'sends_to_search') rest.push('sends to the site’s search');
    else if (c === 'named_on_other_sites') rest.push(`site owners named this same form this way on ${SHARED_FORM_SITES} or more sites`);
  }
  const head = [adds ? 'Adds to the cart' : '', has.length ? `${adds ? 'has' : 'Has'} ${joined(has)}` : ''].filter(Boolean).join(' and ');
  const line = [head, ...rest].filter(Boolean).join('; ');
  return line ? line[0]!.toUpperCase() + line.slice(1) : '';
}

/** The question asked of one form. Null is every failure and every answer outside the 8. */
export type AskFormPurpose = (
  question: string,
  state: string,
  answers: readonly FormPurpose[],
  criteria: Readonly<Record<FormPurpose, string>>,
  onCall: (facts: VendorCallFacts) => void,
) => Promise<string | null>;

const PURPOSES = new Set<string>(FORM_PURPOSES);

export async function askFormPurpose(ask: AskFormPurpose, f: DistinctForm, onCall: (c: VendorCallFacts) => void): Promise<FormPurpose | null> {
  const answer = await ask(FORM_PURPOSE_QUESTION, formState(f), FORM_PURPOSES, FORM_PURPOSE_CRITERIA, onCall);
  return typeof answer === 'string' && PURPOSES.has(answer) ? (answer as FormPurpose) : null;
}

// ── a tracked form event's own form (by the tag's fingerprint) ─────────────

export interface MatchableForm {
  actionHost: string | null;
  selfAction: boolean;
  inputs: readonly string[];
  status: string;
  purpose: FormPurpose | null;
}

