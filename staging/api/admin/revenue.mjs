import { adminRoute } from '../_lib/admin-guard.mjs';
import { revenueData } from '../_lib/admin-reporting.mjs';
import { holdPendingAction, takePendingAction } from '../_lib/admin-guard.mjs';
import { clientStore, runCreditAction } from '../_lib/admin-credits.mjs';
import {
  addFixedCost, confirmProposal, dismissProposal, endFixedCost, previewProposal, setPaidPlansOpenedOn,
} from '../_lib/admin-reporting-writes.mjs';
import { dispatchPost, urlOf } from '../_lib/admin-route-helpers.mjs';
import { REVENUE_SANDBOX_TEXT, loadPaidPlansOpen, revenueStatus } from '../_lib/admin-tiles.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * Tab 5, Revenue & costs (decisions doc §1.1, §5, §6.3; R13, R22).
 *   GET  /api/admin/revenue?month=YYYY-MM   per workspace and per lane, one UTC month. Revenue is
 *        live-mode payments only; until one exists it is "Paid plans not open / sandbox", never $0.
 *        Fixed costs are owner-entered; none → "not entered". Refund/dispute proposals and money events.
 *   POST { action: 'fixed_cost.add' | 'fixed_cost.end' | 'paid_plans_opened_on'
 *          | 'proposal.preview' {id, reason, credits?} → dry-run clawback + nonce
 *          | 'proposal.confirm' {nonce} (TOTP no older than 15 min) | 'proposal.dismiss' {id, reason} }
 */
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function revenuePayload(d, month, { paidPlansOpen = null } = {}) {
  const status = revenueStatus({ livePayments: d.counts.live_payments });
  const live = status === 'live';
  return {
    month,
    window: `UTC month ${month}`,
    revenueStatus: status,
    revenueText: live ? null : REVENUE_SANDBOX_TEXT,
    paidPlansOpen,
    paidPlansOpenedOn: d.counts.paid_plans_opened_on ?? null,
    sandboxPayments: d.counts.sandbox_payments,
    revenue: live ? { byWorkspace: d.revenueByWorkspace, byLane: d.revenueByLane, source: 'payments (live mode), minus refunds' } : null,
    costs: {
      byLane: d.costByLane, byWorkspace: d.costByWorkspace,
      perCallSince: d.counts.vendor_calls_since ?? null,
      source: 'vendor_calls (vendor-reported and estimated cost_usd, UTC days); before per-call records began, admin_cost_daily (cost columns)',
    },
    fixedCosts: { state: d.fixedCosts.length === 0 ? 'not_entered' : 'entered', rows: d.fixedCosts, source: 'admin_fixed_costs (owner-entered)' },
    proposals: d.proposals,
    moneyEvents: d.moneyEvents,
  };
}

export default adminRoute(async (req, res, ctx) => {
  if (req.method === 'POST') {
    return dispatchPost(req, res, ctx, {
      'fixed_cost.add': addFixedCost,
      'fixed_cost.end': endFixedCost,
      paid_plans_opened_on: setPaidPlansOpenedOn,
      // Confirm = A2's clawback: preview (dry run + nonce), then confirm after a fresh TOTP.
      'proposal.preview': (c, b) => previewProposal(c, b, { runCreditAction, clientStore, holdPendingAction }),
      'proposal.confirm': (c, b) => confirmProposal(c, b, { runCreditAction, clientStore, takePendingAction }),
      'proposal.dismiss': dismissProposal,
    });
  }
  const asked = urlOf(req).searchParams.get('month');
  if (asked !== null && !MONTH_RE.test(asked)) return json(res, 400, { error: 'bad_input', field: 'month' });
  const month = asked ?? new Date().toISOString().slice(0, 7);
  return json(res, 200, revenuePayload(await revenueData({ month }), month, { paidPlansOpen: await loadPaidPlansOpen() }));
}, { methods: ['GET', 'POST'] });
