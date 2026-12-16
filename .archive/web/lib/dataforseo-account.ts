

import 'server-only';
import {
  DataForSeoError,
  authHeader,
  classifyHttp,
  type DataForSeoEnvelope,
} from './dataforseo-client';
import { vendorUrl } from './vendor-endpoints';

/**
 * CVL-96 — the FREE half of the DataForSEO surface: account state.
 *
 * A sibling of `dataforseo-client.ts` rather than more of it. The client's
 * subject is the billed request — the envelope, the four task states, the cost
 * that may reach a ledger. This file's subject is the one call that spends
 * nothing and is required BEFORE any of that (manual §3): the balance, the
 * account-wide daily limit, and the vendor's own live price map.
 */

interface PriceEntry {
  cost_type: string;
  cost: number;
}

export interface DataForSeoAccountState {
  balanceUsd: number;
  /** ACCOUNT-WIDE and shared by every tenant — a blast-radius backstop,
   *  never a per-tenant ceiling. One runaway tenant hitting it blinds all
   *  the others, which is why the per-tenant meter is separate. */
  dailyLimitAccountWide: number | null;
  /** The vendor's own live price map, by function path. */
  price: Record<string, unknown> | null;
}

interface AccountResult {
  money?: { balance?: number; limits?: { day?: { total?: number } } };
  price?: Record<string, unknown>;
}

/**
 * `GET /appendix/user_data` — free, and the manual's required pre-flight.
 * It carries the balance, the shared daily limit, and the live price map.
 *
 * This throws only when we NEVER SAW THE ENVELOPE: transport, auth, a non-2xx.
 * Reading a field out of the envelope is a separate question with a separate
 * answer, which is why the parse is not in here.
 */
async function accountResult(): Promise<AccountResult | undefined> {
  const header = authHeader();
  const res = await fetch(vendorUrl('dataforseo', '/appendix/user_data'), {
    method: 'GET',
    headers: { authorization: header },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new DataForSeoError(
      `dataforseo responded ${res.status}`,
      res.status,
      classifyHttp(res.status),
    );
  }
  const envelope = (await res.json()) as DataForSeoEnvelope<AccountResult>;
  return envelope.tasks?.[0]?.result?.[0];
}

/**
 * The account state a SPEND needs. A missing balance is fatal here because
 * every caller of this is about to buy something, and buying against an
 * unknown balance is what the shared-account backstop exists to prevent.
 */
export async function dataForSeoAccount(): Promise<DataForSeoAccountState> {
  const account = await accountResult();
  const balance = account?.money?.balance;
  if (typeof balance !== 'number') {
    throw new DataForSeoError('dataforseo account response carried no balance', 0, false);
  }
  return {
    balanceUsd: balance,
    dailyLimitAccountWide: account?.money?.limits?.day?.total ?? null,
    price: account?.price ?? null,
  };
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
  return (await accountResult())?.price ?? null;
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
  const node = (price as { serp?: { task_post?: { priority_normal?: PriceEntry[] } } } | null)?.serp
    ?.task_post?.priority_normal;
  if (!Array.isArray(node)) return null;
  const perRequest = node.find((entry) => entry?.cost_type === 'per_request');
  return typeof perRequest?.cost === 'number' ? perRequest.cost : null;
}
