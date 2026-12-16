import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetSignalThrottleForTesting, setCaptureSinkForTesting, type CapturedError } from '../../db/src/server-errors';
import { pinnedFetchWith } from '../src/pinned-fetch';
import { navigationVerdict } from '../src/ssrf-guard';

/**
 * Spine PR4: a fetch refused for an internal address is a security signal (ssrf.refused, a
 * warning; 5 in 15 min pages). Counted where the decision is made — the friendly verdict, and the
 * socket's own lookup for the rebinding case — never with the host in it (R21: no domains).
 */

const captured: CapturedError[] = [];
beforeEach(() => {
  captured.length = 0;
  resetSignalThrottleForTesting();
  setCaptureSinkForTesting((r) => captured.push(r));
});
afterEach(() => {
  setCaptureSinkForTesting(null);
  resetSignalThrottleForTesting();
});
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('ssrf.refused', () => {
  it('a private literal and a name that resolves private are counted, without the host', async () => {
    expect((await navigationVerdict('http://127.0.0.1/x')).allow).toBe(false);
    resetSignalThrottleForTesting();
    expect((await navigationVerdict('https://shop.example/x', async () => ['10.0.0.5'])).allow).toBe(false);
    await settle();
    expect(captured.map((c) => [c.type, c.context?.level])).toEqual([['ssrf.refused', 'warning'], ['ssrf.refused', 'warning']]);
    expect(JSON.stringify(captured)).not.toMatch(/shop\.example|10\.0\.0\.5|127\.0\.0\.1/);
  });

  it('the rebinding case, refused at the socket, is counted too', async () => {
    const fetchIt = pinnedFetchWith({ resolve: (_h, _o, cb) => cb(null, [{ address: '169.254.169.254', family: 4 }]) });
    await expect(fetchIt('http://rebind.example/')).rejects.toThrow();
    await settle();
    expect(captured.map((c) => c.type)).toEqual(['ssrf.refused']);
  });

  it('THE CONTROL: a public answer and a name that does not resolve are not counted', async () => {
    expect((await navigationVerdict('https://shop.example/x', async () => ['93.184.216.34'])).allow).toBe(true);
    expect((await navigationVerdict('https://nowhere.example/x', async () => { throw new Error('ENOTFOUND'); })).allow).toBe(false);
    await settle();
    expect(captured).toEqual([]);
  });
});
