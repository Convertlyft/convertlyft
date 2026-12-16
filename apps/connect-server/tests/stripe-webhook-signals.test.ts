import type http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetSignalThrottleForTesting,
  setCaptureSinkForTesting,
  type CapturedError,
} from '../../../packages/db/src/server-errors.ts';

/**
 * The spine, PR3: a webhook delivery we answered 401 / 500 / 503 is a failure
 * nobody saw — the outcome is RETURNED to Stripe, never thrown, so the 500
 * boundary in server.ts never fires. The route now captures each as a stable
 * class. The webhook handler is stubbed: this is about the route's mapping,
 * and `stripe-webhook.test.ts` already proves which deliveries get which status.
 */

const outcome = vi.hoisted(() => ({ value: { status: 200, body: {} as unknown } }));
vi.mock('../lib/stripe-webhook.ts', () => ({ handleStripeWebhook: async () => outcome.value }));

const { handleStripeRoute } = await import('../lib/stripe-routes.ts');

const captured: CapturedError[] = [];
beforeEach(() => {
  captured.length = 0;
  resetSignalThrottleForTesting();
  setCaptureSinkForTesting((record) => captured.push(record));
});
afterEach(() => {
  setCaptureSinkForTesting(null);
  resetSignalThrottleForTesting();
});

async function deliver(status: number, body: unknown, raw = '{"livemode":true}', stripe: { secretKey: string } | null = null): Promise<number> {
  outcome.value = { status, body };
  let answered = 0;
  const req = { method: 'POST', headers: { 'stripe-signature': 't=1,v1=x' } } as unknown as http.IncomingMessage;
  await handleStripeRoute(req, {} as http.ServerResponse, new URL('http://x/connect/billing/stripe/webhook'), {
    store: {} as never,
    stripe: stripe as never,
    readBody: async () => Buffer.from(raw),
    json: (_res, s) => { answered = s; },
  });
  await new Promise((r) => setTimeout(r, 0));
  return answered;
}

describe('a refused or failed Stripe delivery is captured, by class', () => {
  it.each([
    [401, { error: 'bad_signature' }, 'stripe.webhook.bad_signature.live'],
    [500, { error: 'not_applied', detail: 'Error: stripe webhook: 07e8943c-8b5b-4af4-80ef-9fd4c05e94f1 is not a workspace' }, 'stripe.webhook.not_applied.live'],
    [503, { error: 'stripe_not_configured' }, 'stripe.webhook.not_configured.live'],
  ])('%i → %s', async (status, body, signal) => {
    expect(await deliver(status, body, '{"livemode":true}', { secretKey: 'sk_live_x' })).toBe(status);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ service: 'connect', type: signal, context: { signal, status } });
    // The detail names a workspace and a database message: it never leaves in the record.
    expect(JSON.stringify(captured[0])).not.toContain('07e8943c');
  });

  // Spine PR4 (2026-10-16): live failures page on the first hit (one is a paying customer without
  // credits); the sandbox still points at prod and retries refused test events, which must never page.
  it.each([
    ['{"livemode":false}'],
    ['not json'],
    ['{}'],
  ])('test mode, or a body that does not say live (%s), is a warning: kept out of pages and Sentry', async (raw) => {
    await deliver(500, { error: 'not_applied' }, raw);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ type: 'stripe.webhook.not_applied.test', context: { signal: 'stripe.webhook.not_applied.test', level: 'warning' } });
  });

  // CVL-400 row 28: an event of the other mode is acknowledged (200) and dropped; it is still counted.
  it('a mode-mismatched event on a TEST deployment is a counted warning, though it answers 200', async () => {
    expect(await deliver(200, { ok: true, ignored: 'checkout.session.completed', reason: 'mode_mismatch' }, '{"livemode":true}', { secretKey: 'sk_test_x' })).toBe(200);
    expect(captured[0]).toMatchObject({ type: 'stripe.webhook.mode_mismatch.test', context: { level: 'warning' } });
  });

  it('a mode-mismatched event on a LIVE deployment pages: no warning level, the stripe_key_mode rule matches', async () => {
    await deliver(200, { ok: true, ignored: 'checkout.session.completed', reason: 'mode_mismatch' }, '{"livemode":false}', { secretKey: 'sk_live_x' });
    expect(captured[0]).toMatchObject({ type: 'stripe.webhook.mode_mismatch.live' });
    expect(captured[0]?.context?.level).toBeUndefined();
  });

  // CVL-400 row 16: a refused body is unverified, so its "livemode" never picks the class — the deployment's key does.
  it('a bad signature is classed by the deployment key, not the body it carries', async () => {
    await deliver(401, { error: 'bad_signature' }, '{"livemode":true}', { secretKey: 'sk_test_x' });
    await deliver(401, { error: 'bad_signature' }, '{"livemode":false}', { secretKey: 'sk_live_x' });
    expect(captured.map((c) => c.type)).toEqual(['stripe.webhook.bad_signature.test', 'stripe.webhook.bad_signature.live']);
    expect(captured[1]?.context?.level).toBeUndefined();
  });

  it('no key at all: a body saying live is still classed test (a warning), never a page', async () => {
    await deliver(503, { error: 'stripe_not_configured' }, '{"livemode":true}', null);
    expect(captured[0]).toMatchObject({ type: 'stripe.webhook.not_configured.test', context: { level: 'warning' } });
  });

  it('live mode is not a warning', async () => {
    await deliver(500, { error: 'not_applied' });
    expect(captured[0]?.context?.level).toBeUndefined();
  });

  it('a 200 (applied, duplicate, ignored) and a 400 are not failures', async () => {
    await deliver(200, { ok: true, duplicate: true });
    await deliver(400, { error: 'invalid body' });
    expect(captured).toEqual([]);
  });
});
