import { adminRoute } from '../_lib/admin-guard.mjs';
import { AdminStoreUnavailable, adminPool } from '../_lib/admin-store.mjs';
import { urlOf } from '../_lib/admin-route-helpers.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/admin/trials?month=YYYY-MM[&internal=exclude] — Trials & limits (CVL-388 S40, owner packaging
 * brief #739). One UTC month; real counts only, each with its source. Read as cvl_admin (0422's column
 * grants), one statement.
 *
 *   trials        S36a reverse trials and S36b re-offers that began in the month
 *   paid          of the reverse trials that began in the month and are at least 14 (30) days old, how
 *                 many accounts took a paid plan within 14 (30) days of the start (stripe_events, applied = plan)
 *   accounts      accounts by stored plan now, and the free-to-paid ratio
 *   limitAlerts   80% / 100% emails sent in the month (lifecycle_email_log meter_near / meter_over), per plan,
 *                 and how many of those accounts took a paid plan within 7 days of the alert
 *   freeCost      the free accounts' vendor cost in the month (vendor_calls, admin_private.vendor_cost) and visits
 *                 (account_usage_month), and per free account
 *   reoffers      S36b re-offers SHOWN in the month (0442 reoffer_offered: accounts, by their first day shown) and how
 *                 many of those accounts started one within 7 days of it (plan_overrides re-offer): the acceptance rate
 *   rankCost      the month's rank-check vendor calls by depth (0442 admin_private.rank_cost_by_depth; S35's meta.depth):
 *                 depth 100 is the 2-weekly check past the top 10, the deep-rank cost
 */
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const REVERSE = 'reverse trial (S36a)';
export const REOFFER = 're-offer (S36b)';
export const SOURCES = Object.freeze({
  trials: 'plan_overrides (source promo; reason reverse trial (S36a) / re-offer (S36b)), by start, UTC month',
  paid: 'stripe_events applied = plan (first per account) within N days of the trial start',
  accounts: 'billing_accounts.plan now',
  limitAlerts: 'lifecycle_email_log meter_near / meter_over sent in the UTC month (emails, one per owner per site), by the plan at the alert; acted = accounts Free at the alert that took their first paid plan within 7 days (not tracked for accounts already paying)',
  freeCost: 'vendor_calls (vendor + estimated USD, admin_private.vendor_cost) and account_usage_month visits, accounts on Free now',
  reoffers: 'reoffer_offered (a day the server showed the re-offer, per account, 0442), first day in the UTC month; accepted = the account started a re-offer (plan_overrides re-offer (S36b)) within 7 days of it',
  rankCost: 'vendor_calls action_kind rank-check by meta.depth (admin_private.rank_cost_by_depth, 0442): 10 = top-10 check, 100 = the 2-weekly check past the top 10',
});
/** Days an account has to take the re-offer it was shown, for it to count as accepted. */
export const ACCEPT_DAYS = 7;
export const DEEP_DEPTH = 100;

export const TRIALS_SQL = `
with m as (select $1::date m0, ($1::date + interval '1 month')::date m1),
acct as (
  select a.id, coalesce(a.plan, 'free') plan
    from billing_accounts a
   where $2::text <> 'exclude' or not coalesce(public.is_internal_account(a.owner_user_id), false)),
paid as (
  select w.billing_account_id acct, min(s.received_at) at
    from stripe_events s join workspaces w on w.id = s.workspace_id
   where s.applied = 'plan' group by 1),
tr as (
  select o.billing_account_id acct, o.starts_at, o.reason, p.at paid_at
    from plan_overrides o join acct a on a.id = o.billing_account_id left join paid p on p.acct = o.billing_account_id, m
   where o.source = 'promo' and o.reason in ($3, $4) and o.starts_at >= m.m0 and o.starts_at < m.m1),
-- Each alert by the plan AT THE ALERT (Pane 5 PRE-PASS): paying then = its account's first paid plan came before it.
-- Acted is counted only for an account Free at the time: it took its first paid plan within 7 days.
alerts as (
  select l.kind, a.id acct, (p.at is not null and p.at < l.claimed_at) paying_then,
         (p.at >= l.claimed_at and p.at < l.claimed_at + interval '7 days') acted
    from lifecycle_email_log l join workspaces w on w.id = l.workspace_id join acct a on a.id = w.billing_account_id
    left join paid p on p.acct = a.id, m
   where l.kind in ('meter_near', 'meter_over') and l.outcome = 'sent' and l.claimed_at >= m.m0 and l.claimed_at < m.m1),
free as (select id from acct where plan = 'free'),
cost as (
  select coalesce(sum(v.vendor_usd), 0) vendor_usd, coalesce(sum(v.estimated_usd), 0) estimated_usd
    from m, admin_private.vendor_cost(m.m0::timestamptz, m.m1::timestamptz) v
    join workspaces w on w.id = v.workspace_id join free f on f.id = w.billing_account_id),
offered as (
  select o.billing_account_id acct, min(o.day) first_day
    from reoffer_offered o join acct a on a.id = o.billing_account_id, m
   where o.day >= m.m0 and o.day < m.m1 group by 1),
rank as (
  select r.depth, sum(r.vendor_usd) vendor_usd, sum(r.estimated_usd) estimated_usd, sum(r.calls) calls, sum(r.unpriced_calls) unpriced
    from m, admin_private.rank_cost_by_depth(m.m0::timestamptz, m.m1::timestamptz) r
    join workspaces w on w.id = r.workspace_id join acct a on a.id = w.billing_account_id
   group by 1)
select json_build_object(
  'trials', (select json_build_object(
      'reverse', count(*) filter (where reason = $3), 'reoffer', count(*) filter (where reason = $4)) from tr),
  'paid14', (select json_build_object('eligible', count(*), 'paid', count(*) filter (where paid_at >= starts_at and paid_at < starts_at + interval '14 days'))
               from tr where reason = $3 and starts_at <= now() - interval '14 days'),
  'paid30', (select json_build_object('eligible', count(*), 'paid', count(*) filter (where paid_at >= starts_at and paid_at < starts_at + interval '30 days'))
               from tr where reason = $3 and starts_at <= now() - interval '30 days'),
  'accounts', (select coalesce(json_object_agg(plan, n), '{}'::json) from (select plan, count(*) n from acct group by 1) x),
  'limitAlerts', (select coalesce(json_agg(json_build_object('kind', kind, 'when', w, 'sent', sent, 'accounts', accounts, 'acted', acted) order by kind, w), '[]'::json)
                    from (select kind, case when paying_then then 'paying' else 'free' end w, count(*) sent, count(distinct acct) accounts,
                                 case when paying_then then null else count(distinct acct) filter (where acted) end acted
                            from alerts group by kind, paying_then) x),
  'freeCost', (select json_build_object(
      'accounts', (select count(*) from free),
      'vendorUsd', (select vendor_usd from cost), 'estimatedUsd', (select estimated_usd from cost),
      'visits', (select coalesce(sum(u.visits), 0) from account_usage_month u join free f on f.id = u.account_id, m where u.month = m.m0))),
  'reoffers', (select json_build_object('offered', count(*), 'accepted', count(*) filter (where exists (
      select 1 from plan_overrides p where p.billing_account_id = o.acct and p.source = 'promo' and p.reason = $4
         and p.starts_at >= (o.first_day::timestamp at time zone 'UTC')
         and p.starts_at < ((o.first_day + ${ACCEPT_DAYS})::timestamp at time zone 'UTC')))) from offered o),
  'rankCost', (select coalesce(json_agg(json_build_object('depth', depth, 'vendorUsd', vendor_usd, 'estimatedUsd', estimated_usd,
      'calls', calls, 'unpriced', unpriced) order by depth), '[]'::json) from rank)
) as r`;

const ratio = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
const num = (v) => Number(v ?? 0);

/** The payload, from the one row; every rate keeps its numerator and denominator, none without one. */
export function trialsPayload(r, month, internal) {
  const accounts = Object.fromEntries(Object.entries(r.accounts ?? {}).map(([k, v]) => [k, num(v)]));
  const total = Object.values(accounts).reduce((a, b) => a + b, 0);
  const paying = total - (accounts.free ?? 0);
  const free = num(r.freeCost?.accounts);
  const usd = num(r.freeCost?.vendorUsd) + num(r.freeCost?.estimatedUsd);
  return {
    month, window: `UTC month ${month}`, internal, sources: SOURCES,
    trials: { reverse: num(r.trials?.reverse), reoffer: num(r.trials?.reoffer) },
    paid14: { eligible: num(r.paid14?.eligible), paid: num(r.paid14?.paid), percent: ratio(num(r.paid14?.paid), num(r.paid14?.eligible)) },
    paid30: { eligible: num(r.paid30?.eligible), paid: num(r.paid30?.paid), percent: ratio(num(r.paid30?.paid), num(r.paid30?.eligible)) },
    accounts: { byPlan: accounts, total, paying, paidPercent: ratio(paying, total) },
    limitAlerts: (r.limitAlerts ?? []).map((a) => ({ kind: a.kind, when: a.when, sent: num(a.sent), accounts: num(a.accounts), acted: a.acted == null ? null : num(a.acted) })),
    freeCost: {
      accounts: free, vendorUsd: num(r.freeCost?.vendorUsd), estimatedUsd: num(r.freeCost?.estimatedUsd), visits: num(r.freeCost?.visits),
      perAccountUsd: free > 0 ? Math.round((usd / free) * 10000) / 10000 : null,
    },
    reoffers: { offered: num(r.reoffers?.offered), accepted: num(r.reoffers?.accepted), percent: ratio(num(r.reoffers?.accepted), num(r.reoffers?.offered)), acceptDays: ACCEPT_DAYS },
    rankCost: (r.rankCost ?? []).map((x) => ({ depth: num(x.depth), vendorUsd: num(x.vendorUsd), estimatedUsd: num(x.estimatedUsd), calls: num(x.calls), unpriced: num(x.unpriced) })),
  };
}

export async function trialsData(pool, month, internal = 'include') {
  const { rows } = await pool.query(TRIALS_SQL, [`${month}-01`, internal, REVERSE, REOFFER]);
  return trialsPayload(rows[0]?.r ?? {}, month, internal);
}

export default adminRoute(async (req, res) => {
  const url = urlOf(req);
  const asked = url.searchParams.get('month');
  if (asked !== null && !MONTH_RE.test(asked)) return json(res, 400, { error: 'bad_input', field: 'month' });
  const internal = url.searchParams.get('internal') === 'exclude' ? 'exclude' : 'include';
  const pool = adminPool();
  if (!pool) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return json(res, 200, await trialsData(pool, asked ?? new Date().toISOString().slice(0, 7), internal));
});
