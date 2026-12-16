// CVL-446 #7b (limits-display-plan.md line 111): the SEO room's servers send no credit figure, ever (CVL-448), and
// under Pricing v2 no dollar figure either: a key naming one reads null (the names are contract). The exact figures
// stay in vendor_calls, operator_runs and the admin screens. The same rule as packages/db/src/pricing-v2-scrub.ts
// (a test pins it key by key).
export const CREDIT_KEY = /credit|^balance$|^balance_after/i;
export const DOLLAR_KEY = /(?:^|_)usd|Usd|USD|^cost$/;
export const OWNER_MONEY_KEY = /^(?:price_?usd_?(?:monthly|yearly)|pack_?usd|plan_?price_?usd|monthly_cap_usd|default_usd|extra_visits_usd_per_1000)$/i;
export const PRICED_TEXT = /\$\d/;

export function scrubMoney(value, v2) {
  if (Array.isArray(value)) return value.map((v) => scrubMoney(v, v2));
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value === null || typeof value !== 'object') return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const dollar = v2 && ((DOLLAR_KEY.test(k) && !OWNER_MONEY_KEY.test(k)) || (k === 'basis' && typeof v === 'string' && PRICED_TEXT.test(v)));
    out[k] = CREDIT_KEY.test(k) || dollar ? null : scrubMoney(v, v2);
  }
  return out;
}
