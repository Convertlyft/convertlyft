/**
 * The page types vocabulary, said once (Page types epic; cvl-pt-work ARCHITECTURE C2/H0).
 *
 * Store and API values only. The words an owner reads live in
 * apps/web/src/dashboard/internals/pageTypesCopy.js. 0311's CHECK lists are these arrays (0421 added `search`),
 * and packages/db/tests/page-types-vocabulary.test.ts holds the two equal.
 */

/** The 17 types: a closed list, in a fixed order (needs-you candidates are sorted by it); `other` stays last. */
export const PAGE_TYPES = [
  'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact',
  'booking', 'service', 'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other',
] as const;
export type PageType = (typeof PAGE_TYPES)[number];

export const PAGE_TYPE_STATUSES = ['confirmed', 'estimated', 'needs_you', 'not_sorted'] as const;
export type PageTypeStatus = (typeof PAGE_TYPE_STATUSES)[number];

export const NOT_SORTED_REASONS = ['not_read_yet', 'not_reachable', 'no_content', 'seen_in_visits_only'] as const;
export type NotSortedReason = (typeof NOT_SORTED_REASONS)[number];

/** Who set a row: you, a teammate, your rule, a connected app, or the system's own reading. */
export const SET_BY_KINDS = ['you', 'teammate', 'your_rule', 'app', 'system'] as const;
export type SetByKind = (typeof SET_BY_KINDS)[number];

/**
 * The owner's names of the 17 (UX research §5.3), for the words the SERVER says: a funnel notice, a
 * preview's sentence. The room's own copy is apps/web/src/dashboard/internals/pageTypesCopy.js
 * PAGE_TYPE_NAMES; apps/web/tests/page-types-owner-rules-ui.test.ts holds the two equal.
 */
export const PAGE_TYPE_LABELS: Readonly<Record<PageType, string>> = Object.freeze({
  home: 'Home',
  category_listing: 'Category pages',
  product: 'Product pages',
  cart: 'Cart',
  checkout: 'Checkout',
  pricing: 'Pricing',
  signup: 'Sign-up',
  contact: 'Contact',
  booking: 'Booking',
  service: 'Service pages',
  blog_post: 'Blog posts',
  blog_index: 'Blog home',
  about: 'About',
  legal: 'Legal',
  thank_you: 'Thank-you pages',
  search: 'Search results',
  other: 'Other',
});

/** One page of a type, in a sentence: "… is now a Service page". */
export const PAGE_TYPE_ONE: Readonly<Record<PageType, string>> = Object.freeze({
  home: 'your Home page',
  category_listing: 'a Category page',
  product: 'a Product page',
  cart: 'a Cart page',
  checkout: 'a Checkout page',
  pricing: 'a Pricing page',
  signup: 'a Sign-up page',
  contact: 'a Contact page',
  booking: 'a Booking page',
  service: 'a Service page',
  blog_post: 'a Blog post',
  blog_index: 'your Blog home',
  about: 'an About page',
  legal: 'a Legal page',
  thank_you: 'a Thank-you page',
  search: 'a Search results page',
  other: 'a page of another type',
});
