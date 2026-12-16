// @vitest-environment happy-dom
/**
 * SWAPS — the engine (docs/DESIGN.md §10c, Phase 8c).
 *
 * Three things this file exists to prove, and they are the three that decide
 * whether the feature is good or embarrassing:
 *
 *   1. A rule that matches swaps, and a rule that does not leaves the page
 *      exactly as its author wrote it. Both directions, every term.
 *   2. Only the TARGETED elements are ever hidden — never `body`, never the
 *      page — and the hide is lifted whatever happens, including when the
 *      selector matches nothing at all.
 *   3. The off switch actually switches off: nothing is hidden, nothing is
 *      mutated, and the page reports that it was told to stand down.
 *
 * The flicker measurement itself is a REAL BROWSER and lives next door in
 * `swap-flicker.test.ts` — happy-dom does not paint, so it cannot answer the
 * question Gate 8c asks.
 */
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildSync } from 'esbuild';
import {
  DID_KEY,
  OFF_KEY,
  type SwapPlan,
  type Term,
  decide,
  deviceOf,
  offSwitch,
  pageMatches,
  readContext,
  readPlan,
  termMatches,
  watchList,
} from '../src/swap-plan';
import { applySwaps, guarded, runSwaps } from '../src/swap';
import { armFor } from '../../db/src/experiment-assign';

const BOOT_SRC = resolve(process.cwd(), 'packages/tracker/src/boot.ts');
const BOOT_DIST = resolve(process.cwd(), 'packages/tracker/dist/tracker-boot-swap-test.js');

/** A storage a test can inspect, and one that throws like Safari private mode. */
const store = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    _map: map,
  };
};

const hostile = {
  getItem(): string {
    throw new Error('storage blocked');
  },
  setItem(): void {
    throw new Error('storage blocked');
  },
  removeItem(): void {
    throw new Error('storage blocked');
  },
};

const ctxFor = (over: Partial<ReturnType<typeof readContext>> = {}) => ({
  path: '/',
  channel: 'direct',
  referrerDomain: '',
  utm: {},
  adClick: false,
  seenBefore: false,
  device: 'desktop' as const,
  did: [],
  ...over,
});

const swap = (over: Record<string, unknown> = {}) =>
  ({
    id: 's1',
    name: 'The button',
    on: { kind: 'any' },
    el: '#cta',
    do: { kind: 'text', value: 'Log in' },
    who: { kind: 'rule', all: [] },
    ...over,
  }) as unknown as SwapPlan['items'][number];

const plan = (...items: Array<ReturnType<typeof swap>>): SwapPlan => ({ v: 1, items, watch: [] });

// ---------------------------------------------------------------------------
// Reading who this is — every term, with no request
// ---------------------------------------------------------------------------

describe('the context, read from the page alone', () => {
  it('reads channel, campaign, ad click and landing path off the first request', () => {
    // §10c.2: this table is the moat. Everything here is on the URL, the
    // referrer or the browser — there is no network call in this function and
    // there is nowhere for one to hide.
    const ctx = readContext({
      href: 'https://shop.example/pricing?utm_source=insta&utm_medium=cpc&gclid=abc',
      referrer: 'https://www.instagram.com/',
      userAgent: 'Mozilla/5.0',
      cookie: '',
      width: 1440,
      storage: store(),
    });
    expect(ctx.path).toBe('/pricing');
    // gclid wins the ladder: a click id is paid however it was tagged.
    expect(ctx.channel).toBe('paid');
    expect(ctx.referrerDomain).toBe('www.instagram.com');
    expect(ctx.utm.utm_source).toBe('insta');
    expect(ctx.adClick).toBe(true);
    expect(ctx.device).toBe('desktop');
    expect(ctx.seenBefore).toBe(false);
  });

  it('agrees with the tag about what "social" means, because it is the same ladder', () => {
    // The one thing that must never drift: `classifyChannel` is imported by
    // BOTH this engine and tracker.ts. An organic Instagram click is social.
    const ctx = readContext({
      href: 'https://shop.example/',
      referrer: 'https://www.instagram.com/p/xyz',
      userAgent: 'Mozilla/5.0',
      cookie: '',
      width: 390,
      storage: store(),
    });
    expect(ctx.channel).toBe('social');
    expect(ctx.device).toBe('mobile');
  });

  it('"been here before" is the tag\'s own visitor cookie, or its storage mirror', () => {
    const withCookie = readContext({
      href: 'https://shop.example/',
      referrer: '',
      userAgent: 'M',
      cookie: 'other=1; cvl_visitor=a-b-c; x=2',
      width: 1000,
      storage: store(),
    });
    expect(withCookie.seenBefore).toBe(true);

    const mirror = store();
    mirror.setItem('cvl_visitor_m', 'a-b-c');
    expect(
      readContext({ href: 'https://shop.example/', referrer: '', userAgent: 'M', cookie: '', width: 1000, storage: mirror })
        .seenBefore,
    ).toBe(true);

    expect(
      readContext({ href: 'https://shop.example/', referrer: '', userAgent: 'M', cookie: 'cvl_visitorX=1', width: 1000, storage: store() })
        .seenBefore,
    ).toBe(false);
  });

  it('survives a storage that throws on every accessor', () => {
    // Safari private mode throws on getItem AND setItem. A swap engine that
    // threw here would take the host page down with it.
    const ctx = readContext({
      href: 'https://shop.example/',
      referrer: '',
      userAgent: 'M',
      cookie: '',
      width: 800,
      storage: hostile,
    });
    expect(ctx.did).toEqual([]);
    expect(ctx.device).toBe('tablet');
  });

  it('reads the did-events stamp the main tag writes as a comma list', () => {
    const s = store();
    s.setItem(DID_KEY, 'signup,purchase');
    const ctx = readContext({
      href: 'https://shop.example/',
      referrer: '',
      userAgent: 'M',
      cookie: '',
      width: 1200,
      storage: s,
    });
    expect(ctx.did).toEqual(['signup', 'purchase']);
  });

  it('the viewport decides device, and the room says viewport rather than device', () => {
    expect(deviceOf(320)).toBe('mobile');
    expect(deviceOf(639)).toBe('mobile');
    expect(deviceOf(640)).toBe('tablet');
    expect(deviceOf(1023)).toBe('tablet');
    expect(deviceOf(1024)).toBe('desktop');
  });
});

// ---------------------------------------------------------------------------
// A rule that matches, and one that does not
// ---------------------------------------------------------------------------

describe('rules', () => {
  const t = (over: Partial<Term>): Term => ({ t: 'channel', op: 'is', v: 'social', ...over }) as Term;

  it('matches on every term the builder offers', () => {
    const ctx = ctxFor({
      channel: 'social',
      referrerDomain: 'www.instagram.com',
      utm: { utm_source: 'ig', utm_medium: 'cpc', utm_campaign: 'spring' },
      adClick: true,
      seenBefore: true,
      device: 'mobile',
      did: ['signup'],
      path: '/pricing/pro',
    });
    expect(termMatches(t({ t: 'channel', op: 'is', v: 'social' }), ctx)).toBe(true);
    expect(termMatches(t({ t: 'referrer_domain', op: 'contains', v: 'instagram' }), ctx)).toBe(true);
    expect(termMatches(t({ t: 'utm_source', op: 'is', v: 'ig' }), ctx)).toBe(true);
    expect(termMatches(t({ t: 'utm_medium', op: 'is', v: 'cpc' }), ctx)).toBe(true);
    expect(termMatches(t({ t: 'utm_campaign', op: 'starts_with', v: 'spr' }), ctx)).toBe(true);
    expect(termMatches(t({ t: 'ad_click', op: 'is', v: 'yes' }), ctx)).toBe(true);
    expect(termMatches(t({ t: 'seen_before', op: 'is', v: 'yes' }), ctx)).toBe(true);
    expect(termMatches(t({ t: 'did_event', op: 'is', v: 'signup' }), ctx)).toBe(true);
    expect(termMatches(t({ t: 'device', op: 'is', v: 'mobile' }), ctx)).toBe(true);
    expect(termMatches(t({ t: 'landing_path', op: 'starts_with', v: '/pricing' }), ctx)).toBe(true);
  });

  it('and refuses each of them when the visit is not that', () => {
    const ctx = ctxFor();
    expect(termMatches(t({ t: 'channel', op: 'is', v: 'social' }), ctx)).toBe(false);
    expect(termMatches(t({ t: 'referrer_domain', op: 'contains', v: 'instagram' }), ctx)).toBe(false);
    expect(termMatches(t({ t: 'utm_source', op: 'is', v: 'ig' }), ctx)).toBe(false);
    expect(termMatches(t({ t: 'ad_click', op: 'is', v: 'yes' }), ctx)).toBe(false);
    expect(termMatches(t({ t: 'seen_before', op: 'is', v: 'yes' }), ctx)).toBe(false);
    expect(termMatches(t({ t: 'did_event', op: 'is', v: 'signup' }), ctx)).toBe(false);
    expect(termMatches(t({ t: 'device', op: 'is', v: 'mobile' }), ctx)).toBe(false);
    expect(termMatches(t({ t: 'landing_path', op: 'starts_with', v: '/pricing' }), ctx)).toBe(false);
  });

  it('an unknown term never matches — an unanswerable rule shows the original', () => {
    // Fail-safe in one direction only. A plan from a newer builder than this
    // tag must leave the page alone rather than guess.
    expect(termMatches({ t: 'country' as Term['t'], op: 'is', v: 'AE' }, ctxFor())).toBe(false);
  });

  it('`contains` and `starts_with` refuse an empty needle rather than matching everything', () => {
    const ctx = ctxFor({ referrerDomain: 'www.instagram.com' });
    expect(termMatches({ t: 'referrer_domain', op: 'contains', v: '' }, ctx)).toBe(false);
    expect(termMatches({ t: 'referrer_domain', op: 'starts_with', v: '' }, ctx)).toBe(false);
  });

  it('every term must hold — `all` is an AND and there is no OR to write', () => {
    const ctx = ctxFor({ channel: 'social', seenBefore: false });
    const both = plan(
      swap({
        who: {
          kind: 'rule',
          all: [
            { t: 'channel', op: 'is', v: 'social' },
            { t: 'seen_before', op: 'is', v: 'yes' },
          ],
        },
      }),
    );
    const [d] = decide(both, ctx);
    expect(d?.apply).toBe(false);
    expect(d?.why).toBe('this visit is not a browser that has been here before');
  });

  it('an empty rule is everybody, which is how a plain swap is written', () => {
    expect(decide(plan(swap()), ctxFor())[0]?.apply).toBe(true);
  });

  it('page matching is exact, prefix or anywhere', () => {
    expect(pageMatches({ kind: 'any' }, '/anything')).toBe(true);
    expect(pageMatches({ kind: 'exact', value: '/pricing' }, '/pricing')).toBe(true);
    expect(pageMatches({ kind: 'exact', value: '/pricing' }, '/pricing/pro')).toBe(false);
    expect(pageMatches({ kind: 'prefix', value: '/pricing' }, '/pricing/pro')).toBe(true);
    expect(pageMatches({ kind: 'prefix', value: '/pricing' }, '/blog')).toBe(false);
  });

  it('a split test is skipped with the reason, never run as if it matched everybody', () => {
    // The split half is not built. Treating an unknown selector as "everybody"
    // would be running an untested experiment on a live site.
    const [d] = decide(plan(swap({ who: { kind: 'split', all: [] } })), ctxFor());
    expect(d?.apply).toBe(false);
    expect(d?.why).toContain('split tests are not running yet');
  });
});

// ---------------------------------------------------------------------------
// The plan, read strictly
// ---------------------------------------------------------------------------

describe('the baked plan', () => {
  it('reads a v1 plan and its watch list', () => {
    const read = readPlan({ swaps: { v: 1, items: [swap()], watch: ['signup', 7] } });
    expect(read?.items).toHaveLength(1);
    expect(read?.watch).toEqual(['signup']);
    expect(watchList({ swaps: { v: 1, items: [], watch: ['signup'] } })).toEqual(['signup']);
  });

  it('refuses anything that is not a v1 plan — a bad bake can never swap something', () => {
    expect(readPlan(null)).toBeNull();
    expect(readPlan({})).toBeNull();
    expect(readPlan({ swaps: {} })).toBeNull();
    expect(readPlan({ swaps: { v: 2, items: [] } })).toBeNull();
    expect(readPlan({ swaps: { v: 1, items: 'nope' } })).toBeNull();
    expect(watchList(null)).toEqual([]);
    expect(watchList({ swaps: { v: 1, items: [] } })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The off switch
// ---------------------------------------------------------------------------

describe('the off switch', () => {
  it('?cvl_swaps=off turns it off, and remembers so the next page is off too', () => {
    const s = store();
    expect(offSwitch('?cvl_swaps=off', s)).toBe('off');
    expect(s.getItem(OFF_KEY)).toBe('1');
    // The next page carries no parameter at all and is still off.
    expect(offSwitch('', s)).toBe('off');
  });

  it('?cvl_swaps=on clears it', () => {
    const s = store();
    offSwitch('?cvl_swaps=off', s);
    expect(offSwitch('?cvl_swaps=on', s)).toBe('on');
    expect(offSwitch('', s)).toBe('on');
  });

  it('is on by default and survives a storage that throws', () => {
    expect(offSwitch('', store())).toBe('on');
    expect(offSwitch('', hostile)).toBe('on');
    expect(offSwitch('?cvl_swaps=off', hostile)).toBe('off');
  });
});

// ---------------------------------------------------------------------------
// Applying, against a real DOM
// ---------------------------------------------------------------------------

// CVL-400 row 4 review: guarded() keeps the selector's meaning and guards each TOP-LEVEL part only.
describe('guarded(): the never-target guard per top-level part', () => {
  const G = ':not(style):not(script):not(link):not(meta):not(base):not(title)';
  it.each([
    [' a , b ', ` a${G}, b${G}`],
    ['[data-x="a,b"]', `[data-x="a,b"]${G}`],
    [':is(a,b)', `:is(a,b)${G}`],
  ])('%j', (input, expected) => {
    const out = guarded(input);
    expect(out).toBe(expected);
    document.body.innerHTML = '<a id="1" data-x="a,b"></a><b id="2"></b><i id="3" data-x="a"></i><style id="4"></style>';
    const ids = (sel: string): string[] => [...document.querySelectorAll(sel)].map((e) => e.id);
    expect(() => document.querySelectorAll(out)).not.toThrow();
    expect(ids(out)).toEqual(ids(input));
    expect(ids(out).length).toBeGreaterThan(0);
  });
});

describe('applying a swap to a document', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
  });

  const hideStyle = () => document.getElementById('cvl-swap-hide');

  it('a matching rule swaps the element, and the hide is gone by the time it returns', () => {
    document.body.innerHTML = '<a id="cta" href="/signup">Sign up</a>';
    const result = applySwaps({
      doc: document,
      plan: plan(swap({ who: { kind: 'rule', all: [{ t: 'seen_before', op: 'is', v: 'yes' }] } })),
      ctx: ctxFor({ seenBefore: true }),
    });
    expect(document.querySelector('#cta')?.innerHTML).toBe('Log in');
    expect(result.report.applied).toHaveLength(1);
    expect(result.report.missed).toHaveLength(0);
    // The element existed, so the swap was synchronous and nothing stayed hidden.
    expect(hideStyle()).toBeNull();
  });

  it('a rule that does not match leaves the page exactly as its author wrote it', () => {
    document.body.innerHTML = '<a id="cta" href="/signup">Sign up</a>';
    const result = applySwaps({
      doc: document,
      plan: plan(swap({ who: { kind: 'rule', all: [{ t: 'seen_before', op: 'is', v: 'yes' }] } })),
      ctx: ctxFor({ seenBefore: false }),
    });
    expect(document.querySelector('#cta')?.innerHTML).toBe('Sign up');
    expect(result.report.applied).toHaveLength(0);
    expect(result.report.skipped[0]?.why).toBe('this visit is not a browser that has been here before');
    // AND NOTHING WAS HIDDEN. A visitor no swap applies to pays nothing at all
    // — that is the whole anti-flicker argument in §10c.3.1.
    expect(hideStyle()).toBeNull();
  });

  it('hides ONLY the targeted selector, never body and never the page', () => {
    // The element does not exist yet, which is the case the hide exists for.
    const result = applySwaps({
      doc: document,
      plan: plan(swap()),
      ctx: ctxFor(),
      deadlineMs: 5_000,
      setTimeoutFn: () => undefined,
    });
    const style = hideStyle();
    expect(style).not.toBeNull();
    // ONE rule, the owner's own selector, carrying the apply-time guard that
    // keeps a swap out of <style> and friends. The guard is part of the hide as
    // well as the mutation on purpose: hiding what we will not write to would
    // leave a hole nothing ever fills.
    expect(style?.textContent).toBe(
      '#cta:not(style):not(script):not(link):not(meta):not(base):not(title){visibility:hidden !important;}',
    );
    expect(style?.textContent?.split('{')).toHaveLength(2);
    // NEVER `body`, and never `display:none` — the two failures §10c.3.1 names.
    // The two sentences §10c.3.1 is made of.
    expect(style?.textContent).not.toContain('body');
    expect(style?.textContent).not.toContain('display:none');
    result.revert();
  });

  it('swaps an element that has not been parsed yet, and lifts the hide when it arrives', async () => {
    const result = applySwaps({
      doc: document,
      plan: plan(swap()),
      ctx: ctxFor(),
      deadlineMs: 5_000,
      setTimeoutFn: () => undefined,
    });
    expect(hideStyle()).not.toBeNull();

    // The parser reaches the element.
    const el = document.createElement('a');
    el.id = 'cta';
    el.textContent = 'Sign up';
    document.body.appendChild(el);

    await new Promise((r) => setTimeout(r, 20));
    expect(document.querySelector('#cta')?.innerHTML).toBe('Log in');
    expect(hideStyle()).toBeNull();
    result.revert();
  });

  it('reveals at the deadline and RECORDS THE MISS when the selector matches nothing', () => {
    // NEVER FAIL SILENTLY. A swap we could not apply must not leave a hole
    // where somebody's headline was, and the page has to be able to say so.
    let fire: (() => void) | null = null;
    const result = applySwaps({
      doc: document,
      plan: plan(swap({ el: '#nothing-here' })),
      ctx: ctxFor(),
      deadlineMs: 1,
      setTimeoutFn: (fn) => {
        fire = fn;
        return 0;
      },
    });
    expect(hideStyle()).not.toBeNull();
    expect(fire).not.toBeNull();
    (fire as unknown as () => void)();
    expect(hideStyle()).toBeNull();
    expect(result.report.missed).toEqual([{ id: 's1', el: '#nothing-here', name: 'The button' }]);
  });

  it('text is escaped, so a change typed as text can never inject markup', () => {
    document.body.innerHTML = '<h1 id="cta">Sign up</h1>';
    applySwaps({
      doc: document,
      plan: plan(swap({ do: { kind: 'text', value: '<img src=x onerror=alert(1)>' } })),
      ctx: ctxFor(),
    });
    expect(document.querySelector('#cta')?.querySelector('img')).toBeNull();
    expect(document.querySelector('#cta')?.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  it('changes an href and an image source through the same one engine', () => {
    document.body.innerHTML = '<a id="cta" href="/signup">Go</a><img id="hero" src="/a.png">';
    applySwaps({
      doc: document,
      plan: plan(
        swap({ id: 'a', el: '#cta', do: { kind: 'href', value: '/login' } }),
        swap({ id: 'b', el: '#hero', do: { kind: 'image', value: '/b.png' } }),
      ),
      ctx: ctxFor(),
    });
    expect(document.querySelector('#cta')?.getAttribute('href')).toBe('/login');
    expect(document.querySelector('#hero')?.getAttribute('src')).toBe('/b.png');
  });

  it('a selector that reaches a <style> element without naming one is refused AT APPLY TIME', () => {
    // THE HALF THE SERVER CANNOT DO. `refuseSwap` refuses a selector that NAMES
    // <style>, but `[data-styled]` names nothing — and styled-components and
    // Next.js both put exactly that attribute on a real <style> element. Inside
    // one, innerHTML is parsed as CSS, so `escapeText`'s four characters are
    // beside the point: `body{display:none}` would be a live stylesheet that
    // hides the whole page.
    document.head.innerHTML = '<style data-styled="active">.a{color:red}</style>';
    document.body.innerHTML = '<h1 id="cta">Sign up</h1>';
    const before = document.querySelector('style[data-styled]')?.innerHTML;

    const result = applySwaps({
      doc: document,
      plan: plan(swap({ id: 'css', el: '[data-styled]', do: { kind: 'text', value: 'body{display:none}' } })),
      ctx: ctxFor(),
      deadlineMs: 5_000,
      setTimeoutFn: (fn) => fn(),
    });

    expect(document.querySelector('style[data-styled]')?.innerHTML).toBe(before);
    expect(result.report.applied.map((a) => a.id)).toEqual(['css']);
    // Registered, and it found nothing to write to — which is the honest thing
    // for the page to report, and is what `missed` is for.
    expect(result.report.missed.map((m) => m.id)).toEqual(['css']);
    result.revert();
    document.head.innerHTML = '';
  });

  it('the guard travels to every part of a selector LIST, not just the last one', () => {
    document.head.innerHTML = '<style id="theme">.a{color:red}</style>';
    document.body.innerHTML = '<h1 id="cta">Sign up</h1>';
    const before = document.querySelector('#theme')?.innerHTML;

    const result = applySwaps({
      doc: document,
      // `#theme` first: appending the guard once at the end would protect
      // `#cta` and leave the stylesheet wide open.
      plan: plan(swap({ id: 'list', el: '#theme, #cta', do: { kind: 'text', value: 'body{display:none}' } })),
      ctx: ctxFor(),
      deadlineMs: 5_000,
      setTimeoutFn: (fn) => fn(),
    });

    expect(document.querySelector('#theme')?.innerHTML).toBe(before);
    expect(document.querySelector('#cta')?.textContent).toBe('body{display:none}');
    result.revert();
    document.head.innerHTML = '';
  });

  // CVL-400 (OCR TRK-105): 'h1 , p' kept the space before the comma, so the guard made it
  // 'h1 :not(style)…' — a DESCENDANT selector that rewrote everything inside the h1.
  it('a space around a comma does not turn a list part into a descendant selector', () => {
    document.body.innerHTML = '<h1 id="h">Title <span id="inner">kept</span></h1><p id="p">old</p>';
    const result = applySwaps({
      doc: document,
      plan: plan(swap({ id: 'spaced', el: 'h1 , p', do: { kind: 'text', value: 'new' } })),
      ctx: ctxFor(),
      deadlineMs: 5_000,
      setTimeoutFn: (fn) => fn(),
    });
    expect(document.querySelector('#h')?.textContent).toBe('new');
    expect(document.querySelector('#p')?.textContent).toBe('new');
    result.revert();
  });

  it('AN UNPARSEABLE SELECTOR NEVER REACHES dom-mutator, and never throws', () => {
    // THE HARDEST-WON TEST IN THIS FILE. dom-mutator calls querySelectorAll
    // from inside its GLOBAL MutationObserver, so a bad selector does not fail
    // once — it throws a DOMException on every DOM change for the rest of the
    // page's life, uncaught, in somebody else's page. This test registered
    // `###nope` for an unrelated reason and produced 14 uncaught exceptions.
    //
    // The tag's one absolute contract is that it never throws in the host page,
    // and a typo in a text box must not be able to break it.
    const result = applySwaps({
      doc: document,
      plan: plan(swap({ id: 'bad', el: '###nope' }), swap({ id: 'good', el: '#cta' })),
      ctx: ctxFor(),
      deadlineMs: 5_000,
      setTimeoutFn: () => undefined,
    });
    expect(result.report.skipped).toEqual([
      { id: 'bad', why: 'that is not a selector a browser can use, so nothing was changed', name: 'The button' },
    ]);
    expect(result.report.applied.map((a) => a.id)).toEqual(['good']);

    // A DOM change of the kind that used to trigger the throw.
    document.body.appendChild(document.createElement('div'));

    // AND ONE RULE PER SELECTOR in the hide, so that even a selector CSS
    // rejects for a different reason than querySelector does cannot invalidate
    // the whole rule and silently unhide every other swap.
    const css = hideStyle()?.textContent ?? '';
    expect(css).toBe(
      '#cta:not(style):not(script):not(link):not(meta):not(base):not(title){visibility:hidden !important;}',
    );
    result.revert();
  });

  it('a swap is never reported as missed twice, however the reveal was reached', () => {
    // The deadline and the observer race, and `revert()` calls the same
    // finaliser. The transparency surface has to say what is true once.
    let fire: (() => void) | null = null;
    const result = applySwaps({
      doc: document,
      plan: plan(swap({ el: '#nothing-here' })),
      ctx: ctxFor(),
      deadlineMs: 1,
      setTimeoutFn: (fn) => {
        fire = fn;
        return 0;
      },
    });
    (fire as unknown as () => void)();
    (fire as unknown as () => void)();
    result.revert();
    expect(result.report.missed).toHaveLength(1);
  });

  it('reverting puts the page back and takes the hide with it', () => {
    document.body.innerHTML = '<h1 id="cta">Sign up</h1>';
    const result = applySwaps({ doc: document, plan: plan(swap()), ctx: ctxFor() });
    expect(document.querySelector('#cta')?.innerHTML).toBe('Log in');
    result.revert();
    expect(document.querySelector('#cta')?.innerHTML).toBe('Sign up');
    expect(hideStyle()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The whole engine, as boot calls it
// ---------------------------------------------------------------------------

describe('runSwaps — what a page gets', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    try {
      localStorage.clear();
    } catch {
      /* nothing to clear */
    }
    delete (window as unknown as { __cvlSwaps?: unknown }).__cvlSwaps;
  });

  it('applies the plan and publishes what it did, always', () => {
    document.body.innerHTML = '<h1 id="cta">Sign up</h1>';
    const report = runSwaps(window as Window & typeof globalThis, {
      swaps: { v: 1, items: [swap()], watch: [] },
    });
    expect(document.querySelector('#cta')?.innerHTML).toBe('Log in');
    expect(report.applied).toHaveLength(1);
    expect((window as unknown as { __cvlSwaps: typeof report }).__cvlSwaps).toBe(report);
  });

  it('THE OFF SWITCH SWITCHES OFF: nothing hidden, nothing swapped, and it says so', () => {
    document.body.innerHTML = '<h1 id="cta">Sign up</h1>';
    localStorage.setItem(OFF_KEY, '1');
    const report = runSwaps(window as Window & typeof globalThis, {
      swaps: { v: 1, items: [swap()], watch: [] },
    });
    expect(document.querySelector('#cta')?.innerHTML).toBe('Sign up');
    expect(document.getElementById('cvl-swap-hide')).toBeNull();
    expect(report.off).toBe(true);
    expect(report.applied).toHaveLength(0);
  });

  it('a config with no swaps in it changes nothing and still publishes', () => {
    document.body.innerHTML = '<h1 id="cta">Sign up</h1>';
    const report = runSwaps(window as Window & typeof globalThis, { autocapture: true });
    expect(document.querySelector('#cta')?.innerHTML).toBe('Sign up');
    expect(report.applied).toHaveLength(0);
    expect(report.off).toBe(false);
  });

  // G1 (SPEED-SCALE-BUILD): a first-ever pageview used to have no id and so no
  // arm — every test's first page (the landing, where most changes are made)
  // was left out. The boot now mints the id into the tag's own storage mirror,
  // which the main tag adopts as its visitor id (tracker.ts getVisitorId).
  const control = (id: string) =>
    swap({ id, el: '#exp-cta', exp: { id: 'e-boot', arm: 'control', split: [100, 0], control: true } });
  const clearCookies = () => {
    for (const c of document.cookie.split(';')) {
      const name = c.split('=')[0]?.trim();
      if (name) document.cookie = `${name}=; max-age=0; path=/`;
    }
  };

  it('mints the visitor id on a first pageview when the plan carries an experiment', () => {
    clearCookies();
    document.body.innerHTML = '<button id="exp-cta">Go</button>';
    const report = runSwaps(window as Window & typeof globalThis, {
      swaps: { v: 1, items: [control('s-exp')], watch: [] },
    });
    const minted = localStorage.getItem('cvl_visitor_m');
    expect(minted).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(report.exposed.map((e) => e.experiment)).toEqual(['e-boot']);
  });

  it('mints nothing for a plan with no experiment', () => {
    clearCookies();
    document.body.innerHTML = '<h1 id="cta">Sign up</h1>';
    runSwaps(window as Window & typeof globalThis, { swaps: { v: 1, items: [swap()], watch: [] } });
    expect(localStorage.getItem('cvl_visitor_m')).toBeNull();
  });

  // G4 (SPEED-SCALE-BUILD): single-page apps change route without a page
  // load. The main tag calls `rerun` on every route change; a swap scoped to a
  // path stops applying when the visitor leaves it, and applies again on return.
  it('a swap for / does not touch /pricing after in-app navigation, and returns with /', () => {
    history.replaceState(null, '', '/');
    document.body.innerHTML = '<h1 id="spa-h">Original</h1>';
    const plan1 = { swaps: { v: 1, items: [swap({ id: 'spa', el: '#spa-h', on: { kind: 'exact', value: '/' }, do: { kind: 'text', value: 'Home only' } })], watch: [] } };
    const report = runSwaps(window as Window & typeof globalThis, plan1);
    expect(document.querySelector('#spa-h')?.textContent).toBe('Home only');
    history.pushState(null, '', '/pricing');
    report.rerun?.();
    expect(document.querySelector('#spa-h')?.textContent).toBe('Original');
    const onPricing = (window as unknown as { __cvlSwaps: typeof report }).__cvlSwaps;
    expect(onPricing.applied).toHaveLength(0);
    // Same route again: nothing re-applied, nothing reverted.
    onPricing.rerun?.();
    expect(document.querySelector('#spa-h')?.textContent).toBe('Original');
    history.pushState(null, '', '/');
    onPricing.rerun?.();
    expect(document.querySelector('#spa-h')?.textContent).toBe('Home only');
    (window as unknown as { __cvlSwaps: typeof report }).__cvlSwaps.rerun?.();
    history.replaceState(null, '', '/');
  });

  it('exposures wait for the sender, and go out once per experiment per browser', () => {
    clearCookies();
    document.body.innerHTML = '<button id="exp-cta">Go</button>';
    const cfg = { swaps: { v: 1, items: [control('s-exp')], watch: [] } };
    const report = runSwaps(window as Window & typeof globalThis, cfg);
    const sent: unknown[] = [];
    report.flush?.((e) => sent.push(e));
    report.flush?.((e) => sent.push(e));
    expect(sent).toEqual([{ experiment: 'e-boot', arm: 'control', control: true, id: 's-exp' }]);
    // The next page of the same browser: exposed again on the page, not sent again.
    const again = runSwaps(window as Window & typeof globalThis, cfg);
    again.flush?.((e) => sent.push(e));
    expect(again.exposed).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// The artifact
// ---------------------------------------------------------------------------

describe('the built boot artifact', () => {
  let code: string;

  beforeAll(() => {
    buildSync({
      entryPoints: [BOOT_SRC],
      bundle: true,
      minify: true,
      format: 'iife',
      target: 'es2017',
      outfile: BOOT_DIST,
    });
    code = readFileSync(BOOT_DIST, 'utf8');
  });

  it('carries the config sentinel EXACTLY ONCE', () => {
    // The serve route does ONE string replace. A minifier that inlined the
    // literal at two use sites would leave the second as the raw sentinel — a
    // tag that tried to JSON.parse its own placeholder. Phase 8c added the
    // second reader, so this is the test that keeps the single read honest.
    expect(code.match(/__CVL_CONFIG__/g)).toHaveLength(1);
  });

  it('has no sender in it — the swap engine cannot change what is ingested', () => {
    // Not a promise, a property. There is no fetch, no beacon and no ingest
    // path in this artifact at all, so nothing added here can reach one.
    expect(code).not.toContain('sendBeacon');
    expect(code).not.toContain('/api/ingest');
  });

  it('carries the dom-mutator attribution into the MINIFIED file', () => {
    // §10c.6: attribution is the ONLY obligation across this whole stack. A
    // notice that lives only in a repository is a notice nobody shipped, so it
    // is a `/*!` comment in boot.ts and esbuild's default `legal-comments: eof`
    // carries it into the artifact a customer's browser downloads. This is the
    // test that fails if the banner, or that esbuild default, ever changes.
    expect(code).toContain('dom-mutator 0.7.0 (MIT)');
    expect(code).toContain('Jeremy Dorn');
  });

  it('stays inside the 10KB gzipped goal for the pre-paint file', () => {
    // MEASURED 2026-08-27: 610 -> 5,674 bytes gzipped when the swap engine
    // landed. Bundled individually and minified: dom-mutator 1,964 · the rule
    // engine with the shared channel ladder 2,138 · the licence banner 185 ·
    // the apply layer and the anti-flicker the rest.
    //
    // THIS IS THE FILE THAT HAS TO BE SYNCHRONOUS IN <head> for a swap to beat
    // the paint (tests/swap-flicker.test.ts measures why), so it is the one
    // artifact whose size is on a page's critical path. Worth stating in a
    // number rather than implying.
    expect(gzipSync(readFileSync(BOOT_DIST)).byteLength).toBeLessThan(10 * 1024);
  });
});

// ---------------------------------------------------------------------------
// Experiment arms — the half of D6 that runs in the visitor's browser
// ---------------------------------------------------------------------------

describe('an arm applies only to the visitors it was given', () => {
  // ITS OWN SELECTOR, and this is not fussiness. dom-mutator keeps a
  // MutationObserver per changed element and re-applies by SELECTOR, so an
  // unreverted swap from an earlier suite in this file reattaches itself the
  // moment a `#cta` reappears — these tests passed alone and failed in the file
  // for exactly that reason. `#arm-cta` is matched by nothing above.
  const EL = '#arm-cta';
  const armed = (arm: string, control = false) =>
    swap({ id: `s-${arm}`, el: EL, exp: { id: 'e-1', arm, split: [50, 50], control } });

  /** Two visitor ids that land in different arms of e-1, found by asking the
   *  same function the tag uses rather than by hoping. */
  const pick = (want: number): string => {
    for (let i = 0; i < 500; i += 1) {
      const id = `v-${i}`;
      if (armFor(id, 'e-1', [50, 50]) === want) return id;
    }
    throw new Error('no visitor found for that arm');
  };

  // EVERY APPLICATION IS REVERTED, because dom-mutator keeps a MutationObserver
  // alive per changed element: an unreverted swap from an earlier test reapplies
  // itself the moment this one rewrites innerHTML, and the DOM assertion below
  // then fails for a reason that has nothing to do with arms. The existing
  // suites clear head and body for the same reason.
  const reverts: Array<() => void> = [];
  beforeEach(() => {
    while (reverts.length) reverts.pop()?.();
    document.head.innerHTML = '';
    document.body.innerHTML = '<button id="arm-cta">Sign up</button>';
  });

  const apply = (planned: SwapPlan, visitorId: string) => {
    const out = applySwaps({ doc: document, plan: planned, ctx: ctxFor({ visitorId }) });
    reverts.push(out.revert);
    return out;
  };

  it('changes nothing for a visitor in the other arm', () => {
    const inControl = pick(0);
    const { report } = apply(plan(armed('v1')), inControl);
    expect(report.applied).toHaveLength(0);
    expect(report.skipped[0]?.why).toMatch(/another arm/);
    expect(document.querySelector(EL)?.textContent).toBe('Sign up');
  });

  it('applies the variant to a visitor in its arm', () => {
    const inVariant = pick(1);
    const { report } = apply(plan(armed('v1')), inVariant);
    expect(report.applied.map((a) => a.id)).toEqual(['s-v1']);
  });

  /* G1 (SPEED-SCALE-BUILD): the VARIANT arm is counted too. Only control
     visitors used to be recorded as exposed (swap.ts:303), so every result
     compared a counted control against an empty variant. */
  it('counts a variant visitor as exposed once the element is on the page', () => {
    const inVariant = pick(1);
    const { report } = apply(plan(armed('v1')), inVariant);
    expect(report.exposed).toEqual([{ experiment: 'e-1', arm: 'v1', control: false, id: 's-v1' }]);
  });

  /* G1: both arms are judged the same way — present when the page has it,
     whether it was already parsed or arrives later — so a head-loaded tag no
     longer counts a control visitor as "missed" just because the body had not
     been parsed yet when the engine ran. */
  it('counts a control visitor whose element is parsed AFTER the engine ran', async () => {
    document.body.innerHTML = '';
    const inControl = pick(0);
    const { report } = apply(plan(armed('control', true)), inControl);
    expect(report.exposed).toHaveLength(0);
    document.body.innerHTML = '<button id="arm-cta">Sign up</button>';
    await new Promise((r) => setTimeout(r, 0));
    expect(report.exposed).toEqual([{ experiment: 'e-1', arm: 'control', control: true, id: 's-control' }]);
    expect(report.missed).toHaveLength(0);
  });

  /* D6, AND THE WHOLE REASON A CONTROL ARM IS COMPILED AT ALL. The control
     visitor must be COUNTED — the element was there, they were eligible — and
     must see nothing change. Counting only the variant would compare people who
     definitely had the element against people who may not have. */
  it('counts a control visitor as exposed and changes nothing for them', () => {
    const inControl = pick(0);
    const { report } = apply(plan(armed('control', true)), inControl);
    expect(report.applied).toHaveLength(0);
    expect(document.querySelector(EL)?.textContent).toBe('Sign up');
    expect(report.exposed).toEqual([{ experiment: 'e-1', arm: 'control', control: true, id: 's-control' }]);
  });

  /* A control visitor whose page lacks the element is NOT in the denominator —
     they could not have been affected either way. It is counted separately, as
     a health signal: `missed` diverging between arms means the selector or the
     assignment is broken and the test is untrustworthy. */
  it('does not count a control visitor whose page lacks the element', () => {
    document.body.innerHTML = '<p>nothing here</p>';
    const inControl = pick(0);
    const out = applySwaps({
      doc: document,
      plan: plan(armed('control', true)),
      ctx: ctxFor({ visitorId: inControl }),
      setTimeoutFn: (fn) => fn(),
    });
    reverts.push(out.revert);
    expect(out.report.exposed).toHaveLength(0);
    expect(out.report.missed.map((m) => m.id)).toEqual(['s-control']);
  });

  /* NO ID, NO ARM. A first-ever pageview has neither cookie nor mirror.
     Assigning one would hand that person a different arm on their next page,
     polluting both arms with the same visitor. */
  it('leaves a visitor with no id out of the experiment entirely', () => {
    const { report } = apply(plan(armed('v1')), '');
    expect(report.applied).toHaveLength(0);
    expect(report.exposed).toHaveLength(0);
    expect(report.skipped[0]?.why).toMatch(/no visitor id/);
  });

  it('leaves a plain swap — no exp block — completely unaffected', () => {
    const { report } = apply(plan(swap({ el: EL })), '');
    expect(report.applied.map((a) => a.id)).toEqual(['s1']);
    expect(report.exposed).toHaveLength(0);
  });
});
