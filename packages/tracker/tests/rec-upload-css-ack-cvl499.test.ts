// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-499 S4 (part a): /api/replay/rec now answers a stored upload with `css:<hashes>`, the sheets the tag may name
 * next time. The /rec.js already on sites (clarity upload.ts response) acts only on an END or UPGRADE line, so it must
 * keep recording after a `css:` answer, and still stop on END. Measured on the real bundle, as rec-upload-backoff.
 */
const w = window as unknown as Record<string, unknown>;
const realTimeout = setTimeout; // taken before a test fakes the timers
afterEach(async () => {
  (w.__cvlRec as ((m: string) => void) | undefined)?.('stop');
  await vi.advanceTimersByTimeAsync(1_000);
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

/**
 * CVL-575: real time only, no fake time passing, until every upload sent so far is answered and its answer read
 * (upload.ts applies an answer right after `await res.text()`), and nothing new has left for 250 ms. The recorder's
 * first burst is two uploads, compressed on real time: counted from the first alone, a loaded runner saw the second
 * leave after the count, 2 "after END" (job 128306534166).
 */
async function settled(sent: () => number, read: () => number): Promise<void> {
  let quiet = 0;
  let last = sent();
  for (let t = 0; t < 10_000 && quiet < 50; t += 5) {
    await new Promise((r) => realTimeout(r, 5));
    const n = sent();
    quiet = n === last && read() === n ? quiet + 1 : 0;
    last = n;
  }
}

async function uploadsAfterAnswer(answer: string): Promise<number> {
  vi.useFakeTimers();
  const calls: unknown[] = [];
  let read = 0;
  vi.stubGlobal('fetch', vi.fn((_u: string, init: RequestInit) => {
    calls.push(init.body);
    const res = new Response(answer, { status: 200 });
    const text = res.text.bind(res);
    res.text = () => text().then((t) => { read += 1; return t; });
    return Promise.resolve(res);
  }));
  const p = document.createElement('p');
  p.textContent = 'gold rings';
  document.body.appendChild(p);
  (0, eval)(recBundle(8_388_608));
  (w.__cvlRecStart as (c: unknown) => void)({
    upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1', decision: new Promise<string>(() => {}),
  });
  await until(() => calls.length > 0);
  await settled(() => calls.length, () => read);
  // Never counted from a moment the answer is not yet applied: "0 after END" would then hold without testing END.
  expect(read, 'every answer so far is read before the count starts').toBe(calls.length);
  const first = calls.length;
  // Bugs Lead (#2341 review): the settle above folds into `first` whatever left before the count, so a send after END
  // that is answered would hide there. The first burst is two uploads (1 in the first test of this file, 2 here; held at
  // 2 with every request 50 ms and 200 ms late), and no fake time passes while settling, so a third is a send after END.
  if (answer === 'END') expect(first, 'the first burst is two uploads; more is a send after END').toBeLessThanOrEqual(2);
  for (let i = 0; i < 5; i++) {
    const q = document.createElement('p');
    q.textContent = `more ${i}`;
    document.body.appendChild(q);
    await vi.advanceTimersByTimeAsync(10_000);
  }
  // And the uploads those 50 s started, which compress on real time too, are all counted before the answer is given.
  await settled(() => calls.length, () => read);
  return calls.length - first;
}

describe('/rec.js before S4 part b and a `css:` answer', () => {
  it('keeps recording after `css:<hashes>`', async () => {
    expect(await uploadsAfterAnswer(`css:${'a'.repeat(64)},${'b'.repeat(64)}`)).toBeGreaterThan(0);
  }, 30_000);

  it('still stops on END (the control)', async () => {
    expect(await uploadsAfterAnswer('END')).toBe(0);
  }, 30_000);
});
