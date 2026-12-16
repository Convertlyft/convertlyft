// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { uniqueSelector } from '../src/picker-select';

/**
 * G7 (SPEED-SCALE-BUILD) — the point-and-click picker. The owner clicks the
 * element on their own page; this names it with a selector that matches it
 * and nothing else, preferring the steadiest handle the page offers.
 */

const pick = (css: string) => {
  const el = document.querySelector(css)!;
  const sel = uniqueSelector(el, document);
  expect(sel, css).not.toBeNull();
  expect(document.querySelectorAll(sel!)).toHaveLength(1);
  expect(document.querySelector(sel!)).toBe(el);
  return sel;
};

describe('naming the clicked element', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <header><nav><a href="/pricing" class="nav-link">Pricing</a><a href="/blog" class="nav-link">Blog</a></nav></header>
      <main>
        <h1 class="hero-title">Fix what stops people buying</h1>
        <button id="buy-now" class="btn">Buy now</button>
        <button data-testid="trial" class="btn css-1x2y3z">Start a trial</button>
        <section><p>One</p><p>Two <button class="btn">Inner</button></p></section>
        <div id="pricing-card"><span>A</span><span class="tag">B</span><span>C</span></div>
        <a class="cta" href="/signup">Sign up</a>
      </main>`;
  });

  it('uses a unique id first', () => {
    expect(pick('#buy-now')).toBe('#buy-now');
  });

  it('then a test id', () => {
    expect(pick('[data-testid="trial"]')).toBe('button[data-testid="trial"]');
  });

  it('then classes that are unique, skipping generated ones', () => {
    expect(pick('.hero-title')).toBe('h1.hero-title');
  });

  it('then a link address that appears once', () => {
    expect(pick('a.nav-link')).toBe('a[href="/pricing"]');
  });

  it('then a path from the nearest ancestor with an id', () => {
    expect(pick('#pricing-card span:nth-of-type(3)')).toBe('#pricing-card > span:nth-of-type(3)');
  });

  it('and finally a path from the body, never ambiguous', () => {
    const sel = pick('section button');
    expect(sel).toMatch(/nth-of-type/);
  });
});

describe('the picker on the page (picker.ts)', () => {
  it('opened by the room with ?cvl_pick, a click posts the pick to the opener, and the click does nothing else', async () => {
    history.replaceState(null, '', '/pricing?cvl_pick=1');
    document.body.innerHTML = '<a id="go" href="/signup">Start now</a>';
    const posted: unknown[][] = [];
    Object.defineProperty(window, 'opener', { value: { postMessage: (...a: unknown[]) => posted.push(a) }, configurable: true });
    await import('../src/picker');
    const link = document.querySelector('#go')!;
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(posted).toEqual([[{ type: 'cvl-pick', selector: '#go', text: 'Start now', path: '/pricing' }, location.origin]]);
    Object.defineProperty(window, 'opener', { value: null, configurable: true });
    vi.resetModules();
  });
});
