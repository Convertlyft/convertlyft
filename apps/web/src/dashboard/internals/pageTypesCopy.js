/**
 * PAGE TYPES — every word an owner reads about a page's type, said once (Page types epic;
 * cvl-pt-work GLOBAL-CONSTRAINTS "Words", UX research §5).
 *
 * The why line's sentences are the page facts in packages/db/src/page-types/why.ts (shared with the
 * API); this file says everything else: the type names, the four statuses, and why a page is not
 * sorted yet. No method is ever named — the owner is told what the page is and how sure we may be,
 * never how it was decided. apps/web/tests/page-types-seo-grid.test.ts scans these strings.
 */
import { whyLine } from '../../../../../packages/db/src/page-types/why';
import { RIGHT_LABELS } from './team-logic';
import { longDate } from './settingsPage';
import { zoneWords } from './reportZone';
import { ROOMS, RESULTS } from '../../../../../packages/db/src/owner-words';

/** The 17 types in the fixed order (packages/db/src/page-types/types.ts PAGE_TYPES), the owner's way. */
export const PAGE_TYPE_NAMES = Object.freeze({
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

/** One page of a type, in a sentence ("… is now a Service page"); the server says the same (types.ts PAGE_TYPE_ONE). */
export const PAGE_TYPE_ONE = Object.freeze({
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

/** The four statuses an owner sees. */
export const STATUS_WORDS = Object.freeze({
  confirmed: 'Confirmed',
  estimated: 'Estimated',
  needs_you: 'Needs you',
  not_sorted: 'Not sorted yet',
});

/** Why a page has no type yet, in a sentence. */
export const NOT_SORTED_WORDS = Object.freeze({
  not_read_yet: 'Nothing on this page points to one type yet.',
  not_reachable: 'We could not open this page: it asks for a login, or it refused us.',
  no_content: 'There is no page to read at this address: an error, a redirect or a file.',
  seen_in_visits_only: 'Visitors reach this address, but it was not in the last crawl of your site.',
});

/** CVL-388 R-S5-09: a visited page no crawl has read yet, typed by its address alone (docs/GLOSSARY.md PAGE_TYPES). */
export const FROM_ADDRESS = 'Estimated from its address';

/** The grid cell when a page has no type. */
export const NO_TYPE_YET = 'No type yet';

/** The drawer's section title. */
export const PAGE_TYPE_HEADING = 'Page type';

/** Joins the two candidates of a page that needs you. */
export const OR_WORD = 'or';

/** Above the two types of a page that needs you (PT7). Neither is called first, likelier or ours. */
export const NEEDS_YOU_LEAD = 'We could not settle which of these two types this page is. What the page shows for each:';

/** One of the two types when the page shows nothing that points to it. */
export const NO_FACTS_FOR_TYPE = 'Nothing on the page points to it directly.';

/** Two types in the fixed order (PAGE_TYPE_NAMES), whatever order they came in. */
export function inTypeOrder(types) {
  const order = Object.keys(PAGE_TYPE_NAMES);
  return [...types].sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

/**
 * The evidence class FOLLOWS THE STATUS, never the method: Confirmed is a record someone made
 * (`indexed`); Estimated and Needs you are estimates (`modelled`, shown as "estimated"). Not sorted
 * yet carries no claim.
 */
export function pageTypeEvidence(status) {
  if (status === 'confirmed') return 'indexed';
  if (status === 'estimated' || status === 'needs_you') return 'modelled';
  return null;
}

/** The type's name, or null for a value outside the 17. */
export function pageTypeName(type) {
  return Object.hasOwn(PAGE_TYPE_NAMES, type) ? PAGE_TYPE_NAMES[type] : null;
}

/** The why line of one reading, from its page facts. */
export function whyFor(facts, type) {
  const codes = facts && typeof facts === 'object' && Array.isArray(facts[type]) ? facts[type] : [];
  return whyLine(codes);
}

// ── the Page types room (PT8) ───────────────────────────────────────────────

export const ROOM_TITLE = ROOMS.pageTypes.heading;
export const CARDS_LABEL = 'Your pages by type';

/** One line under each card's name: what pages of that type are for. */
export const PAGE_TYPE_PURPOSE = Object.freeze({
  home: 'The front door of your site.',
  category_listing: 'Pages that list several products.',
  product: 'Pages about one product each.',
  cart: 'Where visitors look over what they picked.',
  checkout: 'Where visitors pay.',
  pricing: 'Your plans and what they cost.',
  signup: 'Where visitors make an account.',
  contact: 'How visitors reach you.',
  booking: 'Where visitors book a time with you.',
  service: 'Pages about one service each.',
  blog_post: 'Articles and posts.',
  blog_index: 'The page that lists your posts.',
  about: 'Who you are.',
  legal: 'Terms, privacy and your policies.',
  thank_you: 'What visitors see once they are done.',
  search: 'What your site shows for a search.',
  other: 'Pages that fit none of the other types.',
});

export const NOT_SORTED_TITLE = 'Not sorted yet';
export const NOT_SORTED_PURPOSE = 'Pages without a type yet, and why.';
/** Why a page has no type yet, in a few words (a card line; the drawer has NOT_SORTED_WORDS). */
export const NOT_SORTED_SHORT = Object.freeze({
  not_read_yet: 'Not read yet',
  not_reachable: "We couldn't open it",
  no_content: 'Nothing to read on it',
  seen_in_visits_only: 'Seen in visits, not read yet',
  behind_checkout: "Behind your checkout; we can't open it",
});

/** A count in full, the owner's en-US format. */
const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? x.toLocaleString('en-US') : String(x));
const plural = (x, one, many) => (x === 1 ? `1 ${one}` : `${n(x)} ${many}`);

export const pagesWord = (x) => plural(x, 'page', 'pages');
export const visitsWord = (x) => (x === 0 ? 'No visits' : plural(x, 'visit', 'visits'));

// The headline (UX research §5.2). Never "100%", never a claim about how right the types are.
export const EVERY_PAGE = 'Every page has a type.';
export const ALL_VISITS = 'All your visits land on pages with a type.';
export const UNDER_ONE = 'Under 1% of your visits land on pages with a type.';
export const coverageLine = (pct) => `${pct}% of your visits land on pages with a type.`;
export const needYouLine = (x) => (x === 1 ? '1 page needs you.' : `${n(x)} pages need you.`);
export function pagesLine(typed, pages, needs) {
  const head = typed === pages ? `All ${n(pages)} pages have a type` : `${n(typed)} of ${n(pages)} pages have a type`;
  return needs > 0 ? `${head}; ${n(needs)} ${needs === 1 ? 'needs' : 'need'} you.` : `${head}.`;
}
export const readingLine = (x) => (Number.isInteger(x) ? `Reading your site: ${pagesWord(x)} so far.` : 'Reading your site now.');
export function windowCaption(window, views) {
  const span = window?.from && window?.to ? ` (${window.from} to ${window.to}, ${zoneWords()})` : '';
  return `Visits are page views over the last ${window?.days ?? 30} days${span}: ${n(views)} in all, on every page.`;
}
export const NO_VISITS_CAPTION = 'No visits reached your site in the last 30 days, so pages are counted instead.';
export const SORTING = 'We have read your site and are sorting its pages. They show here when that is done.';
export const NEVER_READ = "We haven't read your site yet.";
export const NEVER_READ_WHY = "Reading it sorts every page by what it's for: products, categories, contact pages and so on.";
export const READ_MY_SITE = 'Read my site';
export const READ_STARTED = 'Reading your site now. Pages show here as they are sorted.';
export const READ_FAILED = 'Your site could not be read just now. Try again in a few minutes.';
export const NO_RIGHT_TO_READ = 'Your seat cannot start a read of the site. The owner can.';

// The Needs you lane.
export const LANE_TITLE = 'Needs you';
export const LANE_WHY = "Each of these pages reads two ways. Pick the one that fits and we'll remember it.";
export const LANE_ORDER = 'Most visited first.';
export const OTHER_TYPE = 'Other…';
export const markAs = (path, name) => `Mark ${path} as ${name}`;
/** Other…'s name starts with its visible word (WCAG 2.5.3) and says which page it is for. */
export const otherFor = (path) => `${OTHER_TYPE} (pick another type for ${path})`;
export const NO_RIGHT_TO_SET = `Only the owner, or someone the owner gave the ${RIGHT_LABELS.tasks} right, can set page types.`;

// What a change just did.
/** "/pages/gift-wrapping is now a Service page." */
export const markedAs = (path, type) => `${path} is now ${PAGE_TYPE_ONE[type] ?? PAGE_TYPE_NAMES[type] ?? type}.`;
export const PUT_BACK = 'Put back as it was.';
export const UNDO_WORD = 'Undo';
export function setFailure(res) {
  if (res?.status === 403) return NO_RIGHT_TO_SET;
  if (!res || res.status === 0) return "We couldn't reach the server. Nothing was changed.";
  return "That didn't save. Nothing was changed.";
}
export function undoFailure(res) {
  if (res?.status === 409) return 'That change was already undone.';
  if (!res || res.status === 0) return "We couldn't reach the server. The change stays.";
  return "That couldn't be undone. Reload and look again.";
}

// Cards and the table.
export const shareOfVisits = (pct) => `${pct}% of visits`;
export const UNDER_ONE_SHARE = 'under 1% of visits';
export const MOST_VISITED = 'Most visited:';
export const otherTypes = (x) => `Other types (${n(x)})`;
export const ALL_TYPES = 'All page types';
export const GROUP_BY_FOLDER = 'Group by folder';
export const TOP_LEVEL = 'Top level';
export const PICK_TYPE = 'Pick a type';
export const showingOf = (shown, total) => `Showing ${n(shown)} of ${n(total)}`;
export const showMore = (x) => `Show ${n(x)} more`;
export const mostVisitedOf = (shown, total) => `The ${n(shown)} most visited of ${n(total)} pages are listed.`;
export const NO_PAGES_HERE = 'No pages of this type right now.';
/** Beside a type's page count: the Needs-you pages its table also lists. */
export const mightBeOne = (x) => `${n(x)} more might be one`;

// Attribution (owner ruling F-Q13): who set a Confirmed type.
export const SET_BY_YOU = 'set by you';
export const SET_BY_TEAMMATE = 'set by a teammate';
export const SET_BY_YOUR_RULE = 'set by your rule';
export const SET_BY_APP = 'set by a connected app';
export const setByName = (name) => `set by ${name}`;

// Loading and failure.
export const LOADING_LABEL = 'Loading your page types';
export const CANT_LOAD = "We couldn't load your page types just now.";
export const TRY_AGAIN = 'Try again';
export const RIGHTS_UNKNOWN = "We couldn't check whether your seat can set page types.";

// ── Paths grouped by page type (PT11) ─────────────────────────────────────────

export const GROUP_BY_TYPE = 'Group by page type';
export const BY_TYPE_TITLE = 'Pages by type';
export const COL_TYPE = 'Page type';
export const COL_VIEWS = 'Page views';
export const COL_STARTED = 'Visits that started here';
/** ARCHITECTURE R8: a type is credited with the conversions of the visits that began on it. */
export const COL_CONVERSIONS = `${RESULTS.unknown.headline} from visits that started here`;
export const NOUN_VIEWS = 'page views';
export const NOUN_VISITS = 'visits';
/** A share of the site's total, floored: it never rounds up into a claim. */
export const sharePct = (pct) => `${pct}%`;
export const UNDER_ONE_PCT = 'under 1%';
export const ofTotal = (x, total, noun) => `${n(x)} of ${n(total)} ${noun}`;
/** The phone's lines: one figure each, with its share. */
export const viewsLine = (x) => `${n(x)} ${x === 1 ? 'page view' : 'page views'}`;
export const startedLine = (x) => `${n(x)} ${x === 1 ? 'visit' : 'visits'} started here`;
/* [removed when published: a note that named a real site or a private business detail] */
export const phoneConversions = (of) => `${RESULTS.unknown.headline}: ${of}`;
/* [removed when published: a note that named a real site or a private business detail] */
export const conversionsOf = (x, visits) => `${n(x)} of ${n(visits)} ${visits === 1 ? 'visit' : 'visits'}`;
/** A type's row: how many pages, and how sure each is. */
export function typeMixLine(pages, confirmed, estimated) {
  if (confirmed > 0 && estimated > 0) return `${pagesWord(pages)}: ${n(confirmed)} ${STATUS_WORDS.confirmed}, ${n(estimated)} ${STATUS_WORDS.estimated}`;
  if (confirmed > 0) return `${pagesWord(pages)}, ${STATUS_WORDS.confirmed}`;
  return `${pagesWord(pages)}, ${STATUS_WORDS.estimated}`;
}
export const needsYouRowLine = (x) => `${pagesWord(x)} waiting for you to pick a type`;
export const notSortedRowLine = (x, seen) => (seen > 0 ? `${pagesWord(x)}, ${n(seen)} seen in visits but not read yet` : pagesWord(x));
export const SORT_THEM = 'Sort them';
export const SORT_THEM_LABEL = `Sort the pages that need you, in ${ROOMS.pageTypes.menu}`;
/** The table's window and denominators, said under it. */
export const byTypeCaption = (range, views, visits) =>
  `${range}, ${zoneWords()}: ${n(views)} page views and ${n(visits)} visits. A visit counts once, under the page it started on, and so does its ${RESULTS.unknown.one}. Page views and visits show each row’s share of the column’s total.`;
/**
 * The coverage block (the Page types room's headline figure). On Paths "visits" are visits that
 * started on a page, so this block says PAGE VIEWS, which is what the room counts, under its own
 * heading — one word, one count, on one screen.
 */
export const COVERAGE_HEADING = 'Page types, last 30 days';
export const coverageViewsLine = (pct) => `${pct}% of page views land on pages with a type.`;
export const ALL_VIEWS_TYPED = 'All page views land on pages with a type.';
export const UNDER_ONE_VIEWS = 'Under 1% of page views land on pages with a type.';
export const coverageCaption = (window, views) => {
  const span = window?.from && window?.to ? ` (${window.from} to ${window.to}, ${zoneWords()})` : '';
  return `Page views over the last ${window?.days ?? 30} days${span}: ${n(views)} in all, on every page. The same count as the ${ROOMS.pageTypes.menu} room.`;
};
export const NO_VIEWS_CAPTION = 'No page views in the last 30 days, so pages are counted instead.';
/** The coverage line's split by status: "Confirmed 80% · Estimated 14% · Needs you 4% · Not sorted yet 1%". */
export const coverageSplitLine = (parts) => parts.map(([status, share]) => `${STATUS_WORDS[status]} ${share}`).join(' · ');
export const REPORT_CANT_LOAD = 'Pages by type didn’t load. Nothing is lost, and nothing you did caused it.';
export const BY_TYPE_LOADING = 'Loading your pages by type';

// ── Top products and top category pages (PT12) ────────────────────────────────

/** The list's title, by `kind` (and the link to it from Paths, by page type). */
export const TOP_TITLE = Object.freeze({ product: 'Top products', category: 'Top category pages' });
export const TOP_LINK = Object.freeze({ product: TOP_TITLE.product, category_listing: TOP_TITLE.category });
/** What is ranked, and which pages count (owner ruling F-Q8), in the owner's words. */
export const TOP_INTRO = Object.freeze({
  product: 'Ranked by page views. Counted: product pages that are Confirmed, and pages with a /products/ address on your store.',
  category: 'Ranked by page views. Counted: category pages that are Confirmed, and pages with a /collections/ address on your store.',
});
export const TOP_EMPTY = Object.freeze({
  product: 'None of your product pages is counted yet: none is Confirmed, and none has a /products/ address on your store.',
  category: 'None of your category pages is counted yet: none is Confirmed, and none has a /collections/ address on your store.',
});
export const COL_PRODUCT = 'Product';
export const COL_CATEGORY = 'Category page';
export const COL_PRICE = 'Price';
export const COL_ADDED = 'Visits that added to cart';
export const NOUN_ADDED = 'visits that added to cart';
/** Owner ruling F-Q9, word for word, for the Needs-you pages; the arrow (ARROW) is drawn apart and not read. */
export const notCountedLine = (x) => `${pagesWord(x)} not counted — sort them`;
export const ARROW = '→';
/** The Estimated pages without a platform convention: confirmed in the type's own table, below. */
export const estimatedNotCounted = (x) => (x === 1
  ? '1 Estimated page isn’t counted until you confirm it'
  : `${n(x)} Estimated pages aren’t counted until you confirm them`);
/** Under an Estimated row the top list leaves out (round 2): what confirming it does. */
export const uncountedNote = (type) => `Not counted in ${TOP_LINK[type] ?? TOP_TITLE.product} until you confirm it`;
/** A type table's list of pages, as the Estimated line's target. */
export const everyPageOf = (type) => ({ product: 'Every product page', category_listing: 'Every category page' })[type]
  ?? `Every page: ${PAGE_TYPE_NAMES[type] ?? NOT_SORTED_TITLE}`;
/** A product page with no price in its Product markup: said, never guessed (the why line may still say it has one). */
export const NO_PRICE = 'No price in the page’s product details';
export const ATC_NOT_TRACKED = 'Add to cart isn’t tracked on this site, so add-to-carts aren’t shown.';
export const atcSince = (day) => `Add-to-carts are counted from ${day}, the first one recorded.`;
export const addedLine = (x) => `${n(x)} ${x === 1 ? 'visit' : 'visits'} added to cart`;
export const convertedLine = (x, visits) => `${n(x)} of ${n(visits)} ${visits === 1 ? 'visit' : 'visits'} converted`;
export const startedConvertedLine = (x, visits) => `${n(x)} of ${n(visits)} ${visits === 1 ? 'visit' : 'visits'} that started here converted`;
export const addressesToggle = (x, open) => `${open ? 'Hide' : 'Show'} its ${n(x)} addresses`;
export const topListed = (shown, total) => `The ${n(shown)} most viewed of ${n(total)} are listed.`;
export function topCaption(range, views, added, visits) {
  const counts = added == null
    ? `${n(views)} page views and ${n(visits)} visits on your site`
    : `${n(views)} page views, ${n(added)} visits that added to cart and ${n(visits)} visits on your site`;
  const shares = added == null ? 'Page views show each row’s share of the site’s total' : 'Page views and add-to-carts show each row’s share of the site’s total';
  return `${range}, ${zoneWords()}: ${counts}. ${shares}; ${RESULTS.unknown.many} are of the visits that started on that row’s pages.`;
}
export const topCantLoad = (title) => `${title} didn’t load. Nothing is lost, and nothing you did caused it.`;
/** The scrolling table's own name: a landmark apart from the section it sits in. */
export const topTableLabel = (title) => `${title}, as a table`;
export const topLoading = (title) => `Loading ${title.toLowerCase()}`;

// ── owner corrections and your rules (PT9) ────────────────────────────────

/**
 * The in-place change: its name starts with the word it shows (WCAG 2.5.3), then which page. A page of
 * one of your own types (PT24) shows that type's name.
 */
/** @param {string} path @param {string | null | undefined} type @param {string | null} [customName] */
export const changeTypeFor = (path, type, customName = null) => {
  if (customName) return `${customName} (change the type of ${path})`;
  return Object.hasOwn(PAGE_TYPE_NAMES, type ?? '') ? `${PAGE_TYPE_NAMES[type]} (change the type of ${path})` : `${PICK_TYPE} (for ${path})`;
};

/* [removed when published: a note that named a real site or a private business detail] */
const whereOf = (r) => (r?.kind === 'under' ? `under ${r.pattern}` : `like ${r?.example ?? r?.pattern ?? ''}`);
/** After a change: "Are all pages under /services/ Service pages?" */
export const similarQuestion = (r, type) => `Are all pages ${whereOf(r)} ${r?.customType?.name ?? PAGE_TYPE_NAMES[type] ?? type}?`;
export const SHOW_ME = 'Show me';
export const NOT_NOW = 'Not now';
export const APPLY = 'Apply';
export const COUNTING = 'Counting the pages';
export const CANT_COUNT = "We couldn't count the pages just now.";
export function matchLine(matches, change) {
  const head = matches === 1 ? '1 page matches.' : `${n(matches)} pages match.`;
  if (change === 0) return `${head} None of them would change.`;
  if (change === matches) return `${head} ${matches === 1 ? 'It will change.' : 'All of them will change.'}`;
  return `${head} ${n(change)} of them will change.`;
}
export const keptLine = (x) => `${pagesWord(x)} you confirmed yourself won't change.`;
export const ALSO_NEW = 'Also new pages like these';
export const ALSO_NEW_HELP = 'New pages we find here later get this type too.';
export const FOR_EXAMPLE = 'For example';
/** One example, in a line: "Contact → Service pages", "Estimated → Confirmed, set by your rule" (PT10), or "Stays Contact". */
export function exampleLine(e, type) {
  const now = e.status === 'needs_you' || e.status === 'not_sorted' ? STATUS_WORDS[e.status] : PAGE_TYPE_NAMES[e.type] ?? '—';
  if (!e.changes) return `Stays ${now}`;
  if (e.type === type) return `${STATUS_WORDS[e.status] ?? now} → ${STATUS_WORDS.confirmed}, ${SET_BY_YOUR_RULE}`;
  return `${now} → ${PAGE_TYPE_NAMES[type] ?? type}`;
}
/** The visits on the matching pages, measured, with the denominator and the window — never a bare share. */
export function similarVisits(v) {
  if (!v) return null;
  if (!(v.total > 0)) return `No visits reached your site in the last ${v.window?.days ?? 30} days, so this is pages only.`;
  return `${n(v.matched)} of ${n(v.total)} page views over the last ${v.window?.days ?? 30} days `
    + `(${v.window?.from} to ${v.window?.to}, ${zoneWords()}) landed on these pages.`;
}
/** "Pages under /services/ are Service pages" — one of your page type rules, as a sentence (your own type's name, PT24). */
export const ruleSentence = (r) => `Pages ${whereOf(r)} are ${r?.customType?.name ?? PAGE_TYPE_NAMES[r?.type] ?? r?.type}`;
export function appliedLine(r, changed) {
  return `${ruleSentence(r)}. ${pagesWord(changed)} changed.`;
}

// Settings → Page type rules.
export const RULES_TITLE = 'Page type rules';
export const RULES_HELP = `Made when you say yes to “Are all pages …?” in ${ROOMS.pageTypes.menu}.`;
export const RULES_NONE = 'None yet.';
export const GO_TO_PAGE_TYPES = `Go to ${ROOMS.pageTypes.menu}`;
export const REMOVE = 'Remove';
export const KEEP = 'Keep';
export const NO_RIGHT_TO_REMOVE = `Only the owner, or someone the owner gave the ${RIGHT_LABELS.tasks} right, can remove one.`;
export const ALREADY_REMOVED = 'Already removed. Reload and look again.';
/** Who made it and when: "12 pages · set by you on Oct 14, 2026"; none left: "Matches no pages now · …". */
export function ruleMeta(r, team) {
  let who;
  if (r.createdBy === 'app') who = r.createdLabel ? setByName(r.createdLabel) : SET_BY_APP;
  else if (r.createdByUser && r.createdByUser === team?.you?.user_id) who = SET_BY_YOU;
  else {
    const member = (team?.members ?? []).find((m) => m.user_id && m.user_id === r.createdByUser);
    who = member?.email ? setByName(member.email) : r.createdBy === 'you' ? 'set by the owner' : SET_BY_TEAMMATE;
  }
  const pages = r.pages > 0 ? pagesWord(r.pages) : 'Matches no pages now';
  return `${pages} · ${who} on ${longDate(r.createdAt)}`;
}
/** What Remove does, said before it does it: the pages leave the type and show their reading again. */
export function removeAsk(r) {
  if (!(r.pages > 0)) return 'Remove it? No page changes.';
  if (r.pages === 1) return `Remove it? Its 1 page stops being ${r.customType?.name ?? PAGE_TYPE_ONE[r.type] ?? r.type} and goes back to what we'd show without your rule.`;
  return `Remove it? Its ${n(r.pages)} pages stop being ${r.customType?.name ?? PAGE_TYPE_NAMES[r.type] ?? r.type} and go back to what we'd show without your rule.`;
}
export function removedLine(x) {
  if (!(x > 0)) return 'Removed.';
  return x === 1 ? "Removed. 1 page went back to what we'd show without your rule." : `Removed. ${n(x)} pages went back to what we'd show without your rule.`;
}

// ── your own page types (PT24) ───────────────────────────────────────────
// The name is the owner's text: drawn as text everywhere (React escapes it), never as markup.

export const YOUR_TYPES_TITLE = 'Your page types';
export const YOUR_TYPES_HELP = 'Your own names for kinds of pages, each under one of the built-in types. Your name shows wherever a page type is shown; What to do, Top products and funnel suggestions treat its pages as the built-in type it sits under.';
export const YOUR_TYPES_NONE = 'None yet.';
/** Where one of your types sits: "Under Service pages". */
export const underParent = (parent) => `Under ${PAGE_TYPE_NAMES[parent] ?? parent}`;
export const NAME_LABEL = 'Name';
export const PARENT_LABEL = 'Sits under';
export const PARENT_HELP = 'It can’t move to another one later. To change it, retire it and add a new one.';
export const ADD_TYPE = 'Add page type';
export const ADD = 'Add';
export const RENAME = 'Rename';
export const SAVE = 'Save';
export const CANCEL = 'Cancel';
export const RETIRE = 'Retire';
export const NO_RIGHT_TO_EDIT_TYPES = `Only the owner, or someone the owner gave the ${RIGHT_LABELS.tasks} right, can add, rename or retire one.`;
export const ALREADY_RETIRED = 'Already retired. Reload and look again.';
export const nameCount = (len, max) => `${n(len)} of ${n(max)} characters`;
export const addedType = (name) => `Added ${name}.`;
export const renamedType = (name) => `Renamed to ${name}.`;
/** Who added it and when: "Under Service pages · 5 pages · added by you on Oct 15, 2026". */
export function customMeta(c, team) {
  let who;
  if (c.created_by === 'app') who = c.created_label ? `added by ${c.created_label}` : 'added by a connected app';
  else if (c.created_by_user && c.created_by_user === team?.you?.user_id) who = 'added by you';
  else {
    const member = (team?.members ?? []).find((m) => m.user_id && m.user_id === c.created_by_user);
    who = member?.email ? `added by ${member.email}` : c.created_by === 'you' ? 'added by the owner' : 'added by a teammate';
  }
  return `${underParent(c.parent)} · ${pagesWord(c.pages ?? 0)} · ${who} on ${longDate(c.created_at)}`;
}
/** What Retire does, said before it does it. */
export function retireAsk(c) {
  if (!(c.pages > 0)) return 'Retire it? No page changes.';
  if (c.pages === 1) return `Retire it? Its 1 page goes back to being ${PAGE_TYPE_ONE[c.parent] ?? c.parent}.`;
  return `Retire it? Its ${n(c.pages)} pages go back to being ${PAGE_TYPE_NAMES[c.parent] ?? c.parent}.`;
}
export function retiredLine(name, x, parent) {
  if (!(x > 0)) return `${name} retired. No page changed.`;
  return x === 1
    ? `${name} retired. 1 page went back to being ${PAGE_TYPE_ONE[parent] ?? parent}.`
    : `${name} retired. ${n(x)} pages went back to being ${PAGE_TYPE_NAMES[parent] ?? parent}.`;
}
/* [removed when published: a note that named a real site or a private business detail] */
export const inCustomLine = (x, name) => `+${pagesWord(x)} in ${name}`;
/** After a page was set to one of your types. */
export const markedAsName = (path, name) => `${path} is now ${name}.`;
/** The server's own words for a refused name, else the room's. */
export const customFailure = (res) => (typeof res?.body?.error === 'string' && res.status >= 400 && res.status < 500 && res.status !== 403 ? res.body.error : setFailure(res));

// ── suggested folders (PT10) ─────────────────────────────────────────────

export const SUGGESTIONS_TITLE = 'Suggestions';
const SUGGESTIONS_WHY = 'Folders where every estimated page reads as the same type. Nothing changes until you press Apply.';
export const DISMISS = 'Dismiss';
export const NO_RIGHT_TO_APPLY = `Only the owner, or someone the owner gave the ${RIGHT_LABELS.tasks} right, can apply these.`;
/** "(Suggested) Pages under /collections/ are Category pages": offered to the owner, theirs once applied. */
export const suggestedSentence = (s) => `(Suggested) ${ruleSentence(s)}`;
/** "12 pages · 34% of visits (30 days)" (visits are page views, as the cards say); pages only when none were counted. */
export function suggestionMeta(s) {
  const pages = pagesWord(s.pages);
  const v = s.visits;
  if (!(v?.total > 0)) return pages;
  const days = `(${v.window?.days ?? 30} days)`;
  const pct = Math.floor((v.matched * 100) / v.total);
  if (pct > 0) return `${pages} · ${pct}% of visits ${days}`;
  return `${pages} · ${v.matched > 0 ? 'under 1% of' : 'no'} visits ${days}`;
}
/** What the section is, then the denominator of its shares with the window, said once. */
export function suggestionsCaption(list) {
  const v = list.find((s) => s.visits?.total > 0)?.visits;
  if (!v) return SUGGESTIONS_WHY;
  return `${SUGGESTIONS_WHY} Shares are of all ${n(v.total)} visits over the last ${v.window?.days ?? 30} days `
    + `(${v.window?.from} to ${v.window?.to}, ${zoneWords()}).`;
}
/** Each button names the suggestion it is for (its visible word first, WCAG 2.5.3). */
export const showMeFor = (s) => `${SHOW_ME} (what ${ruleSentence(s)} would change)`;
export const applyFor = (s) => `${APPLY} (${ruleSentence(s)})`;
export const dismissFor = (s) => `${DISMISS} (${ruleSentence(s)})`;
/** While a dismissal is held (Undo may still take it back): nothing is promised yet. */
export const DISMISSED = 'Dismissed.';
/** Once the server has it. */
export const dismissedLine = (s) => `We won’t suggest “${ruleSentence(s)}” again.`;
export function dismissFailure(res) {
  if (res?.status === 403) return NO_RIGHT_TO_APPLY;
  if (!res || res.status === 0) return "We couldn't reach the server, so we may suggest it again.";
  return "That didn't save, so we may suggest it again.";
}

// The sidebar badge's words live in pageTypesBadge.js, so the sidebar does not load this file.
export { badgeLabel } from './pageTypesBadge';
