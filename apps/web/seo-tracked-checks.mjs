// The checks a change to a market's tracked searches passes before anything is written (moved out of
// seo-room-actions.mjs at its 500-line ceiling, CVL-446 #7b). The plan's keyword cap on the effective tier (0255), the
// month's keyword allowance, and the monthly cap on newly started searches (CVL-388 S1; CVL-446 #17b counts a search
// started this month once). With `dryRun` each refusal comes back as a preview instead, and nothing is written either
// way: the caller writes. `q(sql, params)` answers rows, `one(sql, params)` the first row.
import { capRefusal, seoCaps } from './seo-caps.mjs';
import { allowanceRefusal, notStartedThisMonth, swapRefusal } from './seo-allowances.mjs';

const PLANS = ['free', 'starter', 'growth', 'business', 'agency'];

/** `{ refused, added }`: refused is the first refusal (a preview under dryRun), or null when it may be written. */
export async function trackedRefusal({ q, one, env }, ws, t, next, dryRun = false) {
  const adding = next.length - (t.keywords?.length ?? 0);
  const preview = (refused) => ({ dryRun: true, kind: 'keywords', adding: Math.max(0, adding), refused: refused ?? null });
  const plan = (await one('select public.cvl_effective_plan(w.billing_account_id) as plan from workspaces w where w.id = $1', [ws]))?.plan ?? null;
  const cap = capRefusal('keywords', next.length, seoCaps(PLANS.includes(plan) ? plan : null).keywords);
  // CVL-482 3.6 (inventory #6): the refusal names the plan's cap, never "Nothing changed. Try again in a moment."
  const capped = cap && { _status: 409, error: 'limit_reached', limit: cap, reason: `${cap.line} Stop tracking one first.` };
  if (cap) return { refused: dryRun ? preview(capped) : capped, added: [] };
  const over = await allowanceRefusal(one, ws, 'keywords', adding, env, { shown: !dryRun });
  if (over) return { refused: dryRun ? preview(over) : over, added: [] };
  const had = new Set((t.keywords ?? []).map((k) => String(k).toLowerCase()));
  const added = next.filter((k) => !had.has(String(k).toLowerCase()));
  const swap = await swapRefusal(one, ws, (await notStartedThisMonth(q, ws, t, added)).length, env);
  if (swap) return { refused: dryRun ? preview(swap) : swap, added };
  return { refused: dryRun ? preview(null) : null, added };
}
