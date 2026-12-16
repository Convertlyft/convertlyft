/**
 * The words `cvl_check_claim` answers a failure in. A bare `rule: 2` told a
 * model nothing it could act on; every failure now carries a stable
 * `rule_code` to branch on and a `rule_text` to read.
 */
import { PAGE_TYPES, type PageType } from '../../../../packages/db/src/page-types/types';

export const RULES = {
  numeral_unsupported: {
    rule: 2,
    text: 'None of the submitted evidence carries this number for the figure the sentence names. Quote the figure\'s own value or display, and name the figure.',
  },
  // CVL-609 (owner (b), Orch ruling 2026-10-31): a figure always carries its scope.
  scope_unnamed: {
    rule: 2,
    text: 'This number is a figure of evidence filtered to one device or country (phones only, one country only), and the sentence does not say which, so it states a part as the whole. Say which, as in "on phones" or "from Turkey"; the number must still be that figure\'s.',
  },
  direction_contradicts: {
    rule: 4,
    text: 'The sentence says the figure moved one way and the change in the evidence says it moved the other way.',
  },
  no_previous_window: {
    rule: 5,
    text: 'The sentence compares, but none of the submitted evidence carries a previous value or change for the figure it names.',
  },
  no_equivalence_test: {
    rule: 6,
    text: '"No effect" or "unchanged" needs a passed equivalence test in the evidence, and none was submitted. Say it cannot be told yet.',
  },
  figure_not_published: {
    rule: 7,
    text: 'This figure was not published (its state is not ok), so no number may be stated for it. Say why it is missing instead.',
  },
  absent_not_zero: {
    rule: 7,
    text: 'This figure has no measured value in the evidence, and absent is not zero. Say there is no figure for this window, and why, rather than that it was 0.',
  },
  modelled_unlabelled: {
    rule: 8,
    text: 'An estimate (evidence class modelled) must be called estimated and must name its model owner.',
  },
  window_mismatch: {
    rule: 11,
    text: 'The date or period the sentence states is not inside the window the evidence was measured over, or no evidence carries a window to check it against. State the evidence\'s own window.',
  },
  // CVL-446 W1: copy mode (against: "site") — the site's own crawled pages never say it.
  not_on_site: {
    rule: 13,
    text: 'The site\'s own pages never say this: a figure, price, time, guarantee, superlative, credential or name the sentence states is not on them. Quote the page, or leave the claim out.',
  },
  rate_without_denominator: {
    rule: 12,
    text: 'A rate must be stated with its denominator: name the count it is out of, as in "x% of N visits", using the count from the evidence.',
  },
} as const;

export type RuleCode = keyof typeof RULES;

/**
 * Does the sentence say, in words, that a figure was zero — "no revenue",
 * "zero revenue", "revenue was none"? Only checked for a figure the receipt
 * holds no value for, where that sentence turns an absence into a zero.
 */
export function saysZero(sentence: string, figureName: string): string | null {
  const words = figureName.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  for (const w of words) {
    const before = new RegExp(`\\b(?:no|zero)\\s+(?:[a-z]+\\s+)?${w}s?\\b`, 'i').exec(sentence);
    if (before) return before[0];
    const after = new RegExp(`\\b${w}s?\\s+(?:was|were|is|are|came to|totall?ed)\\s+(?:zero|none|nil|nothing)\\b`, 'i').exec(sentence);
    if (after) return after[0];
  }
  return null;
}

/**
 * PT18 — the page types a sentence names, in the owner's words ("Product pages", "the Home page",
 * "Blog posts") or the API's (`blog_post`). A single-word type counts only as "<word> page(s)",
 * because "about", "home" and "contact" are ordinary words; "Other pages" only capitalised.
 */
const TYPE_PHRASES: Record<PageType, RegExp> = {
  home: /\bhome ?pages?\b|\bhomepage\b/i,
  category_listing: /\bcategory(?:[ _]listing)? pages?\b|\blisting pages?\b|\bcategory_listing\b/i,
  product: /\bproduct pages?\b/i,
  cart: /\bcart pages?\b/i,
  checkout: /\bcheckout pages?\b/i,
  pricing: /\bpricing pages?\b/i,
  signup: /\bsign[- ]?up pages?\b/i,
  contact: /\bcontact pages?\b/i,
  booking: /\bbooking pages?\b/i,
  service: /\bservice pages?\b/i,
  blog_post: /\bblog[ _]posts?\b/i,
  blog_index: /\bblog (?:home|index)\b|\bblog_index\b/i,
  about: /\babout pages?\b/i,
  legal: /\blegal pages?\b/i,
  thank_you: /\bthank[- _]?you pages?\b|\bthank_you\b/i,
  search: /\bsearch results? pages?\b|\bsearch results\b/i,
  other: /\bOther pages?\b/,
};

/** The page types the sentence names — empty when it names none. */
export function typesNamed(sentence: string): Set<PageType> {
  return new Set(PAGE_TYPES.filter((type) => TYPE_PHRASES[type].test(sentence)));
}

/** The page type a receipt row is about: its own `type`, or its `page_type.type` (cvl_paths and friends). */
export function rowPageType(row: Record<string, unknown>): PageType | undefined {
  const own = row.type;
  const nested = row.page_type !== null && typeof row.page_type === 'object' ? (row.page_type as Record<string, unknown>).type : undefined;
  for (const v of [own, nested]) if (typeof v === 'string' && (PAGE_TYPES as readonly string[]).includes(v)) return v as PageType;
  return undefined;
}
