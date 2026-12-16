import type { PgDriver } from './driver';
import type { PlanEntitlements } from './plans';
import { getWorkspacePlan } from './workspace-plan';
import { limitRequiredFor } from './auto-scale';
import { EXTRA_VISITS_FLAG } from './pricing-v2';
import { isFlagOn } from './runtime-flags';

/**
 * 0267 — THE THREE METERS: visits, crawled pages and replays, per billing
 * account per UTC month (pricing spec §1, §2.4, §5.5; owner 2026-10-11).
 *
 * `refreshAccountUsage` counts a month from the source tables and stores the
 * figure in `account_usage_month` — a daily job refreshes the current and the
 * previous month for every account, and a read that needs it fresher can call
 * it directly. `usageMeters` and `replayPolicy` are pure: they turn a stored
 * row and a plan into the states the panel shows and the admission the
 * tracker and the replay door enforce.
 *
 * ENFORCEMENT FOLLOWS THE PAID PHASE. While paid plans are closed everything is
 * counted and shown and nothing is limited (spec §8.8: early-access accounts
 * are sampled from the switch, not before). `enforce` is that switch, passed
 * in by the caller that knows it (PAID_PLANS_OPEN).
 */

/** A session over this many events counts as another visit on the meter (owner, grill Q2). */
export const VISIT_OVERFLOW_EVENTS = 100;
/**
 * Was Free's monthly recording spread (grill Q1). Capture no longer reads it (every visit, owner 2026-10-20); kept only
 * for the pricing/tier wording that still names it, which Pane 8's pricing sweep removes.
 */
export const FREE_REPLAY_SPREAD_PER_MONTH = 500;

export interface AccountUsage {
  visits: number;
  pages: number;
  replays: number;
}

export interface AccountUsageRow extends AccountUsage {
  account_id: string;
  /** 0347: each site's visits this month, {workspace id: visits}, summing to `visits`. */
  site_visits: Record<string, number>;
  /** First day of the UTC month, as YYYY-MM-DD. */
  month: string;
  computed_at: string;
}

export type MeterState = 'ok' | 'near' | 'over' | 'double';

export interface Meter {
  used: number;
  /** null = this tier has no quota for this meter: counted, never limited. */
  quota: number | null;
  /** Whole percent of the quota used; null without a quota. Not capped. */
  percent: number | null;
  state: MeterState;
}

export interface ReplayPolicy {
  state: 'on' | 'sampled' | 'paused';
  /** The share of visitors whose sessions are recorded, 0–1. */
  rate: number;
  reason?: 'hard_stop' | 'visits_2x';
}

/** Pricing v2 V4 (behind PRICING_V2): the site asking, and every site's visits this month. */
export interface ReplayV2 {
  on: boolean;
  workspaceId: string;
  siteVisits: Record<string, number>;
}

export interface MeterInput {
  /** null = no plan on file (0131: nobody has said): counted, never limited. */
  plan: PlanEntitlements | null;
  usage: AccountUsage;
  prevMonthVisits: number;
  enforce: boolean;
  v2?: ReplayV2;
  /** On extra visits (onExtraVisits): never paused (owner Q74). */
  extraVisits?: boolean;
}

/** The first day of the UTC month `at` falls in, as YYYY-MM-DD. */
export function utcMonth(at: Date): string {
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

/** The month before `month` (YYYY-MM-01). */
export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return utcMonth(new Date(Date.UTC(y, m - 2, 1)));
}

function meter(used: number, quota: number | null): Meter {
  if (quota === null || quota <= 0) return { used, quota: null, percent: null, state: 'ok' };
  const percent = Math.floor((used / quota) * 100);
  const state: MeterState = percent >= 200 ? 'double' : percent >= 100 ? 'over' : percent >= 80 ? 'near' : 'ok';
  return { used, quota, percent, state };
}

/**
 * CVL-447, OWNER DECISION 2026-10-22: recording pauses once the account passes TWICE its plan's monthly visits, and
 * starts again on the 1st (UTC). Visits keep counting and every other feature carries on ("tracking never stops").
 * Up to that line every visit is recorded (owner 2026-10-20); the per-site daily safety net stays. No plan on file,
 * a tier with no visit quota, and the closed phase (enforce false) are never paused.
 * OWNER Q74 (2026-11-01): "Extra visits include everything that visit include, replays and all": an account on extra
 * visits is never paused (`extraVisits`, from onExtraVisits).
 */
export function replayPolicy(input: MeterInput): ReplayPolicy {
  if (input.extraVisits) return { state: 'on', rate: 1 };
  const quota = input.enforce ? input.plan?.visitsPerMonth ?? null : null;
  if (quota !== null && quota > 0 && input.usage.visits > 2 * quota) return { state: 'paused', rate: 0, reason: 'visits_2x' };
  return { state: 'on', rate: 1 };
}

/**
 * OWNER DECISION 2026-10-20: the per-site daily recording SAFETY NET, an abuse limit and not a plan limit (as
 * [removed when published: a note that named a real site or a private business detail]
 * visit. A Free tag pasted on a huge site, or a scripted flood past the bot rules, stops here; the Recordings room
 * says so (replay-sql.mjs cappedToday, which repeats this number).
 */
export const REPLAY_SITE_DAY_CAP = 50_000;

/**
 * Whether the site has started `cap` recordings this UTC day. Counts at most `cap` rows of
 * [removed when published: a note that named a real site or a private business detail]
 * a per-site day counter row (as heatmap_site_day) if new recordings ever reach hundreds a second on one site.
 */
export async function recordingsCapped(db: PgDriver, workspaceId: string, now = new Date(), cap = REPLAY_SITE_DAY_CAP): Promise<boolean> {
  const day = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
  const [row] = await db.query<{ n: number }>(
    `select count(*)::int n from (select 1 from replay_recordings where workspace_id = $1 and started_at >= $2::timestamptz limit $3) c`,
    [workspaceId, day, cap],
  );
  return Number(row?.n ?? 0) >= cap;
}

export function usageMeters(input: MeterInput): { visits: Meter; pages: Meter; replays: Meter & { policy: ReplayPolicy } } {
  const { plan, usage, enforce } = input;
  const policy = replayPolicy(input);
  return {
    visits: meter(usage.visits, enforce ? plan?.visitsPerMonth ?? null : null),
    pages: meter(usage.pages, enforce ? plan?.pagesPerMonth ?? null : null),
    // Recordings are counted, never limited (owner 2026-10-20).
    replays: { ...meter(usage.replays, null), policy },
  };
}

const ROW = `account_id::text, month::text, visits, pages, replays, site_visits, computed_at::text`;

/** The stored figure for an account's month, or null when nothing counted it yet. */
export async function accountUsageMonth(db: PgDriver, accountId: string, month: string): Promise<AccountUsageRow | null> {
  const rows = await db.query<AccountUsageRow>(
    `select ${ROW} from account_usage_month where account_id = $1 and month = $2::date`,
    [accountId, month],
  );
  return rows[0] ?? null;
}

/** The month after `month` (YYYY-MM-01). */
export function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return utcMonth(new Date(Date.UTC(y, m, 1)));
}

/**
 * THE THREE COUNTS FOR AN ACCOUNT BETWEEN TWO DAYS ($2 inclusive, $3
 * exclusive), from the source tables. Visits are sessions started in the
 * window across the account's sites, plus one per session over
 * VISIT_OVERFLOW_EVENTS ($4); pages are the crawled pages that count against
 * the quota, counted the way the page charge counts them (0245/0265);
 * replays are recordings started in the window. One text, two readers: the
 * month refresh below and the 30-day "fits your usage" basis (billing-page.ts).
 */
const USAGE_CTES = `with ws as (select id from workspaces where billing_account_id = $1),
          span as (select $2::date as from_day, $3::date as to_day),
          sv as (select s.workspace_id, count(*)::int + (count(*) filter (where s.event_count > $4))::int as visits
                  from sessions s join ws on ws.id = s.workspace_id, span
                 where s.started_at >= span.from_day and s.started_at < span.to_day
                   and s.is_visit -- CVL-340 Q2: only visits are billed
                   -- CVL-590 (owner 2026-10-31, "bill like Home"): the visits Home counts (summary-sql.mjs VISIT,
                   -- sess_all): never a likely bot, never the team's own. Held equal by usage-meter-like-home-cvl590.
                   and not s.likely_bot and not s.is_internal
                 group by s.workspace_id),
          v as (select coalesce(sum(sv.visits), 0)::int as visits,
                       coalesce(jsonb_object_agg(sv.workspace_id::text, sv.visits) filter (where sv.workspace_id is not null), '{}'::jsonb) as site_visits
                  from sv),
          p1 as (select coalesce(sum(least(coalesce((r.summary ->> 'rows')::int, 0),
                                           coalesce((r.summary -> 'run' -> 'config' ->> 'maxPages')::int, (r.summary ->> 'rows')::int, 0))), 0)::int as pages
                   from seo_audit_runs r join ws on ws.id = r.workspace_id, span
                  where r.provider = 'spider' and r.source = 'app' and r.status = 'done'
                    and coalesce(r.counts_against_quota, true)
                    and r.finished_at >= span.from_day and r.finished_at < span.to_day),
          p2 as (select coalesce(sum(least(coalesce(c.pages_crawled, 0), c.max_pages)), 0)::int as pages
                   from crawl_jobs c join ws on ws.id = c.workspace_id, span
                  where c.status in ('done', 'failed', 'cancelled')
                    and not c.free_scan -- 0499: the free scan uses none of the plan's pages
                    and c.finished_at >= span.from_day and c.finished_at < span.to_day),
          r as (select count(*)::int as replays
                  from replay_recordings rr join ws on ws.id = rr.workspace_id, span
                 where rr.started_at >= span.from_day and rr.started_at < span.to_day)`;

/** Read-only: the counts for any window of whole UTC days. Nothing is stored. */
export async function countAccountUsage(db: PgDriver, accountId: string, fromDay: string, toDay: string): Promise<AccountUsage> {
  const rows = await db.query<{ visits: number | string; pages: number | string; replays: number | string }>(
    `${USAGE_CTES} select v.visits, (p1.pages + p2.pages)::int as pages, r.replays from v, p1, p2, r`,
    [accountId, fromDay, toDay, VISIT_OVERFLOW_EVENTS],
  );
  const r = rows[0];
  return { visits: Number(r?.visits ?? 0), pages: Number(r?.pages ?? 0), replays: Number(r?.replays ?? 0) };
}

/** Count the month from the source tables and store it (upsert). */
export async function refreshAccountUsage(db: PgDriver, accountId: string, month: string): Promise<AccountUsageRow> {
  const rows = await db.query<AccountUsageRow>(
    `${USAGE_CTES}
     insert into account_usage_month (account_id, month, visits, pages, replays, site_visits, computed_at)
     select $1, $2::date, v.visits, p1.pages + p2.pages, r.replays, v.site_visits, now() from v, p1, p2, r
     on conflict (account_id, month) do update
       set visits = excluded.visits, pages = excluded.pages, replays = excluded.replays, site_visits = excluded.site_visits, computed_at = now()
     returning ${ROW}`,
    [accountId, month, nextMonth(month), VISIT_OVERFLOW_EVENTS],
  );
  return rows[0]!;
}

/**
 * What the tracker's config and the replay door ask: may this site's visitors be recorded right now (CVL-447). Read
 * from the account's stored month (the meter the bill counts) and the plan in force: a comp at its step, a Shopify
 * account by its Shopify plan. A new month has no row until the daily count runs, so recording starts again at
 * 00:00 UTC on the 1st. ponytail: the stored row is as fresh as the daily job (00:20 UTC) or the owner's last usage
 * read, so a pause can land up to a day late; run usage-counters hourly if that day of recordings ever matters.
 */
export async function replayAdmission(
  db: PgDriver,
  workspaceId: string,
  opts: { enforce: boolean; now?: Date },
): Promise<ReplayPolicy> {
  if (!opts.enforce) return { state: 'on', rate: 1 };
  const plan = await getWorkspacePlan(db, workspaceId);
  const [acct] = await db.query<{ id: string | null }>('select billing_account_id::text as id from workspaces where id = $1', [workspaceId]);
  if (plan.entitlements === null || !acct?.id) return { state: 'on', rate: 1 };
  const current = await accountUsageMonth(db, acct.id, utcMonth(opts.now ?? new Date()));
  const input: MeterInput = { plan: plan.entitlements, usage: current ?? { visits: 0, pages: 0, replays: 0 }, prevMonthVisits: 0, enforce: true };
  const policy = replayPolicy(input);
  // Read only when it would pause: the door is hot, and extra visits matter only past twice the plan.
  return policy.state === 'paused' ? replayPolicy({ ...input, extraVisits: await onExtraVisits(db, workspaceId) }) : policy;
}

/**
 * Owner Q74: whether this site's account is on extra visits, as the visits meter email decides it
 * (lifecycle-email-sweep.ts): the runtime flag extra_visits on, and auto-scale.ts LIMIT_REQUIRED_WHERE (a monthly
 * Stripe subscription on the top step, never a comp, yearly or Shopify-billed). The one copy of the rule is there.
 */
export async function onExtraVisits(db: PgDriver, workspaceId: string): Promise<boolean> {
  return (await isFlagOn(db as never, EXTRA_VISITS_FLAG)) && (await limitRequiredFor(db, workspaceId));
}

/** Every account with at least one site: what the daily job walks. */
export async function accountIds(db: PgDriver): Promise<string[]> {
  const rows = await db.query<{ id: string }>(`select distinct billing_account_id::text as id from workspaces where billing_account_id is not null`);
  return rows.map((r) => r.id);
}
