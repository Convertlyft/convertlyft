/**
 * H13 (SPEED-SCALE-BUILD): run work AFTER the response is sent, so an answer
 * takes the same time whatever the work turned out to be (signup must not tell
 * a known address from a new one by how long it took).
 *
 * On Vercel the platform's request context carries `waitUntil` (what
 * `@vercel/functions` reads under the same symbol): the function stays alive
 * until the work settles, after the response has gone. Anywhere without one
 * (local runs, tests) the work is awaited inline — same result, no timing
 * promise. ponytail: reads the platform symbol directly rather than adding
 * `@vercel/functions` as a dependency for one call; add the package if Vercel
 * ever moves the symbol. (CVL-612 P-04: its `waitUntil` is
 * `getContext().waitUntil?.(promise)` over this same symbol, and does nothing
 * when the symbol is absent, so it would prove no more than this does.)
 *
 * CVL-612 P-04: ON VERCEL WITH NO CONTEXT the equal-time answer is lost (the
 * work is awaited, so a known address answers slower), and that is said once
 * per process as an alarm rather than assumed away.
 */

import { captureAndSend } from '@convertlyft/db/server-errors';

type Runner = (work: Promise<unknown>) => void;

const g = globalThis as Record<string | symbol, unknown>;
const TEST_KEY = '__cvlAfterResponseForTesting__';
const ALARMED_KEY = '__cvlAfterResponseInlineAlarmed__';

/** Test seam: capture the deferred work instead of running it after a response. `null` also forgets the alarm. */
export function setAfterResponseForTesting(runner: Runner | null): void {
  if (runner) g[TEST_KEY] = runner;
  else delete g[TEST_KEY];
  delete g[ALARMED_KEY];
}

function platformWaitUntil(): Runner | null {
  const context = (g[Symbol.for('@vercel/request-context')] as { get?: () => { waitUntil?: Runner } } | undefined)?.get?.();
  return typeof context?.waitUntil === 'function' ? context.waitUntil.bind(context) : null;
}

/** Start `work` now; answer without waiting for it where the platform allows. */
export async function afterResponse(work: () => Promise<unknown>): Promise<void> {
  const runner = (g[TEST_KEY] as Runner | undefined) ?? platformWaitUntil();
  if (!runner && process.env.VERCEL === '1' && !g[ALARMED_KEY]) {
    g[ALARMED_KEY] = true;
    // Not awaited: the alarm must not add its own wait to the answer (captureAndSend records before its first await).
    void captureAndSend('web', new Error('after-response work ran inline on Vercel: no request-context waitUntil, so answers wait on it'), { lane: 'after_response' });
  }
  const running = work().catch((error) => console.error('after-response work failed:', error));
  if (runner) runner(running);
  else await running;
}
