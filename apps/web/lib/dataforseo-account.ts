import { vendorUrl } from './vendor-endpoints';
import { asRetryable } from './dataforseo-client';
import { VendorThrottleSaturated } from '../seo-client.mjs';
import {
  dataForSeoAccount as accountViaThrottle,
  dataForSeoPriceMap as priceMapViaThrottle,
  serpTaskPostUsdPerPage as serpPerPage,
} from '../seo-client.mjs';

/**
 * THE FREE PRE-FLIGHT — `GET /appendix/user_data` — as the typed half of ONE
 * client (S34).
 *
 * This file used to hold its own fetch against that endpoint, which made it
 * the third unthrottled vendor call site in the tree. `user_data` is the
 * vendor's TIGHTEST published bucket — six a minute, account-wide — so an
 * unthrottled reader here is the one most likely to spend another lane's
 * allowance: it sits on a read route an owner is waiting on, and every paid
 * pull calls it first.
 *
 * `seo-client.mjs` has held throttled copies of both readers since 2026-08-25,
 * including the deliberate `waitMs: 0` — this call does not queue, because a
 * full window degrades to the balance card saying it could not be read, a
 * state that screen already knows how to print. This half keeps the types and
 * the rule about what a missing balance means.
 */

export interface DataForSeoAccountState {
  balanceUsd: number;
  /** ACCOUNT-WIDE and shared by every tenant — a blast-radius backstop,
   *  never a per-tenant ceiling. One runaway tenant hitting it blinds all
   *  the others, which is why the per-tenant meter is separate. */
  dailyLimitAccountWide: number | null;
  /** The vendor's own live price map, by function path. */
  price: Record<string, unknown> | null;
}

/** The context both readers take: the environment the credential is built
 *  from, and the base URL from the ONE config (CVL-87), so the version pin
 *  still governs this lane. */
function ctx(): Record<string, unknown> {
  return { env: process.env, baseUrl: vendorUrl('dataforseo', '') };
}

/** The whole budget a background caller may spend waiting for the vendor's
 *  six-a-minute window to turn over. One window is sixty seconds; a run that
 *  waited that long for a free pre-flight would be worse than one that says it
 *  could not read the account. */
const WAIT_BUDGET_MS = 20_000;

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * WAIT FOR THE WINDOW, WHERE THE DASHBOARD'S COPY DOES NOT.
 *
 * Both halves read the same endpoint — `/appendix/user_data`, the vendor's
 * tightest published bucket at six a minute — and the difference is who is on
 * the other end. A read route degrades to "the balance could not be read just
 * now", which that screen knows how to print, so its copy passes `waitMs: 0`.
 * These callers are background pulls whose alternative to waiting is a whole
 * day's position check recorded as failed.
 *
 * IT IS A RETRY, NOT A LONGER `throttleWaitMs`, and the distinction is the
 * bug this replaced: `acquireVendorSlot` queues on the CONCURRENCY permit and
 * then charges the per-minute window, throwing immediately when that window is
 * full. `user_data` never binds on concurrency (lane `serp`, ten permits) and
 * always binds on rate, so a bigger wait bought nothing at all — the refusal
 * came back instantly and the batch abandoned the day on a lane that was
 * unthrottled before S34.
 *
 * The vendor's own `retryAfterSeconds` says how long the window has left, so
 * that is what is slept.
 */
async function waitingForTheWindow<T>(read: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + WAIT_BUDGET_MS;
  for (;;) {
    try {
      return await read();
    } catch (error) {
      const saturated = error instanceof VendorThrottleSaturated;
      const retryIn = saturated ? Math.max(1, Number(error.retryAfterSeconds) || 1) * 1000 : 0;
      if (!saturated || Date.now() + retryIn > deadline) asRetryable(error);
      await sleep(retryIn);
    }
  }
}

/**
 * The account state a SPEND needs. A missing balance is fatal here because
 * every caller of this is about to buy something, and buying against an
 * unknown balance is what the shared-account backstop exists to prevent.
 */
export async function dataForSeoAccount(): Promise<DataForSeoAccountState> {
  return waitingForTheWindow(() => accountViaThrottle(ctx()) as Promise<DataForSeoAccountState>);
}

/**
 * THE PRICE MAP ALONE, AND IT DOES NOT NEED A BALANCE.
 *
 * A quote is not a spend. `dataForSeoAccount` throws whenever `money.balance`
 * is not a number — including on an envelope that carried a complete
 * `price.serp.task_post.priority_normal` — and a quoting surface that caught
 * that throw would tell an owner "we could not read the provider's price list
 * just now" about a price list it was holding, then quote them the pin. That
 * is a claim about a read that did not fail.
 *
 * So: throws when we never got the envelope, returns null when the envelope
 * carried no price map, and otherwise hands back what the provider sent.
 */
export async function dataForSeoPriceMap(): Promise<Record<string, unknown> | null> {
  return waitingForTheWindow(
    () => priceMapViaThrottle(ctx()) as Promise<Record<string, unknown> | null>,
  );
}

/**
 * The live per-page price for a standard-queue SERP task, read out of the
 * account's own price map. MEASURED 2026-08-13, the map carries
 * `price.serp.task_post.priority_normal = [{cost_type:'per_request',
 * cost:0.0006}]`, matching the three metered calls exactly.
 *
 * Null when the path is absent — which the manual treats as contract drift
 * to be paged, NOT as a reason to fall back to a pinned number quietly.
 */
export function serpTaskPostUsdPerPage(price: Record<string, unknown> | null): number | null {
  return serpPerPage(price) as number | null;
}
