import { AdminStoreUnavailable, adminPool } from './admin-store.mjs';

/**
 * The reads behind admin tabs 1, 2, 3 and 6 (admin module A5, migration 0257). Every
 * statement runs as cvl_admin under its 8-second statement_timeout and reads the
 * rollups and counters — never a count(*) over events_v2.
 *
 * THE INTERNAL FILTER (Q2, R18) is applied at read time: a person is internal when
 * is_internal_account() says so (tag first, corpus list second); a billing account
 * takes its owner's answer; a workspace takes its billing account owner's answer
 * unless the owner set "treat as customer" on it. Raw totals are the default.
 */

async function query(sql, params = []) {
  const pool = adminPool();
  if (!pool) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return (await pool.query(sql, params)).rows;
}

/** Workspaces, live and deleted, with their internal answer (FK-free: deleted ones keep theirs). */
const WS_CLASS = `ws_class as (
  select r.entity_id as workspace_id, r.label, r.billing_account_id, r.owner_user_id, r.created_at, r.deleted_at,
         r.deleted_reason, o.treat_as_customer,
         case when coalesce(o.treat_as_customer, false) then false
              else coalesce(public.is_internal_account(r.owner_user_id), false) end as internal
    from admin_entity_registry r
    left join admin_workspace_overrides o on o.workspace_id = r.entity_id
   where r.kind = 'workspace')`;

/** $1 = 'exclude' drops internal rows. */
const KEEP = (alias) => `($1::text <> 'exclude' or not coalesce(${alias}.internal, false))`;

/** The window clauses every Overview figure carries. */
export const WINDOWS = Object.freeze({
  now: 'now',
  allTime: 'all time',
  last24h: 'last 24 whole UTC hours',
  lastHour: 'last whole UTC hour',
  monthToDate: 'this UTC month to date',
  last30d: 'last 30 UTC days',
});

/** The bottom-k distinct count over admin_hourly sketches (rollup-core-sql.mjs sketchCountAgg, k = 4096). */
export const SKETCH_COUNT = (h, c) => `(case when coalesce(bool_or(${c}), false)
    then coalesce(round(4095::numeric * 18446744073709551616
      / (((array_agg(distinct ${h} order by ${h}) filter (where ${h} is not null))[4096])::numeric
         + 9223372036854775808))::bigint, count(distinct ${h}))
    else count(distinct ${h}) end)`;

/**
 * CTE `cost (day, workspace_id, lane, vendor_usd, estimated_usd, calls, unpriced, origin)` over
 * [from, to) — SQL timestamptz expressions. Per-call records (vendor_calls, 0265) from the day
 * they begin; before that, the cost columns' dollars kept in admin_cost_daily. Estimated
 * dollars stay apart from vendor-reported ones, and a call with no cost is counted, never 0.
 */
export const COST_CTE = (from, to) => `cost as (
  select v.day, v.workspace_id, v.feature as lane, v.vendor_usd, v.estimated_usd, v.calls, v.unpriced_calls as unpriced,
         'vendor_calls'::text as origin
    from admin_private.vendor_cost(${from}, ${to}) v
  union all
  select c.day, c.workspace_id, c.lane, c.usd, 0::numeric, null::bigint, null::bigint, 'cost_columns'
    from admin_cost_daily c
   where c.day >= ((${from}) at time zone 'UTC')::date and c.day < ((${to}) at time zone 'UTC')::date + 1
     and c.day < coalesce((admin_private.vendor_calls_since() at time zone 'UTC')::date, 'infinity'::date))`;

const MONTH_START = `(date_trunc('month', now() at time zone 'UTC') at time zone 'UTC')`;
const DAYS30 = `(((now() at time zone 'UTC')::date - 29)::timestamp at time zone 'UTC')`;

// ── tab 1: Overview ─────────────────────────────────────────────────────────

export async function overviewData({ internal }) {
  const mode = internal === 'exclude' ? 'exclude' : 'include';
  const [row] = await query(
    `with ${WS_CLASS},
     ba as (select r.entity_id id, r.deleted_at, coalesce(public.is_internal_account(r.owner_user_id), false) internal
              from admin_entity_registry r where r.kind = 'billing_account'),
     -- People: everyone in auth.users now, plus everyone the mirror ever saw (deleted ones kept).
     ppl as (select x.id, max(x.deleted_at) deleted_at, bool_and(x.live) is not true and max(x.deleted_at) is not null gone,
                    public.is_internal_account(x.id) internal
               from (select p.id, null::timestamptz deleted_at, true live from admin_private.auth_people() p
                     union all
                     select r.entity_id, r.deleted_at, r.deleted_at is null from admin_entity_registry r where r.kind = 'user') x
              group by x.id),
     hr as (select date_trunc('hour', now() at time zone 'UTC') at time zone 'UTC' h),
     ${COST_CTE(MONTH_START, 'now()')}
     select now() at,
       (select count(*) from ws_class w where w.deleted_at is null and ${KEEP('w')})::int workspaces,
       (select count(*) from ws_class w where w.deleted_at is not null and w.deleted_reason = 'deleted' and ${KEEP('w')})::int workspaces_deleted,
       (select count(*) from ba where ba.deleted_at is null and ${KEEP('ba')})::int billing_accounts,
       (select count(*) from ba where ba.deleted_at is not null and ${KEEP('ba')})::int billing_accounts_deleted,
       (select count(*) from admin_private.auth_people() p
         where $1::text <> 'exclude' or not public.is_internal_account(p.id))::int people,
       (select count(*) from ppl where ${KEEP('ppl')})::int signups_all_time,
       (select count(*) from ppl where not ppl.gone and ${KEEP('ppl')}
          and not exists (select 1 from signup_attributions s where s.user_id = ppl.id))::int signups_unattributed,
       (select coalesce(sum(l.events), 0) from admin_workspace_lifetime l
          left join ws_class w on w.workspace_id = l.workspace_id
         where ${KEEP('w')})::text events_all_time,
       (select coalesce(sum(h.events), 0) from admin_hourly h cross join hr
          left join ws_class w on w.workspace_id = h.workspace_id
         where h.hour >= hr.h - interval '24 hours' and h.hour < hr.h and ${KEEP('w')})::text events_24h,
       (select coalesce(sum(h.events), 0) from admin_hourly h cross join hr
          left join ws_class w on w.workspace_id = h.workspace_id
         where h.hour = hr.h - interval '1 hour' and ${KEEP('w')})::text events_last_hour,
       (select coalesce(sum(c.vendor_usd + c.estimated_usd), 0) from cost c left join ws_class w on w.workspace_id = c.workspace_id
         where ${KEEP('w')})::text vendor_mtd_usd,
       (select coalesce(sum(c.estimated_usd), 0) from cost c left join ws_class w on w.workspace_id = c.workspace_id
         where ${KEEP('w')})::text vendor_mtd_estimated_usd,
       (select coalesce(sum(c.unpriced), 0) from cost c left join ws_class w on w.workspace_id = c.workspace_id
         where ${KEEP('w')})::int vendor_mtd_unpriced_calls,
       (select count(*) from ws_class w join admin_workspace_lifetime l on l.workspace_id = w.workspace_id
         where w.deleted_at is null and l.events > 0 and l.last_hour < now() - interval '24 hours' and ${KEEP('w')})::int silent_trackers,
       (select hourly_wm from admin_reporting_state where id = 1) hourly_wm,
       (select backfilled_at from admin_reporting_state where id = 1) backfilled_at`,
    [mode]);
  const [ingest] = await query(
    `select count(*)::int paused from workspaces w where w.ingest_disabled_at is not null`);
  const [rollup] = await query(`select ran_at, outcome from job_runs where job = 'rollup' order by ran_at desc limit 1`);
  const [errs] = await query(`select fingerprints::int, occurrences_seen::text from admin_private.platform_errors_since(now() - interval '24 hours')`);
  const money = await moneySummary({ internal: mode });
  return { mode, row, paused: ingest.paused, rollup: rollup ?? null, errors: errs, money };
}

/** Money for Overview and the trigger tiles: live payments only; refunds, disputes, proposals, fixed costs. */
export async function moneySummary({ internal }) {
  const [m] = await query(
    `with acct as (
       select a.id, coalesce(public.is_internal_account(a.owner_user_id), false) internal
         from billing_accounts a
        where a.stripe_subscription_id is not null and coalesce(a.plan, 'free') <> 'free'),
     last_plan as (
       select distinct on (p.billing_account_id) p.billing_account_id, p.total_cents, p.plan_interval, p.currency, acct.internal
         from payments p join acct on acct.id = p.billing_account_id
        where p.livemode and p.kind = 'plan'
        order by p.billing_account_id, p.paid_at desc)
     select (select count(*) from payments where livemode)::int live_payments,
            (select count(*) from last_plan where not internal)::int paying_customers,
            (select coalesce(json_agg(json_build_object('currency', currency, 'cents', cents) order by currency), '[]'::json)
               from (select currency, round(sum(case when plan_interval = 'year' then total_cents / 12.0 else total_cents end))::bigint cents
                       from last_plan where $1 <> 'exclude' or not internal group by currency) x) mrr,
            (select coalesce(json_agg(json_build_object('currency', currency, 'cents', cents) order by currency), '[]'::json)
               from (select p.currency, sum(p.total_cents - p.refunded_cents)::bigint cents from payments p
                      where p.livemode group by p.currency) y) revenue_all_time,
            (select count(*) from stripe_money_events where event_type = 'charge.refunded')::int refunds,
            (select count(*) from stripe_money_events where event_type = 'charge.dispute.created')::int disputes,
            (select count(*) from admin_money_proposals where status = 'open')::int open_proposals,
            (select count(*) from admin_fixed_costs)::int fixed_cost_rows,
            (select coalesce(json_agg(json_build_object('currency', currency, 'amount', amount) order by currency), '[]'::json)
               from (select currency, round(sum(case when cadence = 'year' then amount / 12 else amount end), 2) amount
                       from admin_fixed_costs
                      where cadence <> 'one_off' and effective_from <= (now() at time zone 'UTC')::date
                        and (effective_to is null or effective_to >= (now() at time zone 'UTC')::date)
                      group by currency) z) fixed_monthly,
            (select value from admin_settings where key = 'paid_plans_opened_on') paid_plans_opened_on`,
    [internal === 'exclude' ? 'exclude' : 'include']);
  return m;
}

// ── tab 2: Workspaces ───────────────────────────────────────────────────────

export async function listWorkspaces({ internal, limit, offset }) {
  const mode = internal === 'exclude' ? 'exclude' : 'include';
  const rows = await query(
    `with ${WS_CLASS}, ${COST_CTE(DAYS30, 'now()')}
     select w.workspace_id id, w.label, w.created_at, w.deleted_at, w.deleted_reason, w.internal, w.treat_as_customer,
            w.billing_account_id, a.plan, a.plan_interval, ws.site_url, ws.ingest_disabled_at,
            coalesce(l.events, 0)::text events_all_time, l.last_hour,
            (select coalesce(sum(h.events), 0) from admin_hourly h
              where h.workspace_id = w.workspace_id and h.hour >= now() - interval '30 days')::text events_30d,
            (select coalesce(sum(c.vendor_usd + c.estimated_usd), 0) from cost c where c.workspace_id = w.workspace_id)::text cost_30d_usd,
            count(*) over ()::int total
       from ws_class w
       left join workspaces ws on ws.id = w.workspace_id
       left join billing_accounts a on a.id = w.billing_account_id
       left join admin_workspace_lifetime l on l.workspace_id = w.workspace_id
      where ${KEEP('w')}
      order by w.deleted_at is not null, w.created_at desc nulls last, w.workspace_id
      limit $2 offset $3`,
    [mode, limit, offset]);
  return { rows: rows.map(({ total, ...r }) => r), total: rows[0]?.total ?? 0 };
}

export async function workspaceDetail(id) {
  const [base] = await query(
    `with ${WS_CLASS}
     select w.workspace_id id, w.label, w.created_at, w.deleted_at, w.deleted_reason, w.internal, w.treat_as_customer,
            w.billing_account_id, w.owner_user_id, a.plan, a.plan_interval, ws.site_url, ws.ingest_disabled_at,
            coalesce(l.events, 0)::text events_all_time, l.first_hour, l.last_hour
       from ws_class w
       left join workspaces ws on ws.id = w.workspace_id
       left join billing_accounts a on a.id = w.billing_account_id
       left join admin_workspace_lifetime l on l.workspace_id = w.workspace_id
      where w.workspace_id = $1::uuid`,
    [id]);
  if (!base) return null;
  const [usage] = await query(
    `select ${SKETCH_COUNT('s.h', 's.c')}::text sessions,
            bool_or(s.c) sessions_estimated
       from admin_hourly a left join lateral (select x.h, a.sessions_cut c from unnest(a.session_ids) x(h)) s on true
      where a.workspace_id = $1 and a.hour >= now() - interval '30 days'`, [id]);
  const [visitors] = await query(
    `select ${SKETCH_COUNT('v.h', 'v.c')}::text visitors, bool_or(v.c) visitors_estimated
       from admin_hourly a left join lateral (select x.h, a.visitors_cut c from unnest(a.visitor_ids) x(h)) v on true
      where a.workspace_id = $1 and a.hour >= now() - interval '30 days'`, [id]);
  const [events30] = await query(
    `select coalesce(sum(events), 0)::text events from admin_hourly where workspace_id = $1 and hour >= now() - interval '30 days'`, [id]);
  const credits = base.billing_account_id ? (await query(
    `select coalesce(sum(amount), 0)::text balance,
            coalesce(-sum(amount) filter (where entry_type in ('spend', 'refund') and period = to_char(now() at time zone 'UTC', 'YYYY-MM')), 0)::text spent_this_month,
            coalesce(sum(amount) filter (where entry_type = 'grant' and period = to_char(now() at time zone 'UTC', 'YYYY-MM')), 0)::text granted_this_month
       from credit_ledger where billing_account_id = $1`, [base.billing_account_id]))[0] : null;
  const costByLane = await query(
    `with ${COST_CTE(DAYS30, 'now()')}
     select lane, origin, sum(vendor_usd)::text vendor_usd, sum(estimated_usd)::text estimated_usd,
            sum(calls)::int calls, sum(unpriced)::int unpriced_calls
       from cost where workspace_id = $1 group by lane, origin order by sum(vendor_usd + estimated_usd) desc`, [id]);
  const payments = base.billing_account_id ? await query(
    `select kind, plan, total_cents::text, refunded_cents::text, currency, livemode, disputed, paid_at
       from payments where billing_account_id = $1 order by paid_at desc limit 20`, [base.billing_account_id]) : [];
  const jobs = await query(
    `select run_type, run_date, status, cost_usd::text, error, created_at, finished_at
       from operator_runs where workspace_id = $1 order by created_at desc limit 20`, [id]);
  const [failed] = await query(
    `select count(*)::int n from operator_runs
      where workspace_id = $1 and status in ('failed', 'failed_fidelity', 'aborted_script', 'halted_budget', 'missed')
        and created_at >= now() - interval '30 days'`, [id]);
  const [api5xx] = await query(
    `select coalesce(sum(calls), 0)::text calls from admin_private.api_server_errors(((now() at time zone 'UTC')::date - 29))
      where workspace_id = $1`, [id]);
  return {
    ...base,
    usage: { window: WINDOWS.last30d, events: events30.events, sessions: usage.sessions, sessionsEstimated: Boolean(usage.sessions_estimated),
      visitors: visitors.visitors, visitorsEstimated: Boolean(visitors.visitors_estimated) },
    credits,
    costByLane,
    payments,
    jobs,
    errors: { window: WINDOWS.last30d, failedJobs: failed.n, api5xx: api5xx.calls },
  };
}

// ── tab 3: Users (people) ───────────────────────────────────────────────────

/** % and _ are literal in the search box. */
export function likePattern(q) {
  return `%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export async function listPeople({ q, limit, offset }) {
  const search = typeof q === 'string' ? q.trim().slice(0, 200) : '';
  const rows = await query(
    `select p.id, p.email, p.created_at, p.last_sign_in_at, p.providers,
            t.kind tag, t.set_at tag_set_at, t.reason tag_reason, public.is_internal_account(p.id) internal,
            coalesce(s.cohort, 'unattributed') attribution, s.provider signup_provider,
            coalesce((select json_agg(json_build_object('id', m.workspace_id, 'label', r.label, 'role', m.role) order by r.label)
                        from workspace_members m
                        left join admin_entity_registry r on r.kind = 'workspace' and r.entity_id = m.workspace_id
                       where m.user_id = p.id and m.removed_at is null), '[]'::json) workspaces,
            count(*) over ()::int total
       from admin_private.auth_people() p
       left join admin_account_tags t on t.user_id = p.id
       left join signup_attributions s on s.user_id = p.id
      where $1 = '' or p.email ilike $2 or p.id::text like $3
      order by p.created_at desc nulls last, p.id
      limit $4 offset $5`,
    [search, likePattern(search), /^[0-9a-f-]+$/i.test(search) ? `${search.toLowerCase()}%` : null, limit, offset]);
  return { rows: rows.map(({ total, ...r }) => r), total: rows[0]?.total ?? 0 };
}

// ── tab 6: Ingestion health ─────────────────────────────────────────────────

export async function ingestionData({ days, zone }) {
  const series = await query(
    `with start as (select (date_trunc('day', now() at time zone $1) - make_interval(days => $2::int - 1)) at time zone $1 s)
     select to_char((h.hour at time zone $1)::date, 'YYYY-MM-DD') as day, sum(h.events)::text events
       from admin_hourly h, start where h.hour >= start.s
      group by 1 order by 1`, [zone, days]);
  const sites = await query(
    `with ${WS_CLASS}
     select w.workspace_id id, w.label, w.internal, ws.ingest_disabled_at, l.events::text events_all_time, l.last_hour,
            (select coalesce(sum(h.events), 0) from admin_hourly h
              where h.workspace_id = w.workspace_id and h.hour >= now() - interval '24 hours')::text events_24h,
            (coalesce(l.events, 0) > 0 and l.last_hour < now() - interval '24 hours') silent,
            coalesce(l.events, 0) = 0 never_received
       from ws_class w
       join workspaces ws on ws.id = w.workspace_id
       left join admin_workspace_lifetime l on l.workspace_id = w.workspace_id
      where w.deleted_at is null
      order by silent desc, l.last_hour desc nulls last`);
  const [state] = await query('select hourly_wm, pass_at, backfilled_at from admin_reporting_state where id = 1');
  const [rollup] = await query(`select ran_at, outcome from job_runs where job = 'rollup' order by ran_at desc limit 1`);
  return { series, sites, state: state ?? null, rollup: rollup ?? null };
}

// ── tab 5: Revenue & costs ──────────────────────────────────────────────────

/** `month` is 'YYYY-MM' (UTC). Revenue rows are live-mode only; the route hides them until one exists. */
export async function revenueData({ month }) {
  const params = [month];
  const from = `(to_date($1, 'YYYY-MM')::timestamp at time zone 'UTC')`;
  const to = `((to_date($1, 'YYYY-MM') + interval '1 month')::timestamp at time zone 'UTC')`;
  const COST = COST_CTE(from, to);
  const paid = `p.livemode and p.paid_at >= (to_date($1, 'YYYY-MM')::timestamp at time zone 'UTC')
    and p.paid_at < ((to_date($1, 'YYYY-MM') + interval '1 month')::timestamp at time zone 'UTC')`;
  const costByLane = await query(
    `with ${COST} select c.lane, c.origin, sum(c.vendor_usd)::text vendor_usd, sum(c.estimated_usd)::text estimated_usd,
            sum(c.calls)::int calls, sum(c.unpriced)::int unpriced_calls
       from cost c where c.day < ((${to}) at time zone 'UTC')::date
      group by c.lane, c.origin order by sum(c.vendor_usd + c.estimated_usd) desc`, params);
  const costByWorkspace = await query(
    `with ${COST} select c.workspace_id id, r.label, r.deleted_at is not null deleted, sum(c.vendor_usd)::text vendor_usd,
            sum(c.estimated_usd)::text estimated_usd, sum(c.unpriced)::int unpriced_calls
       from cost c left join admin_entity_registry r on r.kind = 'workspace' and r.entity_id = c.workspace_id
      where c.day < ((${to}) at time zone 'UTC')::date
      group by c.workspace_id, r.label, r.deleted_at order by sum(c.vendor_usd + c.estimated_usd) desc limit 200`, params);
  const revenueByWorkspace = await query(
    `select p.workspace_id id, r.label, p.currency, sum(p.total_cents - p.refunded_cents)::text cents, count(*)::int payments
       from payments p left join admin_entity_registry r on r.kind = 'workspace' and r.entity_id = p.workspace_id
      where ${paid} group by p.workspace_id, r.label, p.currency order by sum(p.total_cents - p.refunded_cents) desc limit 200`, params);
  const revenueByLane = await query(
    `select p.kind as lane, p.currency, sum(p.total_cents - p.refunded_cents)::text cents, count(*)::int payments
       from payments p where ${paid} group by p.kind, p.currency order by 1, 2`, params);
  const fixedCosts = await query(
    `select id, vendor, description, amount::text, currency, cadence, effective_from::text effective_from,
            effective_to::text effective_to, entered_at from admin_fixed_costs order by effective_from desc, entered_at desc`);
  const proposals = await query(
    `select p.id, p.kind, p.status, p.prefill, p.alert_status, p.created_at, p.decided_at, p.decision_reason, p.decision_result,
            e.event_type, e.amount_cents::text amount_cents, e.currency, e.livemode, p.workspace_id, r.label
       from admin_money_proposals p join stripe_money_events e on e.event_id = p.money_event_id
       left join admin_entity_registry r on r.kind = 'workspace' and r.entity_id = p.workspace_id
      order by p.status <> 'open', p.created_at desc limit 100`);
  const moneyEvents = await query(
    `select e.event_id, e.event_type, e.status, e.amount_cents::text amount_cents, e.currency, e.livemode, e.received_at,
            e.workspace_id, r.label
       from stripe_money_events e left join admin_entity_registry r on r.kind = 'workspace' and r.entity_id = e.workspace_id
      order by e.received_at desc limit 100`);
  const [counts] = await query(
    `select (select count(*) from payments where livemode)::int live_payments,
            (select count(*) from payments where not livemode)::int sandbox_payments,
            (select value from admin_settings where key = 'paid_plans_opened_on') paid_plans_opened_on,
            admin_private.vendor_calls_since() vendor_calls_since`);
  return { costByLane, costByWorkspace, revenueByWorkspace, revenueByLane, fixedCosts, proposals, moneyEvents, counts };
}

