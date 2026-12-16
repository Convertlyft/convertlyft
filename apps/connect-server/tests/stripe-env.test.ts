import { describe, expect, it, vi } from 'vitest';
import { setCaptureSinkForTesting } from '../../../packages/db/src/server-errors.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import {
  StripeLiveKeyError,
  assertNoLiveStripeKey,
  canTakePayment,
  stripeEnv,
} from '../lib/stripe-env.ts';

/**
 * THE LIVE-KEY GUARD — the one test in this repository whose failure would mean
 * a build could move a customer's real money.
 *
 * The owner supplied a Stripe TEST account on 2026-08-27. This build is
 * sandbox-only and that is enforced rather than remembered: a live key stops
 * the process, and it stops it at CONSTRUCTION, before a socket is listened on.
 * The last block below proves that by building a real server.
 *
 * NO KEY-SHAPED STRING IN THIS FILE IS A REAL KEY. Every value is a literal
 * prefix followed by obvious filler, and the assertions are about prefixes.
 * The guard's own error message names the VARIABLE and never the value, which
 * is asserted here too — a guard that prints the key it refused has published
 * it to every log the crash reaches.
 *
 * PAID LAUNCH (2026-10-14): PAID_PLANS_OPEN ships true, so the default position
 * now ACCEPTS live keys. The guard itself is unchanged and is still proven here
 * in its closed position, injected (false), so a revert of the flip lands on a
 * guard that is already known to stop the process.
 */

const FAKE_LIVE_SECRET = 'sk_live_NOT_A_REAL_KEY_0000';
const FAKE_LIVE_PUBLISHABLE = 'pk_live_NOT_A_REAL_KEY_0000';
const FAKE_LIVE_RESTRICTED = 'rk_live_NOT_A_REAL_KEY_0000';
const FAKE_TEST_SECRET = 'sk_test_0000000000000000';
const FAKE_TEST_PUBLISHABLE = 'pk_test_0000000000000000';
const FAKE_WEBHOOK = 'whsec_0000000000000000';

describe('assertNoLiveStripeKey', () => {
  it('throws on a live SECRET key, naming the variable and never the value', () => {
    let thrown: unknown;
    try {
      assertNoLiveStripeKey({ CVL_STRIPE_SECRET_KEY: FAKE_LIVE_SECRET }, false);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(StripeLiveKeyError);
    const message = String((thrown as Error).message);
    expect(message).toContain('CVL_STRIPE_SECRET_KEY');
    expect(message).toContain('sk_live_');
    // THE WHOLE VALUE MUST NOT BE IN THE MESSAGE. The prefix is what makes the
    // refusal readable; the rest is the secret.
    expect(message).not.toContain(FAKE_LIVE_SECRET);
  });

  it('throws on a live PUBLISHABLE key', () => {
    expect(() => assertNoLiveStripeKey({ CVL_STRIPE_PUBLISHABLE_KEY: FAKE_LIVE_PUBLISHABLE }, false)).toThrow(
      StripeLiveKeyError,
    );
  });

  it('throws on a live RESTRICTED key — it moves real money too', () => {
    expect(() => assertNoLiveStripeKey({ CVL_STRIPE_SECRET_KEY: FAKE_LIVE_RESTRICTED }, false)).toThrow(
      StripeLiveKeyError,
    );
  });

  it('throws on a live key under a name this code does not read', () => {
    // The scan is over NAMES matching /STRIPE/, not over the three constants
    // the resolver happens to read. A live key pasted under a deploy
    // environment's own spelling is the same accident.
    expect(() => assertNoLiveStripeKey({ STRIPE_SECRET_KEY: FAKE_LIVE_SECRET }, false)).toThrow(
      StripeLiveKeyError,
    );
    expect(() => assertNoLiveStripeKey({ MY_STRIPE_KEY_BACKUP: FAKE_LIVE_SECRET }, false)).toThrow(
      StripeLiveKeyError,
    );
  });

  it('ignores a live-looking prefix under a name that has nothing to do with Stripe', () => {
    // The net is as wide as it can be WITHOUT firing on an unrelated
    // credential. A value that merely starts `sk_live_` under some other
    // vendor's variable is not this guard's business, and a guard that refuses
    // to boot over one is a guard somebody removes.
    expect(() => assertNoLiveStripeKey({ SOME_OTHER_VENDOR_KEY: FAKE_LIVE_SECRET }, false)).not.toThrow();
  });

  it('passes a test key, and passes an env with no Stripe variable at all', () => {
    expect(() => assertNoLiveStripeKey({ CVL_STRIPE_SECRET_KEY: FAKE_TEST_SECRET })).not.toThrow();
    expect(() => assertNoLiveStripeKey({})).not.toThrow();
  });
});

describe('stripeEnv', () => {
  it('reads a test key, its publishable twin and a webhook secret', () => {
    const env = stripeEnv({
      CVL_STRIPE_SECRET_KEY: FAKE_TEST_SECRET,
      CVL_STRIPE_PUBLISHABLE_KEY: FAKE_TEST_PUBLISHABLE,
      CVL_STRIPE_WEBHOOK_SECRET: FAKE_WEBHOOK,
    });
    expect(env?.secretKey).toBe(FAKE_TEST_SECRET);
    expect(env?.publishableKey).toBe(FAKE_TEST_PUBLISHABLE);
    expect(env?.webhookSecret).toBe(FAKE_WEBHOOK);
  });

  it('answers null when nothing is configured — absence is a normal state', () => {
    expect(stripeEnv({})).toBeNull();
  });

  it('answers null for a secret that is not a test key, rather than trying it', () => {
    // A truncated or wrong-shaped paste becomes "payment is not configured"
    // here, not a 401 from Stripe at the moment somebody presses to pay.
    expect(stripeEnv({ CVL_STRIPE_SECRET_KEY: 'not-a-key' })).toBeNull();
  });

  it('refuses a webhook secret that is not a whsec_, rather than signing with it', () => {
    const env = stripeEnv({
      CVL_STRIPE_SECRET_KEY: FAKE_TEST_SECRET,
      CVL_STRIPE_WEBHOOK_SECRET: 'pasted-the-wrong-thing',
    });
    // Not a hard failure — a wrong paste means the webhook is unconfigured and
    // refuses every delivery, which is the fail-closed answer.
    expect(env?.webhookSecret).toBeNull();
  });

  it('throws on a live key even when everything else is right (switch closed)', () => {
    expect(() =>
      stripeEnv({
        CVL_STRIPE_SECRET_KEY: FAKE_LIVE_SECRET,
        CVL_STRIPE_WEBHOOK_SECRET: FAKE_WEBHOOK,
      }, false),
    ).toThrow(StripeLiveKeyError);
  });
});

describe('canTakePayment — both halves or neither', () => {
  const withSecret = stripeEnv({ CVL_STRIPE_SECRET_KEY: FAKE_TEST_SECRET });
  const withBoth = stripeEnv({
    CVL_STRIPE_SECRET_KEY: FAKE_TEST_SECRET,
    CVL_STRIPE_WEBHOOK_SECRET: FAKE_WEBHOOK,
  });

  it('is FALSE with a key and no webhook secret — a payment that cannot come back', () => {
    // This is the state the owner's machine is in as of 2026-08-27. A key alone
    // opens a payment page and collects a card, and nothing would ever grant
    // the credits. Charging somebody and giving them nothing is worse than not
    // offering the button.
    expect(withSecret).not.toBeNull();
    expect(canTakePayment(withSecret)).toBe(false);
  });

  it('is FALSE with nothing configured', () => {
    expect(canTakePayment(null)).toBe(false);
  });

  it('is TRUE only when both exist', () => {
    expect(canTakePayment(withBoth)).toBe(true);
  });
});

describe('the guard refuses to BOOT, not merely to answer', () => {
  /** Nothing in this block reaches the database — construction throws first. */
  const noStore = {} as unknown as PgDriver;

  it('createConnectServer throws on a live key before it listens on anything (switch closed)', () => {
    expect(() =>
      createConnectServer({
        env: { SUPABASE_JWT_SECRET: 'x', CVL_STRIPE_SECRET_KEY: FAKE_LIVE_SECRET },
        store: noStore,
        paidPlansOpen: false,
      }),
    ).toThrow(StripeLiveKeyError);
  });

  it('with the switch open (the shipped default), the same server boots on a live key', async () => {
    const server = createConnectServer({
      env: { SUPABASE_JWT_SECRET: 'x', CVL_STRIPE_SECRET_KEY: FAKE_LIVE_SECRET },
      store: noStore,
    });
    expect(server).toBeDefined();
    await new Promise((resolve) => server.close(resolve));
  });

  // CVL-400 row 28: once paid plans are open, production on a sandbox key would drop every live payment.
  // Fail safe, not fail closed: a throw here would take every /connect/* route down with payments.
  it('production on a TEST key while paid plans are open: payments off (null), the server still boots; preview follows its own key', async () => {
    expect(stripeEnv({ VERCEL_ENV: 'production', CVL_STRIPE_SECRET_KEY: FAKE_TEST_SECRET }, true)).toBeNull();
    expect(stripeEnv({ VERCEL_ENV: 'preview', CVL_STRIPE_SECRET_KEY: FAKE_TEST_SECRET }, true)?.secretKey).toBe(FAKE_TEST_SECRET);
    expect(stripeEnv({ VERCEL_ENV: 'production', CVL_STRIPE_SECRET_KEY: FAKE_LIVE_SECRET }, true)?.secretKey).toBe(FAKE_LIVE_SECRET);
    // It pages, and keeps saying so while it holds (the rule window is 15 min).
    const said: string[] = [];
    setCaptureSinkForTesting((r) => said.push(r.type));
    vi.useFakeTimers();
    try {
      const prod = createConnectServer({ env: { SUPABASE_JWT_SECRET: 'x', VERCEL_ENV: 'production', CVL_STRIPE_SECRET_KEY: FAKE_TEST_SECRET }, store: noStore, paidPlansOpen: true });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(said.filter((t) => t === 'stripe.test_key_in_production').length).toBeGreaterThanOrEqual(3);
      prod.close();
    } finally {
      vi.useRealTimers();
      setCaptureSinkForTesting(null);
    }
    const preview = createConnectServer({ env: { SUPABASE_JWT_SECRET: 'x', VERCEL_ENV: 'preview', CVL_STRIPE_SECRET_KEY: FAKE_TEST_SECRET }, store: noStore, paidPlansOpen: true });
    await new Promise((resolve) => preview.close(resolve));
  });

  it('and builds normally with a test key', async () => {
    const server = createConnectServer({
      env: { SUPABASE_JWT_SECRET: 'x', CVL_STRIPE_SECRET_KEY: FAKE_TEST_SECRET },
      store: noStore,
    });
    expect(server).toBeDefined();
    await new Promise((resolve) => server.close(resolve));
  });
});

/**
 * STEP 5 — THE PHASE SWITCH IS ONE CONSTANT. While paid plans are closed the
 * build is sandbox-only; once open, the same code runs on the live keys the
 * switch gate names, and a test key still works on staging. Both positions
 * are pinned here through the parameter, so flipping PAID_PLANS_OPEN changes
 * the keys accepted and nothing else.
 */
describe('live keys once paid plans are open', () => {
  const live = { CVL_STRIPE_SECRET_KEY: 'sk_live_0000000000000000', CVL_STRIPE_PUBLISHABLE_KEY: 'pk_live_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: 'whsec_x' };

  it('closed: a live key throws, exactly as today', () => {
    expect(() => stripeEnv(live, false)).toThrow(/LIVE Stripe key/);
  });

  it('open: the live secret, the live publishable key and the webhook secret are read', () => {
    const env = stripeEnv(live, true);
    expect(env).toEqual({ secretKey: live.CVL_STRIPE_SECRET_KEY, publishableKey: live.CVL_STRIPE_PUBLISHABLE_KEY, webhookSecret: 'whsec_x' });
  });

  it('open: a test key still works, and a key that is neither is still null', () => {
    expect(stripeEnv({ CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000' }, true)?.secretKey).toBe('sk_test_0000000000000000');
    expect(stripeEnv({ CVL_STRIPE_SECRET_KEY: 'rk_live_0000000000000000' }, true)).toBeNull();
    expect(stripeEnv({ CVL_STRIPE_SECRET_KEY: 'not-a-key' }, true)).toBeNull();
  });

  it('the default position is the one switch in paid-plans.ts', async () => {
    const { PAID_PLANS_OPEN } = await import('../../../packages/db/src/paid-plans.ts');
    if (PAID_PLANS_OPEN) expect(stripeEnv(live)?.secretKey).toBe(live.CVL_STRIPE_SECRET_KEY);
    else expect(() => stripeEnv(live)).toThrow(/LIVE Stripe key/);
  });
});
