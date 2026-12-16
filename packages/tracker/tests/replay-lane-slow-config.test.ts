// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startReplayLane } from '../src/lanes';

/**
 * E2 on prod (2026-10-13): with the switch on the server, a site's snippet says nothing about
 * replay, so the tag asks /api/public/tracker-config. It waited 1.5 s and then gave up — and
 * giving up meant no recorder at all for that page. Measured from a real browser: the config
 * took 1.9–5.9 s (the tag itself took up to 5.8 s on the same connection), and 4 of 5 visits
 * were never recorded. The lane loads in the background and holds nothing up, so when the
 * server is the only switch it now waits for the answer.
 */
const CONFIG = { replay: { on: true, recorder: 'rec', visual: false, state: 'on', rate: 1 } };

function lane(attrs: Record<string, string> = {}) {
  const script = document.createElement('script');
  for (const [k, v] of Object.entries(attrs)) script.setAttribute(k, v);
  const store = new Map<string, string>();
  startReplayLane(
    { script, scriptOrigin: 'https://convertlyft.test', workspaceKey: 'pk_test', sessionId: () => 's-1', visitorId: 'v-1' },
    { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
  );
}
const loaded = () => [...document.head.querySelectorAll('script')].map((s) => s.getAttribute('src'));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.head.innerHTML = ''; });

describe('the replay lane waits for a slow server switch', () => {
  it('loads the recorder when the config answers after 4 s', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => setTimeout(() => resolve(new Response(JSON.stringify(CONFIG), { status: 200 })), 4000))));
    lane();
    await vi.advanceTimersByTimeAsync(4100);
    expect(loaded()).toContain('https://convertlyft.test/rec.js');
  });

  it('still gives up on a server that never answers', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    lane();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loaded()).toEqual([]);
  });
});
