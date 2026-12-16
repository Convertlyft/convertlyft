import type { EnvMap } from './config.ts';
import { PAID_PLANS_OPEN } from '../../../packages/db/src/paid-plans.ts';

/**
 * THE LIVE-KEY GUARD, and the resolution of the Stripe credentials behind it.
 *
 * WHY THIS FILE EXISTS BEFORE ANY OF THE PAYMENT CODE DOES. The owner supplied
 * a Stripe TEST account on 2026-08-27 and asked for checkout. A test key can
 * only ever move test money; a live key moves a customer's. There is exactly
 * one line between those two facts and it is a five-character prefix, so the
 * line is drawn HERE, once, and the whole service refuses to start on the wrong
 * side of it.
 *
 * IT REFUSES TO BOOT, IT DOES NOT WARN — while paid plans are closed. `createConnectServer`
 * calls `stripeEnv` while it is assembling, so a live key throws before a socket is
 * ever listened on. A warning would be read once and then scrolled past; a
 * process that will not start cannot be.
 *
 * ONCE PAID PLANS ARE OPEN (CVL-400 row 28), the opposite accident — a TEST key in
 * production — does not stop the boot: it would take every /connect/* route down
 * with payments. `stripeEnv` answers null (payments off, 503) and the service
 * pages on `stripe.test_key_in_production` until the live key is set.
 *
 * IT SCANS EVERY STRIPE-SHAPED NAME, not the three we happen to read. A live
 * key pasted under `STRIPE_SECRET_KEY`, or under a name invented next month, is
 * the same accident as one pasted under `CVL_STRIPE_SECRET_KEY` — and the
 * variable this file reads today is not the only variable a deploy environment
 * has. The scan is over names matching /STRIPE/, which is the widest net that
 * cannot produce a false positive on an unrelated credential.
 *
 * NO VALUE IS EVER IN THE ERROR. The message names the VARIABLE and the prefix
 * it began with. A guard that prints the key it refused has published it to
 * every log the crash reaches, which is the accident it was written to prevent.
 *
 * FAIL-CLOSED ON ABSENCE, the posture every other credential in this service
 * keeps: no secret key means `null`, which means the checkout routes answer a
 * typed 503 and nothing pretends to be able to take money. Absence is a normal
 * state. A live key is not, and that is why one returns and the other throws.
 */

/**
 * WHETHER THIS BUILD CAN HONESTLY OFFER A BUTTON THAT TAKES MONEY.
 *
 * BOTH HALVES OR NEITHER, and this is the most important line in the payment
 * work. The secret key alone opens a Checkout page and collects a card. The
 * WEBHOOK SECRET is what lets the completed payment come back and become
 * credits. With the first and not the second, pressing "Buy" charges somebody
 * and grants them nothing, and the ledger — which is the product's answer to
 * "how do I know what it did" — would have no row for a payment that really
 * happened.
 *
 * So the checkout route refuses, and the Billing room says payment is not
 * connected, until both exist. As of 2026-08-27 the second does not: the owner
 * has supplied `CVL_STRIPE_SECRET_KEY` and `CVL_STRIPE_PUBLISHABLE_KEY` but no
 * endpoint has been created in the Stripe dashboard, which is what mints a
 * `whsec_`. `docs/blocking.md` records exactly that.
 */
export function canTakePayment(stripe: StripeEnv | null): stripe is StripeEnv {
  return stripe !== null && stripe.webhookSecret !== null;
}

/** Refused outright. `rk_live_` is a restricted live key and moves real money too. */
const LIVE_PREFIXES = ['sk_live_', 'pk_live_', 'rk_live_'] as const;

/** What a usable key must start with, so a truncated or pasted-wrong value is
 *  caught here rather than as a 401 from Stripe at the moment of a purchase. */
const TEST_SECRET = 'sk_test_';
const TEST_PUBLISHABLE = 'pk_test_';
/** Accepted only once paid plans are open (the phase switch, step 5). */
const LIVE_SECRET = 'sk_live_';
const LIVE_PUBLISHABLE = 'pk_live_';

export class StripeLiveKeyError extends Error {
  constructor(name: string, prefix: string) {
    super(
      `refusing to start: ${name} holds a LIVE Stripe key (it begins ${prefix}). ` +
        'This build is sandbox-only — supply a test key, or remove the variable.',
    );
    this.name = 'StripeLiveKeyError';
  }
}

export interface StripeEnv {
  /** `sk_test_…`. The only credential the server actually needs. */
  readonly secretKey: string;
  /** `pk_test_…`, or null. Hosted Checkout redirects to a URL Stripe returns,
   *  so nothing in this product needs the publishable key today. Read and
   *  guarded anyway, because a live one is still a live one. */
  readonly publishableKey: string | null;
  /**
   * `whsec_…`, or null when nobody has created the endpoint in the Stripe
   * dashboard yet.
   *
   * NULL MEANS THE WEBHOOK REFUSES EVERY DELIVERY, and that is the only safe
   * reading. A webhook that accepted unsigned payloads whenever its secret was
   * missing would let anyone who found the URL post themselves credits — an
   * open door that looks shut, which is the exact wording
   * `github-webhook.ts` uses about the same hazard.
   */
  readonly webhookSecret: string | null;
}

/**
 * Every variable whose NAME mentions Stripe, checked against the live prefixes.
 *
 * Exported so the guard can be tested on an env map that has nothing else in
 * it, and so a future reader can see that the check is over names rather than
 * over the three constants below.
 */
export function assertNoLiveStripeKey(env: EnvMap, paidPlansOpen: boolean = PAID_PLANS_OPEN): void {
  // STEP 5 (pricing spec §8): the phase switch is ONE constant. While paid
  // plans are closed this build is sandbox-only and a live key refuses to
  // boot; the day the owner flips PAID_PLANS_OPEN, the same deployment runs
  // on the live keys (the switch gate lists them) and a test key still works
  // on staging. The flag is a parameter so both positions are testable.
  if (paidPlansOpen) return;
  for (const [name, value] of Object.entries(env)) {
    if (!/STRIPE/i.test(name) || typeof value !== 'string') continue;
    const trimmed = value.trim();
    for (const prefix of LIVE_PREFIXES) {
      if (trimmed.startsWith(prefix)) throw new StripeLiveKeyError(name, prefix);
    }
  }
}

let testKeyLogged = false;

/** CVL-400 row 28: production holding a sandbox secret once paid plans are open. */
export function testKeyInProduction(env: EnvMap, paidPlansOpen: boolean = PAID_PLANS_OPEN): boolean {
  return paidPlansOpen && env.VERCEL_ENV === 'production' && env.CVL_STRIPE_SECRET_KEY?.trim().startsWith(TEST_SECRET) === true;
}

/**
 * The Stripe credentials, or `null` when payment is not configured — or, once paid
 * plans are open, when production holds a test key (CVL-400 row 28).
 *
 * THROWS on a live key while paid plans are closed — see
 * `assertNoLiveStripeKey`. Returns `null` when the secret key is absent or is
 * not a key this phase accepts (test only while closed; test or live once
 * open), because both are "we cannot take money", and the surfaces already
 * know how to say that: the Billing room has carried a `payment.connected`
 * flag since Phase 6 and says plainly what is not built when it is false.
 */
export function stripeEnv(env: EnvMap, paidPlansOpen: boolean = PAID_PLANS_OPEN): StripeEnv | null {
  assertNoLiveStripeKey(env, paidPlansOpen);

  const secretKey = env.CVL_STRIPE_SECRET_KEY?.trim();
  // CVL-400 row 28: once money is real, production takes payments on the live key or not at all — a
  // sandbox key there would ignore every live payment (stripe-webhook.ts drops events of the other
  // mode). Payments only: null answers 503 payment_not_configured, and the rest of /connect/* (the
  // Google, GitHub, Shopify connects) keeps working. server.ts pages on it. Preview and staging
  // deployments follow whichever key they are given.
  if (testKeyInProduction(env, paidPlansOpen)) {
    if (!testKeyLogged) console.error('[stripe] production holds a TEST Stripe key (sk_test_) while paid plans are open: payments are off until the live key is set');
    testKeyLogged = true;
    return null;
  }
  const secretOk = secretKey?.startsWith(TEST_SECRET) || (paidPlansOpen && secretKey?.startsWith(LIVE_SECRET));
  if (!secretKey || !secretOk) return null;

  const publishable = env.CVL_STRIPE_PUBLISHABLE_KEY?.trim();
  const publishableOk = publishable?.startsWith(TEST_PUBLISHABLE) || (paidPlansOpen && publishable?.startsWith(LIVE_PUBLISHABLE));
  const webhookSecret = env.CVL_STRIPE_WEBHOOK_SECRET?.trim();

  return {
    secretKey,
    publishableKey: publishable && publishableOk ? publishable : null,
    // `whsec_` is the only shape Stripe issues. Anything else is a paste
    // accident, and treating it as a secret would mean every real delivery
    // failed its signature check with no explanation.
    webhookSecret: webhookSecret?.startsWith('whsec_') ? webhookSecret : null,
  };
}
