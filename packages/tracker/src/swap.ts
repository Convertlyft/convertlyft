/**
 * SWAPS — applying one to a real page, and reverting it.
 *
 * THE SPLIT IN THIS DIRECTORY IS A SIZE DECISION AND A CORRECTNESS ONE.
 * `swap-plan.ts` is pure — types, the context read, the rule evaluation, the
 * off switch — and the MAIN tag imports that half alone so it can stamp a
 * `did_event` without carrying a DOM mutation library it never calls.
 * `dom-mutator` connects a global MutationObserver at import time, so it is a
 * side effect no bundler may drop: importing it from tracker.ts cost the main
 * artifact 1.6 KB gzipped for nothing. This file is the only one that has it,
 * and only the boot artifact imports this file.
 *
 * ANTI-FLICKER: WE HIDE THE ELEMENT, NEVER THE PAGE.
 * §10c.3.1 is explicit, and it is the reason this category has a bad name:
 * hiding `body` while a server decides who you are wrecks LCP for everybody,
 * including the people who were never going to be swapped. Here:
 *
 *  1. The decision is made FIRST, from location, referrer, navigator and
 *     local storage. No request. Microseconds.
 *  2. Only the selectors of swaps that ACTUALLY MATCHED are hidden, with
 *     `visibility: hidden` — which reserves layout, so nothing reflows. A
 *     visitor no swap applies to has nothing hidden and pays nothing.
 *  3. `dom-mutator` (MIT) applies the change. Its global MutationObserver
 *     catches elements that have not been parsed yet, and observer callbacks
 *     are microtasks — they run before the frame is painted.
 *  4. The hide is lifted the moment every matched selector has something
 *     behind it, and unconditionally at REVEAL_DEADLINE_MS whatever happened.
 *     A swap we could not apply must never leave a hole in somebody's page.
 *
 * THE TAG HAS TO BE IN <head> AND NOT DEFERRED for step 2 to beat the paint.
 * A deferred script runs after the document is parsed, by which time the
 * original headline has usually already been on screen. That is a fact about
 * browsers rather than about this code, so the Swaps room says it out loud and
 * hands the owner the un-deferred line.
 *
 * The engine NEVER FAILS SILENTLY. `window.__cvlSwaps` always reports what was
 * applied, what was skipped and why, and what was never found on the page;
 * `?cvl_swaps=debug` prints the same thing to the console.
 */

import { armFor } from '../../db/src/experiment-assign';
import mutate, { type MutationController } from 'dom-mutator';
import {
  type Decision,
  type SwapItem,
  type Change,
  type SwapContext,
  type SwapPlan,
  decide,
  offSwitch,
  readContext,
  readPlan,
  readStore,
  writeStore,
  VISITOR_MIRROR,
  type SwapStore,
} from './swap-plan';

export * from './swap-plan';
// ---------------------------------------------------------------------------
// Applying
// ---------------------------------------------------------------------------

/** How long the targeted elements may stay hidden waiting to be found. Past
 *  this the page is revealed whatever happened — an unapplied swap must never
 *  leave a hole where somebody's headline was. */
export const REVEAL_DEADLINE_MS = 1000;

/** Which attribute `dom-mutator` is asked to set, per change kind. */
function attributeFor(change: Change): string {
  if (change.kind === 'text' || change.kind === 'html') return 'html';
  if (change.kind === 'href') return 'href';
  if (change.kind === 'image') return 'src';
  return 'class';
}

/**
 * ELEMENTS A SWAP MAY NEVER WRITE INTO, WHATEVER THE SELECTOR SAID.
 *
 * The server refuses a selector that NAMES one of these (`packages/db/src/
 * swap-refusals.ts`), and that is the half that can give an owner a sentence.
 * It is not the half that closes the hole, because a selector does not have to
 * name an element to match it: `*`, `[data-styled]` (styled-components) and
 * `[data-next-hide-fouc]` (Next.js) all select a real `<style>` element on real
 * sites without the word "style" appearing anywhere.
 *
 * And a `<style>` element is the case that defeats escaping outright. Both
 * `text` and `html` land on `innerHTML`; `escapeText` below escapes & < > "
 * and CSS needs none of them, so `body{display:none}` passes every check ever
 * written about characters and becomes a live stylesheet. Escaping is the wrong
 * tool when the parse context is not markup — so the fix is not a better
 * escaper, it is refusing the context.
 *
 * `:not()` with a SINGLE type selector, one per element, rather than the
 * shorter `:not(style,script,…)`: the list form needs Selectors 4 (2021
 * browsers), the single form has worked since IE9, and this runs in somebody
 * else's page on whatever browser their customer brought.
 */
const NEVER_TARGET = ':not(style):not(script):not(link):not(meta):not(base):not(title)';

/**
 * The owner's selector, with that guard on EVERY part of it.
 *
 * Per part, not once at the end, because a selector list is a list: appending
 * to `#a, #b` would guard `#b` alone and leave `#a` open. Commas inside
 * `:is(…)`, `:not(…)` and `[attr=","]` are not list separators, so bracket and
 * quote depth is tracked rather than the string being split on commas.
 *
 * A guarded selector the browser cannot parse is caught by `usable()` below and
 * the swap is skipped — the fail-safe direction, and the same one an
 * unparseable selector already took.
 */
export function guarded(selector: string): string {
  let out = '';
  let part = '';
  let depth = 0;
  let quote = '';
  for (let i = 0; i < selector.length; i++) {
    const ch = selector.charAt(i);
    if (quote !== '') {
      part += ch;
      if (ch === '\\') {
        i += 1;
        part += selector.charAt(i);
      } else if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(' || ch === '[') {
      depth += 1;
    } else if (ch === ')' || ch === ']') {
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      // CVL-400: trimmed, or 'h1 , p' guards as 'h1 :not(…)', a descendant selector.
      out += part.trimEnd() + NEVER_TARGET + ',';
      part = '';
      continue;
    }
    part += ch;
  }
  return out + part.trimEnd() + NEVER_TARGET;
}

/**
 * `text` is not `html`. A change the owner typed as text must never be able to
 * introduce markup into their page, so it is escaped here and handed to
 * dom-mutator as html — which is what dom-mutator has (it sets `innerHTML`).
 *
 * It is NOT the whole of the `text` guarantee. See `NEVER_TARGET` above: what
 * these four characters mean depends on where the string lands.
 */
function escapeText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function valueFor(change: Change): string {
  return change.kind === 'text' ? escapeText(change.value) : change.value;
}

/** What the page reports about itself — always, never only on failure. */
/**
 * WHICH ARM, BY NAME. Index 0 is always the control (D12: a plain swap is a
 * one-arm experiment, so anything carrying an `exp` block has a control).
 *
 * THE HASH IS IMPORTED, NOT COPIED, and the ~200 gzipped bytes are worth it.
 * An assignment function that existed twice would have to agree exactly forever
 * between the tag and everything that reads an exposure — and the day they
 * disagreed, every result would be quietly wrong rather than loudly broken.
 * `packages/db/src/experiment-assign.ts` has no imports and no side effects, so
 * the bundler takes the two functions and nothing else.
 */
const ARM_NAMES = ['control', 'v1', 'v2', 'v3'] as const;

function armNameFor(visitorId: string, exp: { id: string; split: number[] }): string {
  return ARM_NAMES[armFor(visitorId, exp.id, exp.split)] ?? 'v1';
}

export interface SwapReport {
  off: boolean;
  applied: Array<{ id: string; el: string; kind: string; name?: string }>;
  skipped: Array<{ id: string; why: string; name?: string }>;
  /** Matched, and the page had nothing that selector could find. */
  missed: Array<{ id: string; el: string; name?: string }>;
  /**
   * EVERY ARM THIS VISITOR WAS IN AND COULD SEE — control included (D6).
   *
   * This is the experiment's DENOMINATOR, and it is why a control arm is
   * evaluated at all. A visitor counts as exposed when the audience matched AND
   * the element was on the page, tested identically in both arms; a control
   * visitor then has nothing changed. Counting only the variant would compare
   * "people who definitely had the element" against "people who may or may not
   * have had it", and the test would measure page composition rather than copy.
   *
   * The tag does not SEND these — `swap.ts` runs in boot, before the main
   * artifact and its `send()` exist. It records; the sender comes later.
   */
  exposed: Exposure[];
  /**
   * G1: hand the engine a sender. The main tag calls this on its pageview;
   * exposures recorded before it arrived go out then, later ones as they
   * happen, and each experiment is sent ONCE per browser (latched in storage)
   * — the readout counts visitors, so a resend per page bought nothing.
   */
  flush?: (send: (e: Exposure) => void) => void;
  /**
   * G4: decide again for the current route. A single-page app changes route
   * without a page load, so the main tag calls this on every route change: a
   * no-op on the same path; otherwise every swap is reverted and the plan is
   * applied for the new path, in one task, before the next paint.
   */
  rerun?: () => void;
}

export interface Exposure {
  experiment: string;
  arm: string;
  control: boolean;
  id: string;
}

export interface ApplyOptions {
  readonly doc: Document;
  readonly plan: SwapPlan;
  readonly ctx: SwapContext;
  /** Kept injectable so a test can drive the deadline without waiting. */
  readonly deadlineMs?: number;
  readonly setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  /** Told about every exposure as it is recorded (runSwaps' sender queue). */
  readonly onExpose?: (e: Exposure) => void;
}

export interface ApplyResult {
  readonly report: SwapReport;
  /** Undoes every swap and removes the hide. The visitor's off switch and the
   *  test suite both use it; nothing in production calls it. */
  readonly revert: () => void;
}

const HIDE_ID = 'cvl-swap-hide';

/**
 * Apply the plan to a document.
 *
 * ORDER IS THE WHOLE DESIGN: decide, hide only what changed, mutate, reveal.
 * Hiding before deciding would cost a flash of hidden headline to every
 * visitor no swap applied to, which is the exact failure §10c.3.1 names.
 */
export function applySwaps(opts: ApplyOptions): ApplyResult {
  const { doc, plan, ctx } = opts;
  const report: SwapReport = { off: false, applied: [], skipped: [], missed: [], exposed: [] };
  const controllers: MutationController[] = [];
  const decisions = decide(plan, ctx);

  /**
   * A SELECTOR THE BROWSER CANNOT PARSE MUST NEVER REACH `dom-mutator`, and
   * this is the hardest-won line in the file.
   *
   * `dom-mutator` calls `querySelectorAll` from inside its GLOBAL
   * MutationObserver, so an unparseable selector does not fail once at
   * registration — it throws a DOMException on every DOM change for the rest of
   * the page's life, uncaught, in somebody else's page. That breaks the tag's
   * one absolute contract ("the tracker NEVER throws in the host page") in the
   * loudest possible way, and it would be caused by a typo in a text box.
   *
   * Found by `tests/swap.test.ts`, which registered `###nope` to check the CSS
   * hide and produced 14 uncaught DOMExceptions. So the selector is tried here,
   * once, where a throw is expected and caught.
   */
  const usable = (selector: string): boolean => {
    try {
      doc.querySelector(selector);
      return true;
    } catch {
      return false;
    }
  };

  /** What is actually handed to the browser — never the raw selector. */
  const target = (d: Decision): string => guarded(d.item.el);

  const matched: Decision[] = [];
  const controls: Decision[] = [];
  for (const d of decisions) {
    if (!d.apply) {
      report.skipped.push({ id: d.item.id, why: d.why ?? 'no reason recorded', ...nameOf(d.item) });
      continue;
    }
    // THE ARM GATE (D5, D6). An item belonging to an experiment applies only to
    // the visitors this experiment put in ITS arm. The audience already
    // matched above, so reaching here means the person is eligible; the only
    // question left is which arm they are in.
    const exp = d.item.exp;
    if (exp) {
      // NO ID, NO ARM. A first-ever pageview has neither cookie nor mirror, and
      // assigning it would hand that person a different arm on their next page
      // — which is worse than leaving them out, because it silently pollutes
      // both arms with the same visitor.
      if (!ctx.visitorId) {
        report.skipped.push({ id: d.item.id, why: 'no visitor id yet, so no arm', ...nameOf(d.item) });
        continue;
      }
      const mine = armNameFor(ctx.visitorId, exp);
      if (mine !== exp.arm) {
        report.skipped.push({ id: d.item.id, why: 'this visitor is in another arm', ...nameOf(d.item) });
        continue;
      }
    }
    if (!usable(target(d))) {
      report.skipped.push({
        id: d.item.id,
        why: 'that is not a selector a browser can use, so nothing was changed',
        ...nameOf(d.item),
      });
      continue;
    }
    // A CONTROL VISITOR IS WATCHED AND SEES NOTHING CHANGE.
    //
    // This is the price of a valid control group, and it is the one place this
    // engine deliberately does work with no visible effect. The element must be
    // PRESENT for the visitor to be in the denominator (D6), and G1 judges that
    // exactly as for the variant: present now, or by the deadline. Checked once
    // at boot, a head-loaded tag found an unparsed body and called nearly every
    // control visitor "missed". Nothing is hidden, nothing is mutated.
    if (d.item.exp?.control) {
      controls.push(d);
      continue;
    }
    matched.push(d);
  }

  if (matched.length === 0 && controls.length === 0) {
    return { report, revert: () => undefined };
  }

  // 1. Hide ONLY the selectors that are about to change. `visibility` rather
  //    than `display` so the box keeps its space and nothing below it jumps.
  const style = doc.createElement('style');
  style.id = HIDE_ID;
  // ONE RULE PER SELECTOR, NOT ONE COMMA-SEPARATED LIST. CSS invalidates an
  // ENTIRE rule when any selector in its list is unparseable, so a single typo
  // in one swap's selector would silently switch off the anti-flicker hide for
  // every other swap on the page — the failure would be invisible in the room
  // and visible to every visitor.
  style.textContent = matched
    .map((d) => target(d) + '{visibility:hidden !important;}')
    .join('');
  const mount = doc.head || doc.documentElement;
  if (mount && matched.length > 0) mount.appendChild(style);

  const reveal = (): void => {
    try {
      if (style.parentNode) style.parentNode.removeChild(style);
    } catch {
      /* already gone */
    }
  };

  // 2. Mutate. dom-mutator applies synchronously to elements that exist and
  //    through its own MutationObserver to ones that do not yet.
  for (const d of matched) {
    try {
      controllers.push(
        mutate.declarative({
          selector: target(d),
          attribute: attributeFor(d.item.do),
          action: 'set',
          value: valueFor(d.item.do),
        }),
      );
      report.applied.push({ id: d.item.id, el: d.item.el, kind: d.item.do.kind, ...nameOf(d.item) });
    } catch {
      report.skipped.push({ id: d.item.id, why: 'that selector is not one a browser can use', ...nameOf(d.item) });
    }
  }

  // 3. Reveal as soon as every matched selector has something behind it, and
  //    unconditionally at the deadline.
  const watched = [...matched, ...controls];
  const present = (d: Decision): boolean => {
    try {
      return doc.querySelector(target(d)) !== null;
    } catch {
      return false;
    }
  };
  const pending = (): readonly Decision[] => watched.filter((d) => !present(d));

  const stillMissing = pending();
  let observer: MutationObserver | null = null;
  // The deadline and the observer race, and `revert()` calls this too. Without
  // the latch a swap could be reported as missed twice, and the transparency
  // surface would be saying something that is not true about the page.
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    if (observer) {
      try {
        observer.disconnect();
      } catch {
        /* already disconnected */
      }
      observer = null;
    }
    for (const d of watched) {
      const exp = d.item.exp;
      if (!present(d)) {
        report.missed.push({ id: d.item.id, el: d.item.el, ...nameOf(d.item) });
      } else if (exp) {
        // G1: EVERY arm's visitor is counted, by the same test (D6).
        const e: Exposure = { experiment: exp.id, arm: exp.arm, control: exp.control === true, id: d.item.id };
        report.exposed.push(e);
        if (opts.onExpose) opts.onExpose(e);
      }
    }
    reveal();
  };

  if (stillMissing.length === 0) {
    finish();
  } else {
    const MO = (doc.defaultView as unknown as { MutationObserver?: typeof MutationObserver } | null)
      ?.MutationObserver;
    if (MO && doc.documentElement) {
      observer = new MO(() => {
        if (pending().length === 0) finish();
      });
      observer.observe(doc.documentElement, { childList: true, subtree: true });
    }
    const timer = opts.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
    timer(finish, opts.deadlineMs ?? REVEAL_DEADLINE_MS);
  }

  return {
    report,
    revert: (): void => {
      for (const c of controllers) {
        try {
          c.revert();
        } catch {
          /* already reverted */
        }
      }
      finish();
    },
  };
}

/** Experiments this browser has already reported an exposure for. */
const SENT_KEY = 'cvl_xp';

/**
 * G1: exposures queue until the main tag hands over its sender, then go out
 * once per experiment per browser. The latch is written when an exposure is
 * actually handed to the sender, so a bounce before the main tag loads does
 * not mark an experiment as sent.
 */
function exposureOutbox(storage: SwapStore | null): Pick<Required<SwapReport>, 'flush'> & { deliver: (e: Exposure) => void } {
  const sent = (readStore(storage, SENT_KEY) || '').split(',').filter((x) => x !== '');
  const queue: Exposure[] = [];
  let sender: ((e: Exposure) => void) | null = null;
  const deliver = (e: Exposure): void => {
    if (sent.indexOf(e.experiment) !== -1) return;
    if (!sender) {
      queue.push(e);
      return;
    }
    sent.push(e.experiment);
    writeStore(storage, SENT_KEY, sent.slice(-50).join(','));
    try {
      sender(e);
    } catch {
      /* the sender's failure is not the page's */
    }
  };
  return {
    deliver,
    flush: (send) => {
      sender = send;
      for (const e of queue.splice(0)) deliver(e);
    },
  };
}

/** A v4 UUID — the same shape the main tag mints, so it adopts this one as is. */
function mintId(win: Window & typeof globalThis): string {
  try {
    if (win.crypto && typeof win.crypto.randomUUID === 'function') return win.crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function nameOf(item: SwapItem): { name?: string } {
  return item.name ? { name: item.name } : {};
}

/**
 * The whole engine, from a baked config to a report on `window`.
 *
 * Wrapped so that NOTHING here can break the host page — the same contract the
 * rest of the tag holds itself to, and a harder one to keep, because this is
 * the only part of the tag that writes to somebody else's DOM.
 */
export function runSwaps(win: Window & typeof globalThis, baked: unknown): SwapReport {
  const report: SwapReport = { off: false, applied: [], skipped: [], missed: [], exposed: [] };
  try {
    const doc = win.document;
    let storage: SwapStore | null = null;
    try {
      storage = win.localStorage as unknown as SwapStore;
    } catch {
      storage = null;
    }
    const plan = readPlan(baked);
    const off = offSwitch(win.location.search, storage) === 'off';
    report.off = off;
    if (off || !plan || plan.items.length === 0) {
      publish(win, report);
      return report;
    }
    let ctx = readContext({
      href: win.location.href,
      referrer: doc.referrer || '',
      userAgent: win.navigator.userAgent || '',
      cookie: doc.cookie || '',
      width: win.innerWidth || 0,
      storage,
    });
    // G1 (SPEED-SCALE-BUILD): THE BOOT MINTS THE VISITOR ID, so a first-ever
    // pageview gets an arm. Written to the tag's own storage mirror, which the
    // main tag adopts as its visitor id (tracker.ts getVisitorId) — one id, not
    // two. Only when the plan carries an experiment, and never on a cross-domain
    // hop (`cvl_xid`), whose id the main tag fills in itself. Kept only if the
    // write stuck: a browser that refuses storage still gets no arm, as before.
    if (!ctx.visitorId && plan.items.some((i) => i.exp) && !/[?&]cvl_xid=/.test(win.location.search)) {
      const id = mintId(win);
      writeStore(storage, VISITOR_MIRROR, id);
      if (readStore(storage, VISITOR_MIRROR) === id) ctx = { ...ctx, visitorId: id };
    }
    const outbox = exposureOutbox(storage);
    const result = applySwaps({ doc, plan, ctx, onExpose: outbox.deliver });
    result.report.flush = outbox.flush;
    const ranOn = win.location.pathname;
    result.report.rerun = () => {
      if (win.location.pathname === ranOn) return;
      result.report.rerun = undefined; // this run is over; the next one carries its own
      result.revert();
      runSwaps(win, baked);
    };
    publish(win, result.report);
    return result.report;
  } catch {
    publish(win, report);
    return report;
  }
}

/**
 * Say what happened. ALWAYS — this is the transparency surface §10c.3.4 asks
 * for on the page itself, and the reason "never fail silently in production"
 * is a runtime property here and not only an authoring-time warning.
 */
function publish(win: Window & typeof globalThis, report: SwapReport): void {
  try {
    (win as unknown as { __cvlSwaps?: SwapReport }).__cvlSwaps = report;
    let asked: string | null = null;
    try {
      asked = new URLSearchParams(win.location.search).get('cvl_swaps');
    } catch {
      asked = null;
    }
    if (asked === 'debug' && win.console && win.console.info) {
      win.console.info('[convertlyft] swaps', report);
    }
  } catch {
    /* a sealed window is not a reason to break the page */
  }
}
