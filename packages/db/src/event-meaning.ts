import { createHash } from 'node:crypto';
import { MEANINGS, RESULTS, countsAs } from './owner-words';
import type { VendorCallFacts } from './vendor-calls';

/**
 * WHAT EACH OF THE SITE'S OWN EVENTS MEANS (Page types epic PT26, "Added 2026-10-15"; owner ruling E2).
 *
 * A CUSTOM EVENT is any event key the site sends that our tag does not send by itself (TRACKER_EVENT_KEYS):
 * convertlyft.example's scan_requested, a store's wishlist_added. Each gets a meaning from a closed set —
 * conversion, intent step, engagement, noise — with a status in the owner's four words.
 *
 * THE QUESTION IS SHOWN THE KEY NAME AND PROPERTY NAMES ONLY (eventState): the key as recorded (cut at
 * MAX_KEY_SENT characters, since a key can embed data), and the names of the properties it carries — our
 * tag's own envelope left out, a name that does not look like a name left out, at most MAX_PROPS_SENT.
 * NEVER A VALUE: no property value, no page address, no count. The tests read the exact payload.
 *
 * THE WHY LINE IS MEASURED FACTS ONLY (meaningFacts): the words in its name, what usually comes before
 * it in a visit (a form sent, another of the site's events, with the visits counted), how many pages it
 * fires on, how often it fires in one visit. A reading the facts support is Estimated; one no fact
 * supports goes to Needs you, beside the meaning the facts point at. No answer: the facts alone, when
 * they point one way; else Not sorted yet.
 *
 * INCREMENTAL: a key is asked once per name + property-name set (propsSig). An unchanged key is never
 * asked again; a key whose property names change is.
 */

export const EVENT_MEANINGS = ['conversion', 'intent_step', 'engagement', 'noise'] as const;
export type EventMeaning = (typeof EVENT_MEANINGS)[number];
export type MeaningStatus = 'confirmed' | 'estimated' | 'needs_you' | 'not_sorted';

/**
 * The owner's names (GLOSSARY.md D19): the conversion meaning in the site type's word ("Counts as a sale",
 * "Counts as an enquiry"), keyed by the stored site_types value with unknown as the fallback. The
 * Analytics card's copy (eventMeaningCopy.js meaningNames) is held equal to these by its test.
 */
export function eventMeaningLabels(siteType?: string | null): Readonly<Record<EventMeaning, string>> {
  const r = (siteType && (RESULTS as Record<string, { one: string }>)[siteType]) || RESULTS.unknown;
  return Object.freeze({
    conversion: countsAs(r.one),
    intent_step: MEANINGS.intent_step,
    engagement: MEANINGS.engagement,
    noise: MEANINGS.noise,
  });
}

/** The names when the site type is not known (the MCP tools and any reader without it). */
export const EVENT_MEANING_LABELS: Readonly<Record<EventMeaning, string>> = eventMeaningLabels(null);

/** Meanings that move a visitor towards the outcome: the funnel suggester chains these. */
export const FUNNEL_MEANINGS: ReadonlySet<EventMeaning> = new Set<EventMeaning>(['conversion', 'intent_step']);
/** Meanings Insights never warns about. */
export const QUIET_MEANINGS: ReadonlySet<EventMeaning> = new Set<EventMeaning>(['engagement', 'noise']);

/**
 * The keys our own tag (packages/tracker) and the product send. Their meaning is ours, not asked. Held
 * to cover apps/web's EVENT_NAMES, HIDDEN_EVENT_KEYS, EVENT_GROUPS and LEFT_OUT by the tests.
 */
export const TRACKER_EVENT_KEYS: readonly string[] = Object.freeze([
  'pageview', 'pageleave', 'scroll', 'autocapture', 'outbound_click', 'site_search', 'video_play', 'video_pause',
  'form_start', 'form_submit', 'form_abandon', 'dead_click', 'dead_swipe', 'rageclick',
  'add_to_cart', 'checkout_start', 'checkout', 'payment_info', 'purchase', 'contact_click',
  'bot_filtered', 'web_vitals', 'resource_error', 'exception',
  // A search box or Add to cart button sent as a form event, stored under its own key (form-kind.ts).
  'search_box', 'cart_button',
  // An email sign-up box is not a form (D22): seen / closed / joined.
  'signup_seen', 'signup_closed', 'signup_joined',
  // Backfill only: an old "left unsent" on a sign-up box — it cannot say whether Subscribe was tapped, so it is never shown.
  'signup_left',
]);
const TRACKER = new Set(TRACKER_EVENT_KEYS);
export const isCustomEvent = (key: string): boolean => !TRACKER.has(key);

/** Property names our tag adds to every event: they say nothing about what the event means. */
export const ENVELOPE_PROPERTIES: readonly string[] = Object.freeze([
  'channel_type', 'city', 'consent', 'country', 'device_type', 'producer', 'region', 'session_id',
]);
const ENVELOPE = new Set(ENVELOPE_PROPERTIES);

/** A key longer than this is cut in the question (it can embed data). */
export const MAX_KEY_SENT = 64;
/** A key longer than this is not stored at all. */
export const MAX_KEY_STORED = 200;
/** Property names in one question. */
export const MAX_PROPS_SENT = 20;
const PROP_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,39}$/;
/** Four digits in a row: an id, a date, a phone number or an amount embedded in a name. Never sent. */
const DATA_DIGITS = /\d{4,}/;

/** Whether a key may be asked about at all: a key with 4+ digits in a row is not (it can embed data); it stands on its facts. */
export const keyMayBeSent = (key: string): boolean => !DATA_DIGITS.test(key);

/** The key as the question shows it: as recorded, cut at MAX_KEY_SENT with an ellipsis. */
export const keySent = (key: string): string => (key.length > MAX_KEY_SENT ? `${key.slice(0, MAX_KEY_SENT)}…` : key);

/** The property names the question shows: not the envelope, name-shaped only, sorted, at most 20. */
export function propsSent(names: readonly unknown[]): string[] {
  const keep = new Set<string>();
  for (const n of names) if (typeof n === 'string' && !ENVELOPE.has(n) && PROP_NAME.test(n) && !DATA_DIGITS.test(n)) keep.add(n);
  return [...keep].sort().slice(0, MAX_PROPS_SENT);
}

/**
 * The question's wording version. 2 (PT26 fix): noise no longer reads "a message the system sends itself",
 * which fit every event a site's own code sends. It is part of the signature, so a row asked under the old
 * wording is asked once more under the new one, and an unchanged row never again.
 */
export const EVENT_MEANING_QUESTION_VERSION = 2;

/** What a question was asked about: unchanged signature, no new question. */
export const propsSig = (key: string, names: readonly unknown[]): string =>
  createHash('sha256').update(JSON.stringify([EVENT_MEANING_QUESTION_VERSION, keySent(key), propsSent(names)])).digest('hex');

export const EVENT_MEANING_QUESTION =
  'What does this event, sent by a website, mean for the business? Pick the one meaning that fits, judged only '
  + 'by the event name and the names of the properties it carries.';

export const EVENT_MEANING_CRITERIA: Readonly<Record<EventMeaning, string>> = Object.freeze({
  conversion: 'The outcome the site exists for: a purchase, a sign-up, a lead, a booking, a request the business follows up.',
  intent_step: 'A step a visitor takes on the way to that outcome: started, requested, added, chose, reached a result.',
  engagement: 'A visitor looking or interacting without moving towards an outcome: viewed, opened, played, scrolled, clicked around.',
  noise: 'Not something a visitor did or saw: a timing, an error, a test, a heartbeat, a health check.',
});

/** The question's state: the key name and property names. Nothing else, ever. */
export function eventState(key: string, names: readonly unknown[]): string {
  const props = propsSent(names);
  return [`Event name: ${keySent(key)}`, `Property names: ${props.length ? props.join(', ') : 'none besides the standard ones'}`].join('\n');
}

// ── the measured facts ─────────────────────────────────────────────────────

/** One key as the scan measured it over its window. */
export interface ScannedKey {
  eventKey: string;
  /** Distinct visits with it. A server-sent event has none. */
  sessions: number;
  events: number;
  /** Distinct page paths it fired on. */
  paths: number;
  /** The site's own denominator over the same window and population: distinct pages its events touched (null: not read). */
  sitePages?: number | null;
  /** The window the counts cover, in days (the why line says it). */
  windowDays?: number;
  /** Property names seen on it (names only). */
  propNames: string[];
  /** For each key that came first in a visit: in how many of this key's visits. form_submit included. */
  before: Array<{ eventKey: string; sessions: number }>;
  /** For each of the site's own keys that came LATER in a visit: in how many of this key's visits. */
  next?: Array<{ eventKey: string; sessions: number }>;
  /** In how many of its visits ANY other of the site's own keys (or a form sent) came before or after it. */
  nearVisits?: number;
}

const WORDS: Readonly<Record<EventMeaning, readonly string[]>> = {
  conversion: ['purchase', 'purchased', 'paid', 'payment', 'order', 'ordered', 'signup', 'signed', 'register', 'registered',
    'subscribe', 'subscribed', 'booked', 'lead', 'converted', 'conversion', 'claimed', 'completed', 'confirmed', 'sold',
    // A request the business follows up is a lead (the conversion criteria say so) and a step: both lists.
    'request', 'requested', 'quote', 'enquiry', 'inquiry'],
  intent_step: ['start', 'started', 'begin', 'began', 'request', 'requested', 'add', 'added', 'initiated', 'submit', 'submitted',
    'apply', 'applied', 'quote', 'enquiry', 'inquiry', 'select', 'selected', 'chose', 'chosen', 'step'],
  engagement: ['view', 'viewed', 'shown', 'show', 'open', 'opened', 'play', 'played', 'click', 'clicked', 'scroll', 'scrolled',
    'hover', 'expand', 'expanded', 'toggle', 'toggled', 'impression', 'seen', 'share', 'shared', 'copy', 'copied'],
  noise: ['test', 'debug', 'heartbeat', 'ping', 'error', 'errors', 'timing', 'perf', 'latency', 'ready', 'loaded', 'init', 'health', 'internal'],
};

/** The words of a key: split on anything not a letter or digit, and at a lower-to-upper case change. */
export function nameWords(key: string): string[] {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** It came after the same key in this many of its visits, or more: never fewer than 2. */
const AFTER_MIN = 2;
/** Fires on this many pages or more: a site-wide widget, engagement. */
export const MANY_PAGES = 5;
/** This many events per visit or more: something that repeats, not a step. */
export const MANY_PER_VISIT = 5;

const halfOf = (k: ScannedKey) => (n: number) => k.sessions > 0 && n >= AFTER_MIN && n * 2 >= k.sessions;
const busiest = (xs: Array<{ eventKey: string; sessions: number }>) =>
  [...xs].sort((a, b) => b.sessions - a.sessions || (a.eventKey < b.eventKey ? -1 : 1))[0];

/** What came before it in at least half its visits (2 or more): a form sent, and the busiest of the site's own keys. */
function afterFacts(k: ScannedKey): string[] {
  const half = halfOf(k);
  const out: string[] = [];
  const form = k.before.find((b) => b.eventKey === 'form_submit');
  if (form && half(form.sessions)) out.push(`after_form:${form.sessions}/${k.sessions}`);
  const other = busiest(k.before.filter((b) => b.eventKey !== 'form_submit' && b.eventKey !== k.eventKey && isCustomEvent(b.eventKey) && half(b.sessions)));
  if (other) out.push(`after:${other.eventKey}:${other.sessions}/${k.sessions}`);
  return out;
}

/** What came after it in at least half its visits (2 or more): the busiest of the site's own keys. */
function thenFact(k: ScannedKey): string | null {
  const half = halfOf(k);
  const next = busiest((k.next ?? []).filter((n) => n.eventKey !== k.eventKey && isCustomEvent(n.eventKey) && half(n.sessions)));
  return next ? `then:${next.eventKey}:${next.sessions}/${k.sessions}` : null;
}

/**
 * SETTLED BY MEASURED ORDER: in most of its visits it comes after a step (a form sent, or another of the
 * site's own events) AND is followed by a further one of the site's own events. That is a step on the way —
 * an intent step — whatever its name says, and it is not asked. A key that fires many times in one visit
 * (a popup, a timer) is never settled this way: repeating says it is not a step.
 */
export function meaningSettled(k: ScannedKey): boolean {
  if (k.sessions > 0 && k.events >= MANY_PER_VISIT * k.sessions) return false;
  return afterFacts(k).length > 0 && thenFact(k) !== null;
}

/**
 * The facts that support a meaning: its why line, as codes. Fixed order: name, order in a visit, pages,
 * repeats. Each fact carries what was measured (`after:<key>:<n>/<visits>`), never an inference.
 */
export function meaningFacts(meaning: EventMeaning, k: ScannedKey): string[] {
  const out: string[] = [];
  const words = new Set(nameWords(k.eventKey));
  const word = WORDS[meaning].find((w) => words.has(w));
  if (word) out.push(`word:${word}`);
  if (FUNNEL_MEANINGS.has(meaning)) out.push(...afterFacts(k));
  // Followed by a further step of the site's own in most of its visits: a step on the way, not the end.
  if (meaning === 'intent_step') {
    const then = thenFact(k);
    if (then) out.push(then);
  }
  if (meaning === 'engagement' && k.paths >= MANY_PAGES) out.push(`pages:${k.paths}${k.sitePages ? `/${k.sitePages}` : ''}`);
  if ((meaning === 'engagement' || meaning === 'noise') && k.sessions > 0 && k.events >= MANY_PER_VISIT * k.sessions) {
    out.push(`repeats:${k.events}/${k.sessions}/${k.windowDays ?? 30}`);
  }
  return out;
}

export interface MeaningReading {
  status: Exclude<MeaningStatus, 'confirmed'>;
  meaning: EventMeaning | null;
  /** Needs you: the meanings that fit (one or two), in the fixed order. */
  candidates: EventMeaning[] | null;
  facts: Partial<Record<EventMeaning, string[]>>;
  notSortedReason: 'not_read_yet' | null;
  /** INTERNAL: what the facts alone say (one meaning, or null when they point nowhere or several ways). */
  factsMeaning: EventMeaning | null;
  /** INTERNAL: the answer to the question; null = not asked or no answer. */
  askedMeaning: EventMeaning | null;
}

const ORDER = new Map<string, number>(EVENT_MEANINGS.map((m, i) => [m, i]));
const byOrder = (a: EventMeaning, b: EventMeaning) => ORDER.get(a)! - ORDER.get(b)!;

/** The meaning the facts alone point at: the one with the most facts, when it is the only one. */
function factsLead(all: Record<EventMeaning, string[]>): EventMeaning | null {
  const ranked = EVENT_MEANINGS.filter((m) => all[m].length > 0).sort((a, b) => all[b].length - all[a].length || byOrder(a, b));
  if (ranked.length === 0) return null;
  if (ranked.length > 1 && all[ranked[0]!].length === all[ranked[1]!].length) return null;
  return ranked[0]!;
}

/**
 * The reading the store holds, given the answer (`undefined` or null: none).
 *
 *   settled by measured order (meaningSettled) → Estimated intent step, whatever the answer;
 *   an answer a measured fact supports         → Estimated, that answer;
 *   an answer NO fact supports, while facts point elsewhere → the answer is dropped (never a candidate) and
 *                                                the facts decide, as with no answer;
 *   an answer, and no fact for any meaning     → Estimated, that answer (a lone reading, PT-Q5); its why is
 *                                                what WAS measured (lonelyFact): never during a visit, or how
 *                                                rarely another of the site's events comes before or after it;
 *   no answer → the meaning the facts point at; facts that tie → Needs you between the tied two (each with
 *               its facts); a key never in a visit → Noise, on that fact; otherwise → Not sorted yet.
 *
 * Every candidate carries at least one measured fact, and every Estimated reading at least one why fact.
 */
export function meaningReading(k: ScannedKey, answer: EventMeaning | null | undefined): MeaningReading {
  const all = Object.fromEntries(EVENT_MEANINGS.map((m) => [m, meaningFacts(m, k)])) as Record<EventMeaning, string[]>;
  const lead = factsLead(all);
  const asked = answer ?? null;
  const base = { factsMeaning: lead, askedMeaning: asked, notSortedReason: null };
  const estimated = (m: EventMeaning, facts: Partial<Record<EventMeaning, string[]>>): MeaningReading =>
    ({ ...base, status: 'estimated', meaning: m, candidates: null, facts });
  if (meaningSettled(k)) return estimated('intent_step', { intent_step: all.intent_step });
  if (asked !== null && all[asked].length > 0) return estimated(asked, { [asked]: all[asked] });
  const founded = EVENT_MEANINGS.filter((m) => all[m].length > 0).sort((a, b) => all[b].length - all[a].length || byOrder(a, b));
  // A lone answer (PT-Q5): no fact supports any meaning. Its why says what WAS measured, never nothing.
  if (asked !== null && founded.length === 0) return estimated(asked, { [asked]: [lonelyFact(k)] });
  if (lead) return estimated(lead, { [lead]: all[lead] });
  if (founded.length > 0) {
    // The facts tie between two or more meanings: the owner picks between the two with the most.
    const candidates = founded.slice(0, 2).sort(byOrder);
    return { ...base, status: 'needs_you', meaning: null, candidates, facts: Object.fromEntries(candidates.map((m) => [m, all[m]])) };
  }
  // No answer and no fact: a key never sent during a visit reads as noise on that measured fact alone.
  if (k.sessions === 0 && k.events > 0) return estimated('noise', { noise: [lonelyFact(k)] });
  return { ...base, status: 'not_sorted', meaning: null, candidates: null, facts: {}, notSortedReason: 'not_read_yet' };
}

/**
 * What was measured about a key no fact speaks for, as one code: `server_only:<sends>` when it never came in
 * a visit (no visit id on any send — said as "never during a visit", never "from your server", which would be
 * an inference), else `alone:<n>/<visits>`: n is the number of its visits in which ANY other of the site's
 * events (or a form sent) came before or after it (the scan's nearVisits). Without that count (an older scan),
 * the sum over its neighbours, capped at its visits: an upper bound, so "in more than n" stays true.
 */
function lonelyFact(k: ScannedKey): string {
  if (k.sessions === 0) return `server_only:${k.events}`;
  const near = [...k.before, ...(k.next ?? [])].filter((x) => x.eventKey !== k.eventKey);
  const n = k.nearVisits ?? Math.min(k.sessions, near.reduce((a, x) => a + x.sessions, 0));
  return `alone:${n}/${k.sessions}`;
}

const num = (x: unknown) => new Intl.NumberFormat('en-US').format(Number(x) || 0);
const joined = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** The why line in the owner's words, from measured facts only. */
export function meaningWhy(codes: readonly string[]): string {
  const words: string[] = [];
  const rest: string[] = [];
  for (const c of codes) {
    if (c.startsWith('word:')) words.push(`“${c.slice(5)}”`);
    else if (c.startsWith('after_form:')) {
      const [n, d] = c.slice(11).split('/');
      rest.push(`comes after a form is sent in ${num(n)} of its ${num(d)} visits`);
    } else if (c.startsWith('after:')) {
      const m = /^after:(.+):(\d+)\/(\d+)$/.exec(c);
      if (m) rest.push(`comes after ${m[1]} in ${num(m[2])} of its ${num(m[3])} visits`);
    } else if (c.startsWith('server_only:')) {
      const ev = Number(c.slice(12));
      rest.push(`sent ${num(ev)} ${ev === 1 ? 'time' : 'times'}, never during a visit`);
    } else if (c.startsWith('alone:')) {
      const [n, v] = c.slice(6).split('/').map(Number);
      rest.push(n ? `no other event of yours comes before or after it in more than ${num(n)} of its ${num(v)} visits`
        : 'no other event of yours comes before or after it in any of its visits');
    } else if (c.startsWith('then:')) {
      const m = /^then:(.+):(\d+)\/(\d+)$/.exec(c);
      if (m) rest.push(`is followed by ${m[1]} in ${num(m[2])} of its ${num(m[3])} visits`);
    } else if (c.startsWith('pages:')) {
      const [n, d] = c.slice(6).split('/');
      rest.push(d ? `fires on ${num(n)} of ${num(d)} pages` : `fires on ${num(n)} pages`);
    } else if (c.startsWith('repeats:')) {
      const [ev, v, days] = c.slice(8).split('/').map(Number);
      const per = Math.round((ev! / v!) * 10) / 10;
      rest.push(`fires ${per} times per visit (${num(ev)} sends in ${num(v)} ${v === 1 ? 'visit' : 'visits'}, last ${days} days)`);
    }
  }
  const line = [...new Set([words.length ? `its name has ${joined(words)}` : '', ...rest])].filter(Boolean).join('; ');
  return line ? line[0]!.toUpperCase() + line.slice(1) : '';
}

// ── the question ───────────────────────────────────────────────────────────

/** The question asked of one key (jev.ts boundAskClosed). Null is every failure and every answer outside the 4. */
export type AskEventMeaning = (
  question: string,
  state: string,
  answers: readonly EventMeaning[],
  criteria: Readonly<Record<EventMeaning, string>>,
  onCall: (facts: VendorCallFacts) => void,
) => Promise<string | null>;

const MEANING_SET = new Set<string>(EVENT_MEANINGS);

export async function askEventMeaning(ask: AskEventMeaning, k: Pick<ScannedKey, 'eventKey' | 'propNames'>, onCall: (c: VendorCallFacts) => void): Promise<EventMeaning | null> {
  const answer = await ask(EVENT_MEANING_QUESTION, eventState(k.eventKey, k.propNames), EVENT_MEANINGS, EVENT_MEANING_CRITERIA, onCall);
  return typeof answer === 'string' && MEANING_SET.has(answer) ? (answer as EventMeaning) : null;
}

// ── the funnel suggester's chain ───────────────────────────────────────────

/** A funnel step's event key (packages/db/src/funnels.ts EVENT_KEY_RE): a longer or odd key is never chained. */
export const CHAINABLE_KEY = /^[A-Za-z0-9_]{1,40}$/;

export interface ChainInputKey {
  eventKey: string;
  meaning: EventMeaning;
  /** Distinct visits with it in the suggester's window. Measured. */
  sessions: number;
  events: number;
}

/** In how many visits `before` came first and `after` later, over the suggester's window. */
export interface ChainOrder {
  before: string;
  after: string;
  sessions: number;
}

/** One visit's times (ms) for one key, over the suggester's window: what sequentialCounts walks. */
export interface ChainVisit {
  session: string;
  key: string;
  times: number[];
}

/**
 * A FUNNEL'S COUNTS: for each step, the visits that did every step before it, in order, and then this one
 * AFTER the step before (the earliest time after it). A step can never count more than the one before it.
 */
export function sequentialCounts(steps: readonly string[], visits: readonly ChainVisit[]): number[] {
  const bySession = new Map<string, Map<string, number[]>>();
  for (const x of visits) {
    let m = bySession.get(x.session);
    if (!m) bySession.set(x.session, (m = new Map()));
    m.set(x.key, [...(m.get(x.key) ?? []), ...x.times].sort((a, b) => a - b));
  }
  const counts = steps.map(() => 0);
  for (const m of bySession.values()) {
    let at = -Infinity;
    for (let i = 0; i < steps.length; i += 1) {
      const t = (m.get(steps[i]!) ?? []).find((x) => x > at);
      if (t === undefined) break;
      counts[i] = counts[i]! + 1;
      at = t;
    }
  }
  return counts;
}

/** funnel-suggest.ts's EventChain, marked as built from the site's own events. */
export interface MeaningChain {
  steps: Array<{ eventKey: string; sessions: number; mapped: boolean }>;
  passedOver: Array<{ eventKey: string; sessions: number; events: number }>;
  fromMeanings: true;
}

/**
 * EVERY VISIT → THE SITE'S OWN STEPS, IN THE ORDER VISITORS TAKE THEM: the keys that read as an intent
 * step or a conversion, ordered by what the window measured (a key goes after another when it came after
 * it in more visits than before it), intent steps before conversions where nothing was measured. A key in
 * NO visit (sent only from a server) is never a step: a funnel counts visits. Each step's count is the
 * visits that took the steps before it and then this one (sequentialCounts), so no step exceeds the one
 * before. Like PT15's ladders: each step in at least `minSessions` visits, the chain stops at the first
 * step below that, a key recorded in too few visits on its own is named as passed over, and a chain needs
 * two steps. Null when there is no such chain.
 */
export function meaningChain(
  keys: readonly ChainInputKey[],
  order: readonly ChainOrder[],
  minSessions: number,
  visits: readonly ChainVisit[],
): MeaningChain | null {
  const fired = keys.filter((k) => k.events > 0 && k.sessions > 0 && CHAINABLE_KEY.test(k.eventKey) && FUNNEL_MEANINGS.has(k.meaning));
  const n = new Map(order.map((o) => [`${o.before}\u0000${o.after}`, o.sessions]));
  const first = (a: string, b: string) => (n.get(`${a}\u0000${b}`) ?? 0) - (n.get(`${b}\u0000${a}`) ?? 0);
  const ahead = new Map(fired.map((k) => [k.eventKey, fired.filter((o) => o !== k && first(o.eventKey, k.eventKey) > 0).length]));
  const sorted = [...fired].sort((a, b) =>
    ahead.get(a.eventKey)! - ahead.get(b.eventKey)!
    || (a.meaning === b.meaning ? 0 : a.meaning === 'intent_step' ? -1 : 1)
    || b.sessions - a.sessions
    || (a.eventKey < b.eventKey ? -1 : a.eventKey > b.eventKey ? 1 : 0));
  const seq = sequentialCounts(sorted.map((k) => k.eventKey), visits);
  const thin = seq.findIndex((n) => n < minSessions);
  const run = thin < 0 ? sorted : sorted.slice(0, thin);
  if (run.length < 2) return null;
  return {
    // `mapped` is the stage map's word (PT15); these steps are on the chain for their meaning, not a mapping.
    steps: run.map((k, i) => ({ eventKey: k.eventKey, sessions: seq[i]!, mapped: false })),
    passedOver: (thin < 0 ? [] : sorted.slice(thin)).filter((k) => k.sessions < minSessions)
      .map((k) => ({ eventKey: k.eventKey, sessions: k.sessions, events: k.events })),
    fromMeanings: true,
  };
}
