import { pricingV2On } from './pricing-v2';

/**
 * NO CREDIT NUMBER LEAVES A TOOL DOOR (launch leak 2b, decisions Q9; CVL-448: always, switch or not).
 *
 * Credits are a hidden cost meter: an owner, or an agent relaying to them, is never handed a credit
 * figure. Tool answers and refusal details still carry credit-shaped fields from before (estimated_credits_max,
 * max_credits, credits_charged, creditsPerCheck, the account `balance` …). Their NAMES are API contract
 * and stay; their VALUES are always null (the published output schemas allow null for every such key).
 * Applied once at every door a tool answer leaves by (MCP, REST, the archived catalogue, Ask), so a field
 * added later is covered without anyone remembering. Text is not rewritten here.
 */
export const CREDIT_KEY = /credit|^balance$|^balance_after/i;
/**
 * CVL-446 #7b (limits-display-plan.md line 111): under Pricing v2, dollars too: "usd" anywhere in a key (costUsd,
 * usdPerRun, worstDayUsd, usd_max) except a published plan price (priceUsdMonthly, price_usd_yearly), a key named
 * cost, and a quote's `basis` sentence that names the vendor's rate ("$0.0006 per keyword…"). With the switch off
 * the room's per-pull cost stays as v1 designed it (CVL-401 D24). Mirrored by apps/web/seo-money-scrub.mjs.
 */
// "usd" as a word of the key: snake (cost_usd, usd_max) or camel (costUsd, usdPerRun), not inside a word (statusDate).
export const DOLLAR_KEY = /(?:^|_)usd|Usd|USD|^cost$/;
/** What the owner buys or sets stays, by exact name: a plan's or a pack's price, and the auto-scale monthly cap the owner typed,
 *  with its default and the extra-visits price beside it (CVL-588 S7, GLOSSARY D34). */
export const OWNER_MONEY_KEY = /^(?:price_?usd_?(?:monthly|yearly)|pack_?usd|plan_?price_?usd|monthly_cap_usd|default_usd|extra_visits_usd_per_1000)$/i;
export const PRICED_TEXT = /\$\d/;

export function scrubCredits<T>(value: T, v2: boolean = pricingV2On()): T {
  return scrub(value, v2) as T;
}

function scrub(value: unknown, v2: boolean): unknown {
  if (Array.isArray(value)) return value.map((v) => scrub(v, v2));
  // QA-110: a Date has no own keys, so rebuilding it from Object.entries made every timestamp `{}` on every door
  // under v2 (cvl_todos_list's first_seen_at…). A Date leaves as ISO-8601 UTC, as JSON.stringify writes it with v2
  // off — the owner rule for API and MCP dates is UTC.
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value === null || typeof value !== 'object') return value;
  // Only plain objects are rebuilt (#1078 PRE-PASS): a Map, Set, Buffer or other class instance has no credit keys of
  // its own to scrub, and rebuilding it from Object.entries would flatten it (the Date bug, for the whole class).
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const dollar = v2 && ((DOLLAR_KEY.test(k) && !OWNER_MONEY_KEY.test(k)) || (k === 'basis' && typeof v === 'string' && PRICED_TEXT.test(v)));
    out[k] = CREDIT_KEY.test(k) || dollar ? null : scrub(v, v2);
  }
  return out;
}
