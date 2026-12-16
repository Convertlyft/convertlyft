import { adminRoute } from '../_lib/admin-guard.mjs';
import { WINDOWS, overviewData } from '../_lib/admin-reporting.mjs';
import { internalParam, urlOf } from '../_lib/admin-route-helpers.mjs';
import {
  REVENUE_SANDBOX_TEXT, askStatus, loadPaidPlansOpen, cashTile, payingTile, pipedreamTile, revenueStatus,
} from '../_lib/admin-tiles.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/admin/overview[?internal=exclude] — tab 1 (decisions doc §1.1, §5; Q2, Q3).
 * Workspaces, billing accounts and people counted separately; total events all-time;
 * money; the health strip; the owner's trigger tiles. EVERY figure carries its window
 * and its source. Raw totals by default (internal accounts included). `at` is the
 * database's clock.
 */

const SRC = Object.freeze({
  registry: 'admin_entity_registry (live rows; deleted ones kept, anonymised)',
  people: 'auth.users mirrored into admin_entity_registry',
  lifetime: 'admin_workspace_lifetime (events_v2 incl. detached partitions, plus rollup_hour before raw)',
  hourly: 'admin_hourly (UTC hourly rollup of events_v2)',
  cost: 'vendor_calls (vendor-reported + estimated cost_usd; before per-call records began, the cost columns kept in admin_cost_daily)',
  payments: 'payments (live-mode Stripe Checkout receipts)',
  money: 'stripe_money_events / admin_money_proposals',
  fixed: 'admin_fixed_costs (owner-entered)',
  attribution: 'signup_attributions (no row = unattributed)',
  jobs: 'job_runs (job = rollup)',
  errors: 'platform_errors (fingerprints seen)',
  ingest: 'workspaces.ingest_disabled_at',
  ask: 'CVL_ASK_ENABLED (packages/db/src/ask-switch.ts)',
});

const fig = (value, window, source) => ({ value, window, source });

/** The response, from what the database answered. Pure, so the tiles are tested without a database. */
export function buildOverview(d, { now = new Date(), env = process.env, paidPlansOpen = null } = {}) {
  const r = d.row;
  const m = d.money;
  const status = revenueStatus({ livePayments: m.live_payments });
  const live = status === 'live';
  // Estimated dollars are labelled as such; calls with no cost are counted, never priced at 0.
  const vendorMtd = {
    ...fig(Number(r.vendor_mtd_usd), WINDOWS.monthToDate, SRC.cost),
    estimatedUsd: Number(r.vendor_mtd_estimated_usd ?? 0),
    unpricedCalls: Number(r.vendor_mtd_unpriced_calls ?? 0),
  };
  const mrr = live ? fig(m.mrr, WINDOWS.now, SRC.payments) : fig(null, WINDOWS.now, REVENUE_SANDBOX_TEXT);
  return {
    at: new Date(r.at).toISOString(),
    internal: d.mode,
    // A1's three counts, kept at the top level.
    workspaces: r.workspaces,
    billingAccounts: r.billing_accounts,
    people: r.people,
    counts: {
      workspaces: fig(r.workspaces, WINDOWS.now, SRC.registry),
      workspacesDeleted: fig(r.workspaces_deleted, WINDOWS.allTime, SRC.registry),
      billingAccounts: fig(r.billing_accounts, WINDOWS.now, SRC.registry),
      billingAccountsDeleted: fig(r.billing_accounts_deleted, WINDOWS.allTime, SRC.registry),
      people: fig(r.people, WINDOWS.now, SRC.people),
    },
    events: {
      allTime: fig(Number(r.events_all_time), WINDOWS.allTime, SRC.lifetime),
      last24h: fig(Number(r.events_24h), WINDOWS.last24h, SRC.hourly),
      backfilled: Boolean(r.backfilled_at),
    },
    signups: {
      allTime: fig(r.signups_all_time, WINDOWS.allTime, SRC.people),
      unattributed: fig(r.signups_unattributed, WINDOWS.now, SRC.attribution),
    },
    money: {
      revenueStatus: status,
      revenueText: live ? null : REVENUE_SANDBOX_TEXT,
      paidPlansOpen,
      paidPlansOpenedOn: m.paid_plans_opened_on ?? null,
      revenueAllTime: live ? fig(m.revenue_all_time, WINDOWS.allTime, SRC.payments) : fig(null, WINDOWS.allTime, REVENUE_SANDBOX_TEXT),
      mrr,
      payingCustomers: fig(m.paying_customers, WINDOWS.now, `${SRC.payments}; internal accounts never count`),
      refunds: fig(m.refunds, WINDOWS.allTime, SRC.money),
      disputes: fig(m.disputes, WINDOWS.allTime, SRC.money),
      openProposals: fig(m.open_proposals, WINDOWS.now, SRC.money),
      vendorMtd,
      fixedCostsMonthly: m.fixed_cost_rows === 0
        ? { state: 'not_entered', value: null, window: 'per month', source: SRC.fixed }
        : { state: 'entered', value: m.fixed_monthly, window: 'per month, active today', source: SRC.fixed },
    },
    health: {
      rollup: d.rollup ? { lastRunAt: new Date(d.rollup.ran_at).toISOString(), outcome: d.rollup.outcome, source: SRC.jobs } : { lastRunAt: null, outcome: null, source: SRC.jobs },
      hourlyWatermark: r.hourly_wm ? new Date(r.hourly_wm).toISOString() : null,
      eventsLastHour: fig(Number(r.events_last_hour), WINDOWS.lastHour, SRC.hourly),
      platformErrors: fig(d.errors?.fingerprints ?? 0, WINDOWS.last24h, SRC.errors),
      silentTrackers: fig(r.silent_trackers, 'no event in the last 24 hours', SRC.hourly),
      ingestPaused: fig(d.paused, WINDOWS.now, SRC.ingest),
      ask: { value: askStatus(env), source: SRC.ask },
    },
    tiles: [
      payingTile({ paidPlansOpen, openedOn: m.paid_plans_opened_on ?? null, paying: m.paying_customers, now }),
      cashTile({ cashUsd: null, mrr, vendorMtd }),
      pipedreamTile({ paying: m.paying_customers }),
    ],
  };
}

export default adminRoute(async (req, res) => {
  const data = await overviewData({ internal: internalParam(urlOf(req)) });
  return json(res, 200, buildOverview(data, { paidPlansOpen: await loadPaidPlansOpen() }));
});
