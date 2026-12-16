import { describe, expect, it } from 'vitest';
import { askClosed } from '../lib/jev';
import type { VendorCallFacts } from '../../../packages/db/src/vendor-calls.ts';

/**
 * CVL-388 S4: every Jev answer keeps its confidence. The vendor_calls row each call already
 * writes carries {answer, confidence, probabilities} in `meta`, so a floor can be calibrated
 * later without asking again (Appendix A, S4: no new table). Both clients: connect-server's
 * and apps/web's.
 */
// A plain `.mjs` has no declaration file; loaded untyped, as the repo's other tests do.
const { askClosed: askClosedWeb }: { askClosed: typeof askClosed } = await import('../../web/seo-jev.mjs' as string);
const ENV = { TYPESAFE_API_KEY: 'test-key-not-a-real-one' };
const reply = (choice: string, confidence: unknown, probabilities: unknown): typeof fetch =>
  (async () => new Response(
    JSON.stringify({ model: 'jev-1.13.0', answers: { q: { choice, confidence, probabilities } }, usage: { input_tokens: 10, output_tokens: 1 } }),
    { status: 200 },
  )) as unknown as typeof fetch;

const CLIENTS = [
  ['connect-server', askClosed],
  ['apps/web', askClosedWeb],
] as const;

describe.each(CLIENTS)('%s askClosed', (_name, ask) => {
  it('writes the answer, confidence and probabilities into the call row', async () => {
    const calls: VendorCallFacts[] = [];
    const got = await ask('q', 's', ['yes', 'no'], { env: ENV, fetchImpl: reply('yes', 0.91, { yes: 0.93, no: 0.07 }), onCall: (c: VendorCallFacts) => calls.push(c) });
    expect(got).toBe('yes');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.meta).toEqual({ answer: 'yes', confidence: 0.91, probabilities: { yes: 0.93, no: 0.07 } });
  });

  it('a reply outside the set is stored as no answer, with what the vendor said', async () => {
    const calls: VendorCallFacts[] = [];
    expect(await ask('q', 's', ['yes', 'no'], { env: ENV, fetchImpl: reply('maybe', 0.4, null), onCall: (c: VendorCallFacts) => calls.push(c) })).toBeNull();
    expect(calls[0]!.meta).toEqual({ answer: null, confidence: 0.4, probabilities: null });
  });
});
