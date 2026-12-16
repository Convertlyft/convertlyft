/**
 * SWAPS — WHO a swap is for, decided with no DOM and no request.
 * `docs/DESIGN.md` §10c, Phase 8c.
 *
 * A swap is three things and nothing else:
 *
 *     where  an element on a page          `on` + `el`
 *     what   the replacement               `do`
 *     who    the selector                  `who`
 *
 * and `who` is either a RULE ("everyone arriving from Instagram") or, later, a
 * SPLIT ("50% at random, and measure it"). §10c.1: they are the same machine
 * with a different selector, so the shape below already names the kind and the
 * split half adds a branch rather than a second engine. Only `rule` exists
 * today, and `who.kind !== 'rule'` is skipped with a reason rather than
 * guessed at.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS RUNS IN THE BOOT ARTIFACT AND NOT IN THE TAG
 * ---------------------------------------------------------------------------
 * `/tracker.js` (boot.ts) is what the page loads; `/tracker-main.js` arrives
 * ASYNC, which is long after first paint. A swap applied from the main tag is
 * a swap the visitor watched happen. So the engine lives in boot, and the plan
 * arrives BAKED INTO THE FILE — the serve route already templates the
 * workspace's `tracker_config` into this artifact's `__CVL_CONFIG__` sentinel
 * (CVL-357), so a swap costs ZERO extra requests. That is the whole moat in
 * §10c.2: the tag that measures is the tag that swaps, and it already knows
 * who this is.
 *
 * ---------------------------------------------------------------------------
 * ANTI-FLICKER: WE HIDE THE ELEMENT, NEVER THE PAGE
 * ---------------------------------------------------------------------------
 * §10c.3.1 is explicit and it is the reason this category has a bad name:
 * hiding `body` while a server decides who you are wrecks LCP for everybody,
 * including the people who were never going to be swapped. Here:
 *
 *  1. The decision is made FIRST, from `location`, `document.referrer`,
 *     `navigator` and local storage. No request. Microseconds.
 *  2. Only the selectors of swaps that ACTUALLY MATCHED are hidden, with
 *     `visibility: hidden` — which reserves layout, so nothing reflows.
 *     A visitor no swap applies to has nothing hidden and pays nothing.
 *  3. `dom-mutator` (MIT) applies the change. Its global MutationObserver
 *     catches elements that have not been parsed yet, and observer callbacks
 *     are microtasks — they run before the frame is painted.
 *  4. The hide is lifted the moment every matched selector has been found,
 *     and unconditionally at `REVEAL_DEADLINE_MS` whatever happens. A swap we
 *     could not apply must never leave a hole in somebody's page.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT WILL NOT DO
 * ---------------------------------------------------------------------------
 * There is no fetch in this file, no `<script>` is ever written into the page,
 * and nothing here sends anything — the SEND path is untouched by construction
 * because this artifact has no sender in it. A rule that cannot be answered
 * from the client is not a rule this engine accepts, and the builder refuses
 * to author one (§10c.3.1: "anything needing a server call is not eligible for
 * a pre-paint swap and must say so").
 *
 * The engine NEVER FAILS SILENTLY. `window.__cvlSwaps` always reports what was
 * applied, what was skipped and why, and what was never found on the page;
 * `?cvl_swaps=debug` prints the same thing to the console.
 *
 * THE OFF SWITCH IS THE VISITOR'S TOO. `?cvl_swaps=off` turns every swap off
 * for that load, and it persists in local storage so an owner can browse their
 * [removed when published: a note that named a real site or a private business detail]
 * one in the Swaps room, which stops the plan being baked at all.
 */

import { AD_CLICK_ID_KEYS, classifyChannel, utmFrom } from './channel';

// ---------------------------------------------------------------------------
// The plan, as it is baked into tracker_config.swaps
// ---------------------------------------------------------------------------

/** Which pages a swap is allowed on. */
export type PageMatch =
  | { readonly kind: 'any' }
  | { readonly kind: 'exact'; readonly value: string }
  | { readonly kind: 'prefix'; readonly value: string };

/**
 * What is put there. Deliberately five kinds and no sixth.
 *
 * `html` exists because a headline is often wrapped in a `<span>`; it is
 * [removed when published: a note that named a real site or a private business detail]
 * refusal list that keeps this from becoming a price editor lives on the
 * SERVER (packages/db/src/swaps.ts) rather than here — a client-side refusal
 * is a suggestion.
 */
export type Change =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'html'; readonly value: string }
  | { readonly kind: 'href'; readonly value: string }
  | { readonly kind: 'image'; readonly value: string }
  | { readonly kind: 'class'; readonly value: string };

/** Everything a rule may read. Every one of these is on the client, now. */
export type TermId =
  | 'channel'
  | 'referrer_domain'
  | 'utm_source'
  | 'utm_medium'
  | 'utm_campaign'
  | 'ad_click'
  | 'seen_before'
  | 'did_event'
  | 'device'
  | 'landing_path';

export type TermOp = 'is' | 'is_not' | 'contains' | 'starts_with';

export interface Term {
  readonly t: TermId;
  readonly op: TermOp;
  readonly v: string;
}

/**
 * WHO. `all` is an AND and there is no OR, on purpose: an owner who needs
 * "Instagram or TikTok" writes two swaps, which is also two rows they can read
 * and switch off separately. A boolean expression tree is a language, and §10c
 * bans building one of those here.
 */
export type Audience = { readonly kind: 'rule'; readonly all: readonly Term[] };

export interface SwapItem {
  readonly id: string;
  /** What the owner called it — carried so the page can say what it did. */
  readonly name?: string;
  readonly on: PageMatch;
  readonly el: string;
  readonly do: Change;
  readonly who: Audience;
  /** The experiment arm this item IS, absent on a plain swap. Compiled by
   *  `packages/db/src/swaps.ts`; `control` means evaluate and change nothing. */
  readonly exp?: { id: string; arm: string; split: number[]; control: boolean };
}

export interface SwapPlan {
  readonly v: 1;
  readonly items: readonly SwapItem[];
  /**
   * Event keys worth remembering that this browser has fired, so a
   * `did_event` rule ("has an account already") can be answered before paint.
   * Compiled from the rules themselves — nothing is remembered that no rule
   * asks about, which is why this list exists rather than a blanket log.
   */
  readonly watch?: readonly string[];
}

// ---------------------------------------------------------------------------
// The context a rule is decided against
// ---------------------------------------------------------------------------

export interface SwapContext {
  readonly path: string;
  readonly channel: string;
  readonly referrerDomain: string;
  readonly utm: Readonly<Record<string, string>>;
  readonly adClick: boolean;
  /** This browser has loaded a page of this site with the tag before. */
  readonly seenBefore: boolean;
  readonly device: 'mobile' | 'tablet' | 'desktop';
  /** Watched event keys this browser has already fired. */
  readonly did: readonly string[];
  /**
   * WHO THIS BROWSER IS, for experiment assignment and nothing else (D5).
   *
   * Already read here — `seenBefore` is literally "is this cookie present" —
   * so exposing it costs no new read and no new storage access. Empty when the
   * visitor has neither the cookie nor the ITP mirror, which is a first-ever
   * pageview: such a visitor is NOT assigned to an arm, because assigning one
   * without an id would give them a different arm on their next page.
   *
   * OPTIONAL, and absent means exactly what empty means — no id, no arm. It is
   * optional so the context can be built without it in a fixture, and because
   * a caller that has never heard of experiments is not wrong.
   */
  readonly visitorId?: string;
}

/** Where the "has this browser fired X" stamps live. */
export const DID_KEY = 'cvl_did';
/** The visitor's own off switch, persisted so it survives the next page. */
export const OFF_KEY = 'cvl_swaps_off';
/** The tag's visitor cookie — its presence is what "been here before" means. */
const VISITOR_COOKIE = 'cvl_visitor';
/** The ITP mirror the tag keeps when the cookie is capped to seven days. */
export const VISITOR_MIRROR = 'cvl_visitor_m';

/**
 * Two breakpoints, and the room says them out loud rather than implying a
 * device we cannot see. This is the VIEWPORT, not a device database: a narrow
 * window on a laptop reads as `mobile`, and that is the honest answer to
 * "what is this person looking at" anyway.
 */
export function deviceOf(width: number): 'mobile' | 'tablet' | 'desktop' {
  if (width < 640) return 'mobile';
  if (width < 1024) return 'tablet';
  return 'desktop';
}

/** Storage that may throw on every accessor — Safari private mode does. */
export interface SwapStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function readStore(store: SwapStore | null, key: string): string | null {
  try {
    return store ? store.getItem(key) : null;
  } catch {
    return null;
  }
}

export function writeStore(store: SwapStore | null, key: string, value: string): void {
  try {
    if (store) store.setItem(key, value);
  } catch {
    /* a browser that refuses storage just forgets */
  }
}

export interface ReadContextInput {
  readonly href: string;
  readonly referrer: string;
  readonly userAgent: string;
  readonly cookie: string;
  readonly width: number;
  readonly storage: SwapStore | null;
}

/** A cookie's value from a whole `document.cookie` string, or ''. */
function cookieValue(all: string, name: string): string {
  const parts = (all || '').split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return '';
}

/**
 * Everything a rule can be decided from, read once, with no request and no
 * measurement. Every field here is available on the FIRST request — that table
 * is §10c.2 and it is the reason this product can do a pre-paint swap when a
 * personalisation vendor cannot.
 *
 * NOTHING that needs a server is here, and that is a design constraint rather
 * than an omission: country is NOT in this list because nothing in this
 * product caches a country on the client, so offering it would be offering a
 * rule that silently never matches.
 */
export function readContext(input: ReadContextInput): SwapContext {
  let path = '/';
  let search = '';
  let hostname = '';
  try {
    const u = new URL(input.href);
    path = u.pathname;
    search = u.search;
    hostname = u.hostname;
  } catch {
    /* an unparseable href leaves the defaults, which match nothing specific */
  }
  const reading = classifyChannel({
    referrer: input.referrer,
    search,
    userAgent: input.userAgent,
    hostname,
  });
  let adClick = false;
  try {
    const params = new URLSearchParams(search);
    adClick = AD_CLICK_ID_KEYS.some((k) => params.has(k));
  } catch {
    /* unparseable */
  }
  const stamped = readStore(input.storage, DID_KEY);
  return {
    path,
    channel: reading.channel_type,
    referrerDomain: reading.referring_domain,
    utm: utmFrom(search),
    adClick,
    seenBefore:
      cookieValue(input.cookie, VISITOR_COOKIE) !== '' ||
      readStore(input.storage, VISITOR_MIRROR) !== null,
    visitorId: cookieValue(input.cookie, VISITOR_COOKIE) || readStore(input.storage, VISITOR_MIRROR) || '',
    device: deviceOf(input.width),
    did: stamped ? stamped.split(',').filter((k) => k !== '') : [],
  };
}

// THE WRITER OF `cvl_did` IS INLINE IN `tracker.ts`'s `send()`, NOT HERE.
// A helper cost 288 bytes gzipped in an artifact with 82 bytes of headroom, so
// the write is five lines at the call site and this file owns only the KEY and
// the READ (`readContext` above). One format, one place that names it.
// ---------------------------------------------------------------------------
// Deciding
// ---------------------------------------------------------------------------

/** What a term reads, as a string. `null` means "we cannot answer that here",
 *  and an unanswerable term never matches — a swap defaults to the original. */
function valueOf(term: Term, ctx: SwapContext): string | null {
  switch (term.t) {
    case 'channel':
      return ctx.channel;
    case 'referrer_domain':
      return ctx.referrerDomain;
    case 'utm_source':
      return ctx.utm.utm_source ?? '';
    case 'utm_medium':
      return ctx.utm.utm_medium ?? '';
    case 'utm_campaign':
      return ctx.utm.utm_campaign ?? '';
    case 'ad_click':
      return ctx.adClick ? 'yes' : 'no';
    case 'seen_before':
      return ctx.seenBefore ? 'yes' : 'no';
    case 'did_event':
      return ctx.did.indexOf(term.v) === -1 ? '' : term.v;
    case 'device':
      return ctx.device;
    case 'landing_path':
      return ctx.path;
    default:
      return null;
  }
}

export function termMatches(term: Term, ctx: SwapContext): boolean {
  const actual = valueOf(term, ctx);
  if (actual === null) return false;
  const wanted = term.v;
  switch (term.op) {
    case 'is':
      return actual === wanted;
    case 'is_not':
      return actual !== wanted;
    case 'contains':
      return wanted !== '' && actual.indexOf(wanted) !== -1;
    case 'starts_with':
      return wanted !== '' && actual.slice(0, wanted.length) === wanted;
    default:
      return false;
  }
}

export function pageMatches(on: PageMatch, path: string): boolean {
  if (on.kind === 'any') return true;
  if (on.kind === 'exact') return path === on.value;
  if (on.kind === 'prefix') return path.slice(0, on.value.length) === on.value;
  return false;
}

/** Why a swap did not apply, in words a person can act on. */
export type SkipReason = string;

export interface Decision {
  readonly item: SwapItem;
  readonly apply: boolean;
  readonly why: SkipReason | null;
}

/**
 * Decide every swap in the plan. Pure: no DOM, no storage, no clock.
 *
 * An EMPTY rule (`all: []`) applies to everybody, which is the honest reading
 * of "no conditions" and is how a plain personalisation swap is written.
 */
export function decide(plan: SwapPlan, ctx: SwapContext): readonly Decision[] {
  const out: Decision[] = [];
  for (const item of plan.items || []) {
    if (!item || typeof item.el !== 'string' || item.el === '') {
      continue;
    }
    if (!pageMatches(item.on, ctx.path)) {
      out.push({ item, apply: false, why: 'this page is not one this swap is for' });
      continue;
    }
    if (!item.who || item.who.kind !== 'rule') {
      // The split half is not built. A plan that names one is skipped rather
      // than treated as "everybody", which would run an untested test.
      out.push({ item, apply: false, why: 'this swap is a split test, and split tests are not running yet' });
      continue;
    }
    const failing = (item.who.all || []).find((term) => !termMatches(term, ctx));
    if (failing) {
      out.push({ item, apply: false, why: 'this visit is not ' + describeTerm(failing) });
      continue;
    }
    out.push({ item, apply: true, why: null });
  }
  return out;
}

/** A term in the owner's words, for the skip line and the debug print. */
export function describeTerm(term: Term): string {
  const not = term.op === 'is_not' ? 'not ' : '';
  switch (term.t) {
    case 'channel':
      return not + 'from ' + term.v;
    case 'referrer_domain':
      return not + 'referred by ' + term.v;
    case 'ad_click':
      return term.v === 'yes' ? 'from an ad click' : 'without an ad click';
    case 'seen_before':
      return term.v === 'yes' ? 'a browser that has been here before' : 'a first visit';
    case 'did_event':
      return not + 'a browser that has done ' + term.v;
    case 'device':
      return not + 'on ' + term.v;
    case 'landing_path':
      return not + 'on ' + term.v;
    default:
      return not + term.t.replace(/_/g, ' ') + ' ' + term.v;
  }
}

// ---------------------------------------------------------------------------
// The off switch, and the plan as it arrives
// ---------------------------------------------------------------------------

export type OffState = 'on' | 'off';

/**
 * Is the visitor's own switch off?
 *
 * `?cvl_swaps=off` turns it off and REMEMBERS, so an owner can put `?cvl_swaps=off`
 * on one link and then browse their whole site unswapped. `?cvl_swaps=on`
 * clears it. Anything else reads what was remembered.
 */
export function offSwitch(search: string, store: SwapStore | null): OffState {
  let asked: string | null = null;
  try {
    asked = new URLSearchParams(search).get('cvl_swaps');
  } catch {
    asked = null;
  }
  if (asked === 'off') {
    writeStore(store, OFF_KEY, '1');
    return 'off';
  }
  if (asked === 'on') {
    try {
      if (store) store.removeItem(OFF_KEY);
    } catch {
      /* nothing to clear */
    }
    return 'on';
  }
  return readStore(store, OFF_KEY) === '1' ? 'off' : 'on';
}

/**
 * The plan out of the baked config, or null.
 *
 * STRICT, and fail-safe in one direction only: anything that is not a v1 plan
 * with an array of items is no plan at all, and no plan means the page is left
 * exactly as its author wrote it. A malformed bake can never swap something.
 */
/**
 * Just the watch list, for the MAIN tag.
 *
 * The main tag does not decide swaps and must not carry the code that does —
 * it only needs to know which event keys to stamp locally when they fire. This
 * is that one question, answered without dragging `readPlan` and its item
 * validation into an artifact with a 17 KB gzipped ceiling. Measured: importing
 * `readPlan` instead cost 351 bytes gzipped and put the tag 47 bytes over.
 */
export function watchList(baked: unknown): readonly string[] {
  const swaps = baked && typeof baked === 'object' ? (baked as { swaps?: unknown }).swaps : null;
  const watch = swaps && typeof swaps === 'object' ? (swaps as { watch?: unknown }).watch : null;
  return Array.isArray(watch) ? watch.filter((k): k is string => typeof k === 'string') : [];
}
export function readPlan(baked: unknown): SwapPlan | null {
  if (!baked || typeof baked !== 'object') return null;
  const raw = (baked as { swaps?: unknown }).swaps;
  if (!raw || typeof raw !== 'object') return null;
  const plan = raw as { v?: unknown; items?: unknown; watch?: unknown };
  if (plan.v !== 1 || !Array.isArray(plan.items)) return null;
  const watch = Array.isArray(plan.watch)
    ? plan.watch.filter((k): k is string => typeof k === 'string')
    : [];
  return { v: 1, items: plan.items as readonly SwapItem[], watch };
}

