// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * CVL-156 S10a — the pointer capture bundle, driven for real.
 *
 * Every earlier assertion about this lane was made on the SERVER side or on the
 * built file's text (`toContain('pointermove')`, which passes for any file
 * mentioning the word). That left the thing the criteria actually promise —
 * what leaves the page — unverified: the masking claim proved the server's
 * column projection, not the payload, and a client that started sending page
 * text would have passed.
 *
 * So this file evals the BUILT artifact, stubs the two transports, and asserts
 * against the captured request bodies. `startHeatmap` runs; nothing here is a
 * claim about source.
 */

const SRC = resolve(process.cwd(), 'packages/tracker/src/heatmap.ts');
const DIST = resolve(process.cwd(), 'packages/tracker/dist/heatmap.js');

let bundle: string;

beforeAll(() => {
  buildSync({
    entryPoints: [SRC],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'es2017',
    outfile: DIST,
  });
  bundle = readFileSync(DIST, 'utf8');
});

type StartHeatmap = (cfg: {
  endpoint: string;
  workspaceKey: string;
  sessionId: () => string;
  sampleRate: number;
  visitorId: string;
}) => () => void;

let beacon: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;
let stop: (() => void) | null = null;

/** Every body the bundle uploaded, by either transport, parsed. */
async function uploaded(): Promise<Array<{ workspace_key: string; points: Array<Record<string, unknown>> }>> {
  const out: Array<{ workspace_key: string; points: Array<Record<string, unknown>> }> = [];
  for (const call of beacon.mock.calls) {
    out.push(JSON.parse(await (call[1] as Blob).text()));
  }
  for (const call of fetchMock.mock.calls) {
    const init = call[1] as RequestInit | undefined;
    if (init && typeof init.body === 'string') out.push(JSON.parse(init.body));
  }
  return out;
}

function allPoints(bodies: Array<{ points: Array<Record<string, unknown>> }>): Array<Record<string, unknown>> {
  return bodies.flatMap((b) => b.points);
}

function start(over: Partial<Parameters<StartHeatmap>[0]> = {}): () => void {
  (0, eval)(bundle);
  const fn = (globalThis as unknown as { __cvlHeatmap: StartHeatmap }).__cvlHeatmap;
  return fn({
    endpoint: 'https://cvl.test/api/heatmap/ingest',
    workspaceKey: 'pk_test',
    sessionId: () => 'sess-1',
    sampleRate: 1,
    visitorId: 'visitor-1',
    ...over,
  });
}

/** One throttled sample: the bundle ignores moves closer together than 200ms. */
function move(x: number, y: number, target?: Element): void {
  vi.advanceTimersByTime(250);
  const e = new Event('pointermove', { bubbles: true }) as Event & {
    clientX: number; clientY: number; target: unknown;
  };
  Object.defineProperty(e, 'clientX', { value: x });
  Object.defineProperty(e, 'clientY', { value: y });
  Object.defineProperty(e, 'target', { value: target ?? document.body });
  window.dispatchEvent(e);
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '';
  beacon = vi.fn(() => true);
  fetchMock = vi.fn(() => Promise.resolve({ ok: true } as Response));
  Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
  Object.defineProperty(navigator, 'userAgent', {
    value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36',
    configurable: true,
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
});

afterEach(() => {
  if (stop) stop();
  stop = null;
  vi.useRealTimers();
  delete (globalThis as unknown as { __cvlHeatmap?: unknown }).__cvlHeatmap;
});

describe('pointer bundle — sampling is the gate, and it is sticky', () => {
  it('rate 0 captures nothing at all', async () => {
    stop = start({ sampleRate: 0 });
    for (let i = 0; i < 10; i++) move(10 + i, 20);
    vi.advanceTimersByTime(10_000);
    expect(await uploaded()).toEqual([]);
  });

  it('rate 1 captures', async () => {
    stop = start({ sampleRate: 1 });
    move(10, 20);
    vi.advanceTimersByTime(10_000);
    expect(allPoints(await uploaded())).toHaveLength(1);
  });

  it('CVL-462 D31: no point is sent from a skipped page, however the visitor got there; the next page is', async () => {
    history.replaceState({}, '', '/products/cuff');
    stop = start({ skip: (p: string) => p.startsWith('/account/') } as Partial<Parameters<StartHeatmap>[0]>);
    move(10, 20);
    history.pushState({}, '', '/account/orders/991182');
    move(30, 40);
    move(31, 41);
    history.pushState({}, '', '/cart');
    move(50, 60);
    vi.advanceTimersByTime(10_000);
    const paths = allPoints(await uploaded()).map((p) => p.path);
    expect(paths).toEqual(['/products/cuff', '/cart']);
  });

  it('the same visitor gets the same verdict every time — sampling is sticky, not a per-page coin flip', () => {
    (0, eval)(bundle);
    const fn = (globalThis as unknown as { __cvlHeatmap: StartHeatmap }).__cvlHeatmap;
    // A per-page flip would produce half-recorded sessions that read as capture
    // failures, so the verdict has to be a function of the visitor alone.
    for (const visitor of ['v-a', 'v-b', 'v-c', 'v-d', 'v-e']) {
      const verdicts = new Set<boolean>();
      for (let run = 0; run < 5; run++) {
        beacon.mockClear();
        fetchMock.mockClear();
        const s = fn({
          endpoint: 'https://cvl.test/api/heatmap/ingest',
          workspaceKey: 'pk_test',
          sessionId: () => 'sess-1',
          sampleRate: 0.5,
          visitorId: visitor,
        });
        move(10, 20);
        vi.advanceTimersByTime(10_000);
        verdicts.add(beacon.mock.calls.length + fetchMock.mock.calls.length > 0);
        s();
      }
      expect(verdicts.size, `${visitor} flipped between runs`).toBe(1);
    }
  });

  it('an unsampled visitor registers no listener — it costs the page nothing', () => {
    const before = beacon.mock.calls.length;
    stop = start({ sampleRate: 0 });
    for (let i = 0; i < 50; i++) move(i, i);
    vi.advanceTimersByTime(30_000);
    expect(beacon.mock.calls.length).toBe(before);
  });
});

describe('pointer bundle — the flush contract', () => {
  it('holds points until the buffer threshold, then posts them in one batch', async () => {
    stop = start();
    for (let i = 0; i < 49; i++) move(i, i);
    // Under the threshold and before the idle timer: nothing has left yet.
    expect(await uploaded()).toEqual([]);
    move(50, 50);
    const bodies = await uploaded();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.points).toHaveLength(50);
    expect(bodies[0]!.workspace_key).toBe('pk_test');
  });

  it('a partial buffer leaves once the pointer stops, not on a fixed clock', async () => {
    stop = start();
    move(10, 20);
    move(11, 21);
    expect(await uploaded()).toEqual([]);
    // Still moving: the inactivity timer keeps restarting, so nothing is sent
    // even though far more than the idle window has elapsed.
    for (let i = 0; i < 10; i++) move(20 + i, 30);
    expect(await uploaded()).toEqual([]);
    // Movement stops — now it flushes.
    vi.advanceTimersByTime(5_000);
    expect(allPoints(await uploaded())).toHaveLength(12);
  });

  it('pagehide flushes through sendBeacon, not fetch — a closing tab cannot await a promise', async () => {
    stop = start();
    move(10, 20);
    expect(beacon.mock.calls).toHaveLength(0);
    window.dispatchEvent(new Event('pagehide'));
    expect(beacon.mock.calls).toHaveLength(1);
    expect(allPoints(await uploaded())).toHaveLength(1);
  });
});

describe('pointer bundle — what actually leaves the page', () => {
  it('sends coordinates, viewport and a structural chain — never page text or an input value', async () => {
    document.body.innerHTML =
      '<div id="hero" class="cta wide">SECRET VISIBLE COPY<input id="mail" value="SECRET TYPED VALUE"></div>';
    const input = document.getElementById('mail')!;
    stop = start();
    move(500, 400, input);
    vi.advanceTimersByTime(6_000);

    const bodies = await uploaded();
    const raw = JSON.stringify(bodies);
    // The claim the criteria actually make is about the UPLOAD, so it is
    // asserted there rather than on what the server chose to store.
    expect(raw).not.toContain('SECRET');
    expect(raw).not.toContain('VISIBLE COPY');
    expect(raw).not.toContain('TYPED VALUE');

    const point = allPoints(bodies)[0]!;
    expect(point.x_pct).toBeCloseTo(50, 5);
    expect(point.y_pct).toBeCloseTo(50, 5);
    expect(point.viewport_w).toBe(1000);
    expect(point.viewport_h).toBe(800);
    expect(point.session_id).toBe('sess-1');
    expect(point.device).toBe('desktop');
    // Structural identity only: tag, id, first class — no text node anywhere.
    expect(point.element_chain).toContain('input#mail');
    expect(point.element_chain).toContain('div#hero.cta');
    for (const banned of ['text', 'value', 'innerHTML', 'label']) {
      expect(Object.keys(point)).not.toContain(banned);
    }
  });

  it('coordinates outside the viewport are clamped into 0..100, never sent out of range', async () => {
    stop = start();
    move(-50, 5000);
    vi.advanceTimersByTime(6_000);
    const point = allPoints(await uploaded())[0]!;
    expect(point.x_pct).toBe(0);
    expect(point.y_pct).toBe(100);
  });

  it('a scrolled sample carries its FULL-PAGE position, not just the viewport one', async () => {
    // 4000px document, window scrolled 1600px down, pointer 400px into the
    // viewport → page position (1600+400)/4000 = 50%.
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      value: 4000,
      configurable: true,
    });
    Object.defineProperty(window, 'scrollY', { value: 1600, configurable: true });
    stop = start();
    move(500, 400);
    vi.advanceTimersByTime(6_000);
    const point = allPoints(await uploaded())[0]!;
    expect(point.y_pct).toBeCloseTo(50, 5); // viewport pair unchanged
    expect(point.page_y_pct).toBeCloseTo(50, 5);
    expect(point.doc_h).toBe(4000);
  });

  it('a short page (doc == viewport, no scroll) reports page position equal to viewport position', async () => {
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      value: 800,
      configurable: true,
    });
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    stop = start();
    move(500, 200);
    vi.advanceTimersByTime(6_000);
    const point = allPoints(await uploaded())[0]!;
    expect(point.page_y_pct).toBeCloseTo(25, 5);
    expect(point.doc_h).toBe(800);
  });
});

describe('pointer bundle — the page key matches the visit’s (F10)', () => {
  it('a hash-router route is part of the key, the way pageviews key it; its query is not', async () => {
    history.replaceState(null, '', '/app#/settings/billing?tab=2');
    stop = start();
    move(500, 400);
    vi.advanceTimersByTime(6_000);
    expect(allPoints(await uploaded())[0]!.path).toBe('/app#/settings/billing');
    history.replaceState(null, '', '/');
  });

  it('a plain #anchor is not a route', async () => {
    history.replaceState(null, '', '/pricing#faq');
    stop = start();
    move(500, 400);
    vi.advanceTimersByTime(6_000);
    expect(allPoints(await uploaded())[0]!.path).toBe('/pricing');
    history.replaceState(null, '', '/');
  });
});

describe('pointer bundle — a target that is not an element', () => {
  it('does not throw, and does not lose every subsequent move', async () => {
    stop = start();
    // Synthetic move with no element target at all — the listener used to throw
    // here, which on a real page silently kills capture for the rest of the load.
    const bare = new Event('pointermove', { bubbles: true });
    Object.defineProperty(bare, 'clientX', { value: 100 });
    Object.defineProperty(bare, 'clientY', { value: 100 });
    Object.defineProperty(bare, 'target', { value: window });
    vi.advanceTimersByTime(250);
    expect(() => window.dispatchEvent(bare)).not.toThrow();

    move(200, 200);
    vi.advanceTimersByTime(6_000);
    const points = allPoints(await uploaded());
    expect(points.length).toBe(2);
    expect(points[0]!.element_chain).toBeNull();
  });
});

describe('pointer bundle — the client-side cap', () => {
  it('stops capturing for the rest of the session once the cap is reached', async () => {
    stop = start();
    // Drive past the 2000-point cap.
    for (let i = 0; i < 2_100; i++) move(i % 900, (i * 7) % 700);
    vi.advanceTimersByTime(10_000);

    const total = allPoints(await uploaded()).length;
    expect(total).toBe(2_000);

    // And the listener is gone — a further move produces no new point at all,
    // so past the cap this visitor costs the page nothing.
    beacon.mockClear();
    fetchMock.mockClear();
    move(1, 1);
    vi.advanceTimersByTime(10_000);
    expect(allPoints(await uploaded())).toEqual([]);
  });
});

// BUG-19 / BUG-23 — elementText honours the documented mask attribute and the
// contenteditable typed-text boundary, matching the main tag's text().
import { elementText as et19 } from '../src/heatmap';
import { describe as d19, expect as e19, it as i19 } from 'vitest';

d19('elementText masking (BUG-19 / BUG-23)', () => {
  i19('returns null for an element inside [data-cvl-mask]', () => {
    document.body.innerHTML = '<div data-cvl-mask><button id="b">Hi Jane Doe</button></div>';
    e19(et19(document.getElementById('b'))).toBeNull();
  });
  i19('returns null for contenteditable content', () => {
    document.body.innerHTML = '<div contenteditable="true" id="ed">typed</div>';
    const el = document.getElementById('ed')!;
    Object.defineProperty(el, 'isContentEditable', { value: true, configurable: true });
    e19(et19(el)).toBeNull();
  });
  i19('still reads ordinary page copy', () => {
    document.body.innerHTML = '<button id="ok">Add to cart</button>';
    e19(et19(document.getElementById('ok'))).toBe('Add to cart');
  });
});

// CVL-400 TRK-023, row 4 review 2: a container's label is built from the text nodes
// replay would ship, so a hover over the box that holds a masked, no-capture or
// editable block reads the rest of the box — never that block, and never the box's
// whole label refused because one such block sits somewhere inside.
d19('elementText never reads an off-limits descendant (CVL-400 TRK-023)', () => {
  const cases: Array<[string, string, string]> = [
    ['data-cvl-mask', '<div id="box"><h2>Account</h2><span data-cvl-mask>Jane Doe</span></div>', 'Jane'],
    ['data-cvl-no-capture', '<div id="box"><h2>Account</h2><div data-cvl-no-capture>IBAN AE07 0331</div></div>', 'IBAN'],
    ['contenteditable', '<div id="box"><h2>Account</h2><div contenteditable="true">my private draft</div></div>', 'draft'],
    ['textarea', '<div id="box"><h2>Account</h2><textarea>default secret text</textarea></div>', 'secret'],
    ['select', '<div id="box"><h2>Account</h2><select><option>Jane</option></select></div>', 'Jane'],
  ];
  for (const [what, html, secret] of cases) {
    i19(`a container holding ${what} reads the rest of its copy`, () => {
      document.body.innerHTML = html;
      // happy-dom does not implement isContentEditable; a real browser does.
      const ed = document.querySelector('[contenteditable]');
      if (ed) Object.defineProperty(ed, 'isContentEditable', { value: true, configurable: true });
      const label = et19(document.getElementById('box'));
      e19(label).toBe('Account');
      e19(label).not.toContain(secret);
    });
  }
  i19('a container of plain copy still reads', () => {
    document.body.innerHTML = '<div id="box"><h2>Summer sale</h2><p>20% off</p></div>';
    e19(et19(document.getElementById('box'))).toBe('Summer sale20% off');
  });
  i19('body and main holding a nested input and a masked span label the other text (row 4 review 2)', () => {
    document.body.innerHTML =
      '<main id="m"><h1>Summer sale</h1><label>Email <input value="jane@example.com"></label>' +
      '<p>Hi <span data-cvl-mask>Jane Doe</span>, 20% off</p></main>';
    for (const target of [document.body, document.getElementById('m')!]) {
      const label = et19(target);
      e19(label).toBe('Summer saleEmail Hi , 20% off');
      e19(label).not.toContain('Jane');
    }
  });
  i19('an explicit unmask inside a masked block still reads, as in replay', () => {
    document.body.innerHTML = '<div id="box"><h2>Account</h2><div data-cvl-mask>Jane Doe <b data-cvl-unmask>Edit</b></div></div>';
    e19(et19(document.getElementById('box'))).toBe('AccountEdit');
  });
});

// CVL-400 row 4 review: elementText follows replay's nearest-marker rule (textOffLimits),
// in both directions, and unmask never reopens typed text.
d19('elementText: the nearest mask/unmask marker wins, like replay (CVL-400)', () => {
  i19('an explicit unmask inside a mask reads (customer opt-in)', () => {
    document.body.innerHTML = '<div data-cvl-mask><div data-cvl-unmask><button id="b">Add to cart</button></div></div>';
    e19(et19(document.getElementById('b'))).toBe('Add to cart');
  });
  i19('a mask inside an unmask stays masked', () => {
    document.body.innerHTML = '<div data-cvl-unmask><div data-cvl-mask><button id="b">Hi Jane Doe</button></div></div>';
    e19(et19(document.getElementById('b'))).toBeNull();
  });
  i19('an unmasked box holding a masked descendant reads only its unmasked copy', () => {
    document.body.innerHTML = '<div data-cvl-mask><div data-cvl-unmask id="box"><h2>Account</h2><span data-cvl-mask>Jane Doe</span></div></div>';
    e19(et19(document.getElementById('box'))).toBe('Account');
  });
  const typed: Array<[string, string]> = [
    ['no-capture', '<div data-cvl-no-capture><div data-cvl-unmask><b id="t">IBAN AE07</b></div></div>'],
    ['textarea', '<div data-cvl-unmask id="t"><textarea>secret draft</textarea></div>'],
    ['select', '<div data-cvl-unmask id="t"><select><option>Jane</option></select></div>'],
    ['contenteditable', '<div data-cvl-unmask id="t"><div contenteditable="true">my draft</div></div>'],
  ];
  for (const [what, html] of typed) {
    i19(`unmask never reopens ${what}`, () => {
      document.body.innerHTML = html;
      const ed = document.querySelector('[contenteditable]');
      if (ed) Object.defineProperty(ed, 'isContentEditable', { value: true, configurable: true });
      e19(et19(document.getElementById('t'))).toBeNull();
    });
  }
});

// CVL-400 row 4 review 3: the label is visual mode's text exactly (scrubText, no
// script/style/noscript/template text), built under a node budget.
d19('elementText matches visual mode and stays bounded (CVL-400 review 3)', () => {
  i19('scrubs an email and a phone, like visual mode', () => {
    document.body.innerHTML = '<div id="box"><p>Hi jane.doe@example.com</p><p>call +44 7700 900123</p></div>';
    const label = et19(document.getElementById('box'))!;
    e19(label).not.toContain('jane.doe@example.com');
    e19(label).not.toContain('7700 900123');
    e19(label).toContain('Hi ▢');
  });
  i19('skips script, style, noscript and template text', () => {
    document.body.innerHTML = '<button id="b">Buy<script>var k=1</script><style>.x{}</style><noscript>no js</noscript><template>tpl</template></button>';
    e19(et19(document.getElementById('b'))).toBe('Buy');
  });
  i19('stops after its node budget on a huge tree, returning the first text', () => {
    document.body.innerHTML = '<div id="box"><span>Buy now</span>' + '<i></i>'.repeat(3000) + '<b>late tail</b></div>';
    const t0 = performance.now();
    const label = et19(document.getElementById('box'));
    e19(performance.now() - t0).toBeLessThan(2000);
    // Review 5: a tripped node budget cuts back to the last space (the last word may be partial).
    e19(label).toBe('Buy');
  });
});

// CVL-400 row 4 review 4: scrubText runs on the JOINED label, so PII split across elements is caught.
d19('elementText scrubs the joined label (CVL-400 review 4)', () => {
  i19('an email split across spans ships as its shape', () => {
    document.body.innerHTML = '<div id="box"><span>jane</span>@<span>x.com</span> and <b>+44 7700</b> <b>900123</b></div>';
    const label = et19(document.getElementById('box'))!;
    e19(label).not.toContain('jane@x.com');
    e19(label).not.toContain('7700 900123');
    e19(label).toContain(' and ');
  });
});

// CVL-400 row 4 review 7 #7: the label gets key/value handling in scrubText (redact() did not fit the
// heatmap budget), a bare Bearer/Basic credential and zero-width-split keys. (The label collapses
// whitespace first, so a tab-broken phone was already caught.)
d19('elementText masks key values and credentials (CVL-400 review 7)', () => {
  i19('password=#x, token: "x", Bearer x and a ZWSP-split key ship as their shape', () => {
    document.body.innerHTML = '<div id="box">a password=#hunter1 b token: "hunter2" c Bearer hunter3x9 d pass\u200bword=hunter4</div>';
    const label = et19(document.getElementById('box'))!;
    for (const s of ['hunter1', 'hunter2', 'hunter3', 'hunter4']) e19(label).not.toContain(s);
    e19(label).toContain('a password=#');
  });
  // Review 7 follow-up: pricing copy after Bearer/Basic stays; a credential-shaped token goes.
  // #1413 fidelity follow-up: credential-shaped needs a digit or "=", so "Basic WordPress" stays too.
  i19('Basic Plan / Basic WordPress / Bearer of news stay, Bearer abc123def456 and Basic dXNlcjpwYXNzMQ== go', () => {
    document.body.innerHTML = '<div id="box">Basic Plan, Basic plan, Basic WordPress, Bearer of news</div>';
    e19(et19(document.getElementById('box'))).toBe('Basic Plan, Basic plan, Basic WordPress, Bearer of news');
    document.body.innerHTML = '<div id="box">Bearer abc123def456 and Basic dXNlcjpwYXNzMQ==</div>';
    e19(et19(document.getElementById('box'))).toBe('Bearer ▢12 and Basic ▢16');
  });
  // #1413 fidelity follow-up: a label's page/visit counter after "session" (up to 3 digits) stays; a
  // 4+ digit code or PIN, a long number and any sessionid value still go.
  i19('session: 3 pages stays, session: 123456, session=12345678 and sessionid=123 go', () => {
    document.body.innerHTML = '<div id="box">session: 3 pages, session: 123456, session=12345678, sessionid=123</div>';
    e19(et19(document.getElementById('box'))).toBe('session: 3 pages, session: ▢6, session=▢8, sessionid=▢3');
  });
  // #1413 fidelity follow-up: U+200D (ZWJ) between emoji stays, so a joined emoji is not split; U+200B goes.
  i19('a ZWJ emoji keeps its joiner, a ZWSP is stripped', () => {
    document.body.innerHTML = '<div id="box">team \u{1F468}\u200d\u{1F469}\u200d\u{1F467} a\u200bb</div>';
    e19(et19(document.getElementById('box'))).toBe('team \u{1F468}\u200d\u{1F469}\u200d\u{1F467} ab');
  });
  // #1473 review: a joiner touching ASCII cannot split a key, a card or a phone (each was red on 7d969c717).
  i19('a ZWJ/ZWNJ-split key, card and phone are still masked', () => {
    document.body.innerHTML = '<div id="box">a pass\u200dword=hunter2x b card 4111\u200d1111\u200d1111\u200d1111 c call 555\u200c123\u200d4567 d</div>';
    const label = et19(document.getElementById('box'))!;
    for (const s of ['hunter2x', '4111', '1111', '555', '4567']) e19(label).not.toContain(s);
    e19(label).toBe('a password=▢8 b card ▢16 c call ▢10 d');
  });
  // #1473 review: one huge text node is cut before scrubText, and its half-read last word never ships.
  i19('a huge text node is cut before the scrub; its cut word is dropped', () => {
    document.body.innerHTML = '<div id="box"></div>';
    document.getElementById('box')!.textContent = ' '.repeat(995) + 'pay 4111111111111111';
    e19(et19(document.getElementById('box'))).toBe('pay');
  });
  // #1473 review: a digit-free bare Bearer token of 16+ chars is masked.
  i19('Bearer abcdefghijklmnopqrst is masked', () => {
    document.body.innerHTML = '<div id="box">retry Bearer abcdefghijklmnopqrst now</div>';
    e19(et19(document.getElementById('box'))).toBe('retry Bearer ▢20 now');
  });
});

// CVL-400 row 4 review 6: the TEXT_MAX stop tripping between "jane" and "@x.com" cuts back to the last
// space BEFORE scrubText too, so the half-read local part never ships.
d19('elementText cuts a TEXT_MAX-tripped label at its last space (CVL-400 review 6)', () => {
  i19('a local part read just past the cap ships nothing of itself', () => {
    document.body.innerHTML = '<div id="box"><span>' + 'Mail me at '.repeat(7) + 'jane</span>@<span>x.com</span></div>';
    const label = et19(document.getElementById('box'));
    e19(label).not.toContain('jan');
    e19(label).toBe('Mail me at '.repeat(7).trim());
  });
});

// CVL-400 row 4 review 5: a node budget tripping between "jane@" and "x.com" cuts the label back to its
// last space BEFORE scrubText, so the half-read address never ships.
d19('elementText cuts a budget-tripped label at its last space (CVL-400 review 5)', () => {
  i19('a half-read email ships nothing of its local part', () => {
    document.body.innerHTML = '<div id="box"><span>Mail jane</span>@' + '<i></i>'.repeat(2100) + 'x.com</div>';
    const label = et19(document.getElementById('box'));
    e19(label).toBe('Mail');
  });
});
