import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { StripeEnv } from './stripe-env.ts';
import { timingSafeEqual } from 'node:crypto';
import { handleStripeWebhook } from './stripe-webhook.ts';
import { refillMonthlyCredits } from './billing-refill.ts';
import { JOB as BILLING_SWEEP_JOB, runBillingSweep } from './billing-sweep.ts';
import { recordJobRun } from '../../../packages/db/src/job-runs.ts';
import { captureSignal, captureSignalThrottled } from '../../../packages/db/src/server-errors.ts';

/** server.ts's SERVICE, for the records this route captures itself. */
const SERVICE = 'connect';

/** Whether a delivery's body says live mode. Read for the signal's class only, never trusted for anything else. */
function liveMode(raw: Buffer): boolean {
  try {
    return (JSON.parse(raw.toString('utf8')) as { livemode?: unknown })?.livemode === true;
  } catch {
    return false;
  }
}

/**
 * The one route STRIPE ITSELF calls.
 *
 * WHY IT IS ITS OWN FILE, AND WHY IT SITS OUTSIDE THE ROLE GATE. Every other
 * route on this service resolves `(user, workspace) -> role` from the
 * `__Host-cvl_account` cookie. This one cannot: the caller is api.stripe.com, which
 * has no session with us and cannot be made to have one. So it carries its own
 * gate instead — the HMAC Stripe computes over the RAW body, checked in
 * `stripe-webhook.ts` together with the timestamp Stripe signed beside it.
 *
 * That is the same boundary `github-routes.ts` draws and it is load-bearing in
 * both directions: mounting this below the gate breaks the integration, and
 * mounting an owner-gated handler up here opens a hole. NOTHING HERE MAY GAIN A
 * ROLE CHECK, and nothing owner-gated may be moved into this file.
 *
 * THE BODY IS READ AS BYTES, NOT AS JSON. `readJson` re-serializes, and a
 * re-serialized body is a different byte string, so the signature would never
 * verify. The cap is the server's own reader passed in, so this file and
 * `server.ts` cannot disagree about it.
 *
 * IT ANSWERS 503 UNTIL A WEBHOOK SECRET EXISTS. As of 2026-08-27 there is no
 * `CVL_STRIPE_WEBHOOK_SECRET` — the owner has supplied a Stripe test secret and
 * publishable key but has not yet created the endpoint in the Stripe dashboard,
 * which is what mints one. Until then this route is real, mounted, and refuses
 * every delivery. It has been proven against locally-signed payloads and has
 * never seen a real Stripe delivery; `docs/blocking.md` says so in those words.
 */

/** A Stripe event is a JSON payload, not a form post. One megabyte, matching
 *  `MAX_WEBHOOK_BODY` in `github-routes.ts` for the same reason. */
export const MAX_STRIPE_BODY = 1024 * 1024;

export interface StripeRouteDeps {
  store: PgDriver;
  stripe: StripeEnv | null;
  /** The server's own capped body reader, passed in rather than
   *  re-implemented, so both files cannot disagree about the cap. */
  readBody: (req: http.IncomingMessage, cap: number) => Promise<Buffer | null>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  /** `CRON_SECRET` — the bearer Vercel's scheduler sends. Null = the refill door is shut. */
  cronSecret?: string | null;
  /** The billing sweep's Stripe calls (tests capture them). */
  fetchImpl?: typeof fetch;
  /** The one switch (paid-plans.ts): the sweep charges and ends nothing while it is false. */
  paidPlansOpen?: boolean;
}

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function handleStripeRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: StripeRouteDeps,
): Promise<boolean> {
  /**
   * THE REFILL DOOR. Vercel's scheduler calls it once a day with
   * `Authorization: Bearer $CRON_SECRET`; nothing else has that string. It is
   * mounted here, above the role gate, for the same reason the webhook is: the
   * caller is a machine with no session. Without the secret configured the
   * door does not exist — 401, not a grant.
   */
  if (url.pathname === '/connect/billing/refill' && (req.method ?? 'GET') === 'GET') {
    const secret = deps.cronSecret?.trim() ?? '';
    const header = (req.headers.authorization as string | undefined) ?? '';
    if (secret === '' || !sameSecret(header, `Bearer ${secret}`)) {
      deps.json(res, 401, { error: 'unauthenticated' });
      return true;
    }
    // A8: one job_runs marker per pass (the job registry, packages/db/src/job-registry.mjs).
    let outcome: Awaited<ReturnType<typeof refillMonthlyCredits>>;
    try {
      outcome = await refillMonthlyCredits(deps.store);
    } catch (error) {
      await recordJobRun(deps.store, {
        job: 'billing-refill', outcome: 'failed', detail: String((error as Error)?.message ?? error).slice(0, 2000),
      }).catch(() => {});
      throw error;
    }
    await recordJobRun(deps.store, {
      job: 'billing-refill', outcome: outcome.failed > 0 ? 'failed' : 'ok', counts: { ...outcome },
      detail: outcome.failed > 0 ? `${outcome.failed} account(s) failed to refill` : null,
    }).catch((error: unknown) => console.error('[billing-refill] run marker not recorded:', String(error).slice(0, 200)));
    deps.json(res, 200, { ok: true, ...outcome });
    return true;
  }
  // THE BILLING SWEEP (spec step 5): dunning past the grace (auto top-up was removed,
  // CVL-388 S30). The same bearer door as the refill; a job_runs row every run,
  // so cron-health sees it like every other job.
  if (url.pathname === '/connect/billing/sweep' && (req.method ?? 'GET') === 'GET') {
    const secret = deps.cronSecret?.trim() ?? '';
    const header = (req.headers.authorization as string | undefined) ?? '';
    if (secret === '' || !sameSecret(header, `Bearer ${secret}`)) {
      deps.json(res, 401, { error: 'unauthenticated' });
      return true;
    }
    let outcome: Awaited<ReturnType<typeof runBillingSweep>> | null = null;
    let crashed: string | null = null;
    try {
      outcome = await runBillingSweep({
        store: deps.store, stripe: deps.stripe, fetchImpl: deps.fetchImpl ?? fetch, paidPlansOpen: deps.paidPlansOpen, log: (line) => console.error(line),
      });
    } catch (error) {
      crashed = String(error).slice(0, 300);
    }
    // A declined card is the owner's, not a failed job; a refused Stripe call or an unposted charge is ours.
    // CVL-400 row 28: subscriptions due to end while payments are off (no usable key) are not ended — a failed run, not an ok one.
    const failed = crashed !== null || (outcome !== null && (outcome.dunning.failed > 0 || (deps.stripe === null && deps.paidPlansOpen === true && outcome.dunning.due > 0)));
    // `recordJobRun` types the full driver but uses `exec` only; this service's
    // driver has no `close` (the server owns the pool), the same gap
    // `workspace-plan.ts`'s PlanWriteStore exists for.
    await recordJobRun(deps.store as unknown as Parameters<typeof recordJobRun>[0], {
      job: BILLING_SWEEP_JOB,
      outcome: failed ? 'failed' : 'ok',
      counts: { ...(outcome ?? {}) },
      detail: crashed,
    }).catch((error: unknown) => console.error(`${BILLING_SWEEP_JOB}: could not record the run: ${String(error).slice(0, 200)}`));
    if (crashed !== null) {
      deps.json(res, 500, { error: 'sweep_failed', detail: crashed });
      return true;
    }
    deps.json(res, 200, { ok: true, ...outcome });
    return true;
  }
  if (url.pathname !== '/connect/billing/stripe/webhook' || (req.method ?? 'GET') !== 'POST') {
    return false;
  }

  const raw = await deps.readBody(req, MAX_STRIPE_BODY);
  if (raw === null) {
    deps.json(res, 400, { error: 'invalid body' });
    return true;
  }

  const outcome = await handleStripeWebhook({
    store: deps.store,
    stripe: deps.stripe,
    raw: raw.toString('utf8'),
    signature: (req.headers['stripe-signature'] as string) ?? null,
    fetchImpl: deps.fetchImpl ?? fetch,
  });
  // The spine, PR3: these outcomes are RETURNED, not thrown, so server.ts's 500
  // boundary never saw them. The class only — the 500's detail can name a workspace.
  // Spine PR4: the mode is in the class. A live not_applied pages on its first hit, a live bad signature at 3 in 15 min (CVL-400; ops-alerts-checks.ts);
  // test mode (the sandbox still points here) is a warning and reaches only the daily summary. A body
  // that does not say `"livemode": true` is test: an unsigned POST cannot buy a page by omission.
  const mode = liveMode(raw) ? 'live' : 'test';
  if ((outcome.body as { reason?: unknown }).reason === 'mode_mismatch') {
    // CVL-400 row 28: a signed event of the other mode, acknowledged and dropped. Named by the KEY's mode:
    // on a live deployment it may be a live payment lost, so it pages (ops-alerts-checks stripe_key_mode);
    // on a test one it is a warning. Throttled: a misrouted endpoint sends many.
    const keyMode = deps.stripe?.secretKey.startsWith('sk_live_') ? 'live' : 'test';
    captureSignalThrottled(SERVICE, `stripe.webhook.mode_mismatch.${keyMode}`, { status: 200 }, keyMode === 'test' ? { warning: true } : {});
  } else if (outcome.status === 500) {
    // A 500 comes after the signature check: the body's mode is Stripe's word.
    await captureSignal(SERVICE, `stripe.webhook.not_applied.${mode}`, { status: 500 }, mode === 'test' ? { warning: true } : {});
  } else if (outcome.status === 401 || outcome.status === 503) {
    // Anyone can POST a bad signature, and Stripe retries a 503: throttled. CVL-400: a refused body is
    // unverified and never picks the class — the deployment KEY does. No key at all: 'test' (a warning).
    // A LIVE key with no whsec_ (503) is .live on purpose: every real live payment is being refused, and
    // stripe_key_mode pages on it (an anonymous POST can only page while that misconfiguration holds).
    const unverified = deps.stripe?.secretKey.startsWith('sk_live_') ? 'live' : 'test';
    const signal = outcome.status === 401 ? 'stripe.webhook.bad_signature' : 'stripe.webhook.not_configured';
    captureSignalThrottled(SERVICE, `${signal}.${unverified}`, { status: outcome.status }, unverified === 'test' ? { warning: true } : {});
  }
  deps.json(res, outcome.status, outcome.body);
  return true;
}
