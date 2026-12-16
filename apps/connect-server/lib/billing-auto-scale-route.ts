import type http from 'node:http';
import type { BillingRouteDeps } from './billing-routes.ts';
import { capRefusal, limitRequiredFor, setAutoScaleCap } from '../../../packages/db/src/auto-scale.ts';
import { getWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import { EXTRA_VISITS_FLAG, pricingV2On } from '../../../packages/db/src/pricing-v2.ts';
import { isFlagOn } from '../../../packages/db/src/runtime-flags.ts';
import { limitNeededReason, liveNeedsLimit } from './billing-monthly-limit.ts';
import { PRICING } from '../../../packages/db/src/owner-words.ts';

/**
 * POST /connect/billing/auto-scale {ws, monthly_cap_usd | null}  owner → auto-scale on (a limit) or off (null).
 *
 * Pricing v2 V5 (behind CVL_PRICING_V2). The limit is the most the monthly bill can become (the
 * Shopify capped usage charge means the same, V6). Monthly Pro only; at least today's price. It moves
 * nothing itself: the billing sweep does, a day after the owner is emailed (billing-auto-scale.ts).
 * OWNER-ONLY like every billing write (billing-routes.ts header); answers the stored limit, read back.
 */
function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function handleBillingAutoScaleRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: BillingRouteDeps,
): Promise<boolean> {
  if (url.pathname !== '/connect/billing/auto-scale' || (req.method ?? 'GET') !== 'POST') return false;
  if (!pricingV2On()) return false;
  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) { json(res, 400, { error: 'bad_workspace' }); return true; }
  // CVL-400 (CF-05): it can raise the owner's card bill, so owner-only like every billing write;
  // the billing right is for the reads (billing-routes.ts).
  const authz = await deps.requireRole(req, ws, 'owner');
  if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
  const raw = body?.monthly_cap_usd;
  if (raw !== null && (typeof raw !== 'number' || !Number.isFinite(raw))) { json(res, 400, { error: 'bad_cap' }); return true; }
  // Rounded to the cent the column stores, so what comes back is what was recorded.
  const cap = raw === null ? null : Math.round(raw * 100) / 100;
  // CVL-588 S7 (extra_visits on): the top step on monthly billing keeps a limit; it can be changed, not turned off.
  // On file here, or already at Stripe (a change to 500k whose webhook has not landed): Stripe is read as /change does.
  if (cap === null && (await isFlagOn(deps.store as never, EXTRA_VISITS_FLAG))) {
    const needs = (await limitRequiredFor(deps.store as never, ws)) || (await liveNeedsLimit(deps, ws));
    if (needs === null) { json(res, 502, { error: 'auto_scale_failed', detail: 'Stripe did not answer' }); return true; }
    if (needs) { json(res, 409, { error: 'limit_required', reason: limitNeededReason() }); return true; }
  }
  const plan = await getWorkspacePlan(deps.store as never, ws);
  if (cap !== null && plan.stored !== 'pro') { json(res, 409, { error: 'not_on_pro', reason: `${PRICING.autoScale} is for paid plans.` }); return true; }
  const refused = capRefusal(cap, plan.visits, plan.interval);
  if (refused) { json(res, 409, { error: 'bad_cap', reason: refused }); return true; }
  await setAutoScaleCap(deps.store as never, ws, cap);
  const [r] = await deps.store.query<{ cap: string | null }>(
    `select a.auto_scale_cap_usd::text as cap from billing_accounts a join workspaces w on w.billing_account_id = a.id where w.id = $1`, [ws]);
  json(res, 200, { ok: true, monthly_cap_usd: r?.cap == null ? null : Number(r.cap) });
  return true;
}
