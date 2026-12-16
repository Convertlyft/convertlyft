/**
 * THE CHECK RULES (spine PR4, owner-approved 2026-10-16): money, vendors, email, the heatmap
 * capture and the security signals. Each reads its own facts with one query, says which subjects
 * are true right now, and ops-alerter-checks.ts keeps the state (the rule's own fires, like the
 * spine's) and sends.
 *
 * SEVERITY. 'page' sends to the ops bot when a subject opens and again when it recovers;
 * 'digest' is recorded only (delivery 'recorded') and counted in the 04:00 UTC daily summary.
 * CADENCE. A rule may declare `everyMinutes`; it is then judged at most that often, on the
 * existing ops_alert_cursors row named after it, and its subjects stay as they were in between.
 *
 * THE NUMBERS. Ledger, spend, vendor and email thresholds are the owner's (alert-gap review,
 * 2026-10-16). The signal thresholds were proposed by this lane and approved by the release
 * coordinator the same day; Stripe live pages on the first hit, test mode never pages.
 *
 * WHAT A MESSAGE MAY CARRY (R21): counts, opaque ids, vendor and signal names. Never a domain,
 * an address or an IP.
 */
import { BLOAT_FACTOR, BLOAT_MIN_INDEX_BYTES, BLOAT_TOP, GROWTH_MAX_BYTES_A_WEEK, GROWTH_TABLE, SIZE_CHECK_EVERY_MINUTES, weeklySizeHits } from './db-size-check';
import { GUARD_LEFT_SHARE, GUARD_MIN_STARTS, GUARD_SENT_SHARE, formsGuard } from './forms-guard';
import type { PgDriver } from './driver';
import { WEEKLY_OVERDUE_DAYS } from './todos-check';
import { PRO_STEPS } from './pricing-v2';
import { ENDPOINT_LINES, endpointHealth, type AuditOp, type RouteTimingRow } from './ops-health';
import { askEnabled } from './ask-switch';
import { DEEP_HEALTH_ROUTE } from './route-timing';
import { BASELINE_RISE_DAYS, OLD_BROWSER_STATE_JOBS, TRACKER_BROWSERS } from './old-browser-bots';
import { ROOM_SLOW_MIN_N, ROOM_SLOW_MS, ROOM_SLOW_SQL } from './room-speed-sql.mjs';

/** CVL-388 S1: the share of a Pro step's monthly price an account's rank checks may cost before it alerts. */
export const RANK_SPEND_SHARE = 0.25;
/* [removed when published: a note that named a real site or a private business detail] */
export const RANK_SPEND_CAP_NO_STEP_USD = Math.min(...PRO_STEPS.map((s) => s.priceUsdMonthly).filter((p) => p > 0)) * RANK_SPEND_SHARE;

export type CheckSeverity = 'page' | 'digest';

export interface CheckHit {
  subject: string;
  text: string;
  /** CVL-863 B3: id prefix → domain, written in by the Telegram sender only. */
  names?: Record<string, string>;
}

export interface CheckRule {
  id: string;
  name: string;
  severity: CheckSeverity;
  everyMinutes?: number;
  /** When it fires, in plain words with its numbers (the Alerts tab reads this). */
  trigger: string;
  read: (db: PgDriver, now: Date) => Promise<CheckHit[]>;
}

const iso = (d: Date) => d.toISOString();
const minus = (d: Date, minutes: number) => new Date(d.getTime() - minutes * 60000);

export const SPEND_SPIKE_FACTOR = 5;
export const SPEND_SPIKE_MIN_CREDITS = 500;
/** CVL-956 (owner, 17 Nov): left out of workspace_spend_spike. The automatic SEO chain runs at most once a day per
 *  site and every paid step already passes budgetGate's daily caps, so its burst is not a spike. */
export const SPEND_SPIKE_SKIPS = ['run:seo_flow_auto'];
export const VENDOR_ERROR_MIN = 3;
export const VENDOR_ERROR_WINDOW_MINUTES = 15;
export const EMAIL_FAILED_MIN = 5;
/** Decision A (2026-10-17): a nightly rollup-parity run longer than this is a digest item. */
export const PARITY_SLOW_MS = 15 * 60_000;
/** CVL-444 S4: a site's crawl to-dos older than this missed both Monday's weekly run and the crawl pass. */
export const SEO_TODOS_STALE_DAYS = 8;
/** CVL-921 S7 (owner 15 Nov): a busy site is one with over this many visits in the last 7 days; one with no weekly check pages. */
export const BUSY_SITE_WEEK_VISITS = 10_000;
/** The owner's default platform spend ceiling when ops_alert_settings has none (USD per UTC day). */
export const DEFAULT_PLATFORM_SPEND_USD = 25;

/** A signal (server-errors.ts captureSignal) counted over a window; `min` occurrences open it. */
export interface SignalRule {
  id: string;
  name: string;
  match: RegExp;
  /** The signal(s) in words, for the Alerts tab. */
  what: string;
  min: number;
  windowMinutes: number;
  /** CVL-400: after a RECOVERED, the same subject does not page again for this long. */
  cooldownHours?: number;
}

// No rule for the production-database guard (prod-db-guard.ts): it only ever refuses in a preview or
// staging deployment, whose errors go to that deployment's own sink, never production's, so a page
// rule here could never see it. Its refusal throws loudly where it happens instead.
export const SIGNAL_RULES: readonly SignalRule[] = [
  // CVL-400 row 28: payments switched off by a sandbox key in production, or a signed event of the other mode dropped on a live deployment.
  // CVL-400 row 16 review: a 6 h cooldown, as for bad signatures — an anonymous POST to a live deployment with no
  // webhook secret would otherwise page every quiet cycle; the first page is the signal.
  { id: 'stripe_key_mode', name: 'Stripe key or event in the wrong mode (live)', match: /^stripe\.(test_key_in_production|webhook\.mode_mismatch\.live|webhook\.not_configured\.live)$/, what: 'production holds a test key, a live delivery found payments not configured, or a live deployment dropped an event of the other mode', min: 1, windowMinutes: 15, cooldownHours: 6 },
  { id: 'stripe_webhook_live', name: 'Stripe webhook failing (live)', match: /^stripe\.webhook\.not_applied\.live$/, what: 'live-mode Stripe webhook signed but not applied', min: 1, windowMinutes: 15 },
  // CVL-400 (owner 2026-10-21): anyone can POST a bad signature to the live deployment, so one is not a
  // page; three in 15 minutes is (a real signing-secret mix-up fails every Stripe delivery). "Live" is
  // the deployment's KEY, never the unsigned body. LATENCY: Stripe retries one failed event with
  // backoff (minutes, then hours), so a wrong secret on a quiet account may take until three events or
  // retries land inside 15 min — up to hours at very low volume; busy hours page within minutes. A
  // 6 h cooldown after RECOVERED keeps three forged POSTs every 15 min from paging each cycle.
  { id: 'stripe_webhook_live_bad_signature', name: 'Stripe webhook badly signed (live)', match: /^stripe\.webhook\.bad_signature\.live$/, what: 'Stripe webhook deliveries to the live deployment refused for their signature', min: 3, windowMinutes: 15, cooldownHours: 6 },
  { id: 'cross_workspace_refusals', name: 'Cross-workspace refusals', match: /^authz\.cross_workspace_refused$/, what: 'requests refused for a workspace the caller is not in', min: 20, windowMinutes: 15 },
  { id: 'ssrf_refusals', name: 'Blocked internal-address fetches', match: /^ssrf\.refused$/, what: 'fetches refused for resolving to an internal address', min: 5, windowMinutes: 15 },
  { id: 'token_mint_volume', name: 'Access tokens minted', match: /^mcp\.token_minted$/, what: 'access tokens minted', min: 21, windowMinutes: 60 },
  // CVL-388 QA-054: a room's read refused for time ("too many visits … to load quickly"), per room × site
  // (`read.refused.<route>.<site id prefix>`): a site that keeps refusing must not go unnoticed now that refusals are
  // warnings, not errors (CVA-7). CVL-863 B4 (owner 10 Nov): one refusal on a site whose rollup is ready pages, once a
  // day per room × site; a site still building refuses by design and is left out (ops-alerter-checks.ts readyOnly).
  { id: 'read_refused', name: 'Reads refused for time', match: /^read\.refused\./, what: 'slow reads refused on a ready site (the room said "too many visits to load quickly")', min: 1, windowMinutes: 60, cooldownHours: 24 },
];

/** True when a signal class is judged by a page rule here, so the NEW-fingerprint rule leaves it alone. */
export function pagedSignal(signal: string | null | undefined): boolean {
  return Boolean(signal) && SIGNAL_RULES.some((r) => r.match.test(signal!));
}

export interface SignalRow {
  signal: string;
  fingerprint: string;
  firstSeen: string;
  lastSeen: string;
  count: number;
}

/**
 * Occurrences inside the window: the whole count when the fingerprint was born inside it, else
 * the growth since the newest snapshot at or before the window's start. With no such snapshot a
 * fingerprint seen inside the window counts as at least one (enough for a first-hit rule, never
 * enough to cross a volume threshold on a guess).
 */
export function signalGrowth(
  row: SignalRow,
  snapshots: ReadonlyArray<{ fingerprint: string; at: string; count: number }>,
  now: Date,
  windowMinutes: number,
): number {
  const from = now.getTime() - windowMinutes * 60000;
  if (Date.parse(row.lastSeen) < from) return 0;
  if (Date.parse(row.firstSeen) >= from) return row.count;
  const base = snapshots
    .filter((s) => s.fingerprint === row.fingerprint && Date.parse(s.at) <= from)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  return base ? Math.max(0, row.count - base.count) : 1;
}

/** Which signal rules are true, from rows and snapshots already read. Pure. */
export function judgeSignals(
  rows: readonly SignalRow[],
  snapshots: ReadonlyArray<{ fingerprint: string; at: string; count: number }>,
  now: Date,
): Array<{ rule: SignalRule; hit: CheckHit }> {
  const out: Array<{ rule: SignalRule; hit: CheckHit }> = [];
  for (const rule of SIGNAL_RULES) {
    const by = new Map<string, number>();
    for (const r of rows) {
      if (!rule.match.test(r.signal)) continue;
      by.set(r.signal, (by.get(r.signal) ?? 0) + signalGrowth(r, snapshots, now, rule.windowMinutes));
    }
    for (const [signal, n] of [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (n < rule.min) continue;
      out.push({ rule, hit: { subject: signal, text: `${signal}: ${n} in the last ${rule.windowMinutes} min (opens at ${rule.min}).` } });
    }
  }
  return out;
}

/**
 * CVL-380: the Health tab's endpoint judge (ops-health.ts endpointHealth) pages on what it marks
 * failing, so the alert and the tab's red never disagree. Slow is the tab's warning, never a page.
 * The floor keeps a 1-in-3 blip quiet: a failing route needs this many server errors to page.
 */
export const ENDPOINT_PAGE_MIN_5XX = 5;

/**
 * CVL-442 S12 (owner ruling 3): under this buffer cache hit rate over a day, the database compute
 * moves up one size. pg_stat_database's counters run from the last stats reset (91.7% since 07-24),
 * so the rate is the change between two of the alerter's own snapshots a day apart.
 */
export const CACHE_HIT_MIN = 0.9;
export const CACHE_HIT_WINDOW_HOURS = 24;

export interface BlockSnapshot {
  at: string;
  hit: number;
  read: number;
  reset: string | null;
}

/** Hits over hits plus reads between `base` and `newest`; null with no base, across a stats reset, or with no blocks at all. */
export function cacheHitRate(newest: BlockSnapshot, base: BlockSnapshot | null): number | null {
  if (!base || newest.reset !== base.reset) return null;
  const hit = newest.hit - base.hit;
  const read = newest.read - base.read;
  if (hit < 0 || read < 0 || hit + read === 0) return null;
  return hit / (hit + read);
}

export const CHECK_RULES: readonly CheckRule[] = [
  {
    // CVL-444 S4: What to do's crawl to-dos are re-read on Monday's weekly run (insight-cron) and, with
    // seo_todos_on_crawl, when a crawl lands (CVL-530's after-crawl check, scripts/insight/after-crawl.ts). Both stamp
    // todo_source_checks 'insights'; a site whose stamp is older than the floor missed both. A site crawled for the
    // first time within the floor is not yet due. Only while seo_todos_on_crawl is on (S4 review): off, nothing pages.
    id: 'seo_todos_stale', name: 'SEO to-dos not refreshed', severity: 'page', everyMinutes: 1440,
    trigger: `A workspace with a finished full crawl whose to-dos were last synced from the insight engine over ${SEO_TODOS_STALE_DAYS} days ago, or never, though its first full crawl finished over ${SEO_TODOS_STALE_DAYS} days ago (todo_source_checks 'insights' last_ok_at).`,
    read: async (db, now) => {
      const [flag] = await db.query<{ on: boolean }>(`select coalesce(bool_or(enabled), false) as on from runtime_flags where name = 'seo_todos_on_crawl'`);
      if (!flag?.on) return [];
      const cutoff = iso(minus(now, SEO_TODOS_STALE_DAYS * 1440));
      return (await db.query<{ ws: string; at: string | null }>(
        `select c.workspace_id::text as ws, k.last_ok_at::text as at
           from (select workspace_id from seo_audit_runs
                  where status = 'done' and source <> 'list' and finished_at is not null and finished_at <= $2
                  group by workspace_id having min(finished_at) < $1) c
           left join todo_source_checks k on k.workspace_id = c.workspace_id and k.source = 'insights'
          where k.last_ok_at is null or k.last_ok_at < $1
          order by 1`, [cutoff, iso(now)])).map((r) => ({
        subject: r.ws,
        text: `Workspace ${r.ws}: its SEO to-dos were last refreshed ${r.at ? `at ${r.at}` : 'never'}, over ${SEO_TODOS_STALE_DAYS} days ago. Check the insight-weekly and insights-after-crawl runs.`,
      }));
    },
  },
  {
    // [removed when published: a note that named a real site or a private business detail]
    // was last checked on 26 Oct, the other never). A busy site whose last weekly run (insight_runs 'weekly'; a
    // crawl-day top-up is not a review, CVL-530) is over WEEKLY_OVERDUE_DAYS old, or that never had one, pages. Visits
    // are counted as Home counts them (monday-blocks.ts HOME_VISIT). One read a day: a 7-day count of sessions by site.
    id: 'weekly_check_stale', name: 'Busy site not checked', severity: 'page', everyMinutes: 1440,
    trigger: `A site with over ${BUSY_SITE_WEEK_VISITS.toLocaleString('en-US')} visits in the last 7 days whose weekly check (insight_runs, run_kind weekly) last ran over ${WEEKLY_OVERDUE_DAYS} days ago, or never.`,
    read: async (db, now) => (await db.query<{ ws: string; n: number; at: string | null }>(
      `select v.ws, v.n, to_char(r.at at time zone 'UTC', 'YYYY-MM-DD') as at
         from (select workspace_id::text as ws, count(*)::int as n from sessions
                where started_at >= $1 and started_at < $2 and not is_internal and is_visit and not likely_bot
                group by 1 having count(*) > ${BUSY_SITE_WEEK_VISITS}) v
         left join lateral (select max(computed_at) as at from insight_runs i
                             where i.workspace_id::text = v.ws and i.run_kind = 'weekly') r on true
        where r.at is null or r.at < $3
        order by 1`, [iso(minus(now, 7 * 1440)), iso(now), iso(minus(now, WEEKLY_OVERDUE_DAYS * 1440))])).map((r) => ({
      subject: r.ws,
      text: `Workspace ${r.ws}: ${Number(r.n).toLocaleString('en-US')} visits in the last 7 days, and its weekly check ${r.at ? `last ran at ${r.at}, over ${WEEKLY_OVERDUE_DAYS} days ago` : 'never ran'}. Check the insight-weekly run.`,
    })),
  },
  {
    // CVL-388 S1: the weekly top-100 pass and a free Check now cost Convertlyft; this says when an
    // account's rank checks outgrow what its step pays. CVL-482 1.13 (owner Q16): per SITE — a site whose own rank
    // checks pass the line is named (subject = the site); an account is named only when none of its sites passes
    // it alone but their total does (an agency's many small sites).
    id: 'rank_spend_quarter', name: 'Rank checks past a quarter of the price', severity: 'digest', everyMinutes: 1440,
    trigger: 'A site spent more than 25% of its account\'s Pro step monthly price on rank checks this UTC month (or, on an account with no step — the owner\'s own sites — more than a quarter of the cheapest step); an account is named instead when only its sites together pass it (the nightly batch and Check now, whoever pays; vendor_calls).',
    read: async (db, now) => {
      const month = `${now.toISOString().slice(0, 7)}-01T00:00:00Z`;
      const rows = await db.query<{ account: string; site: string | null; usd: string; visits: number | null; plan: string | null }>(
        `select v.account_id::text as account, v.workspace_id::text as site, sum(v.cost_usd)::text as usd, a.plan_visits as visits, public.cvl_effective_plan(a.id) as plan
           from vendor_calls v join billing_accounts a on a.id = v.account_id
          where v.created_at >= $1::timestamptz and v.created_at <= $2 and v.cost_usd > 0
            and (v.action_kind = 'rank-check' or v.feature = 'run:seo_rank_batch')
          group by v.account_id, v.workspace_id, a.plan_visits, a.id`, [month, iso(now)]);
      /** The line for one account's spend, in words ("30% of its $49 step price"), or null under it. */
      const over = (usd: number, r: (typeof rows)[number]): string | null => {
        const step = r.plan === 'pro' ? PRO_STEPS.find((s) => s.visits === r.visits) : undefined;
        // [removed when published: a note that named a real site or a private business detail]
        if (!step || !(step.priceUsdMonthly > 0)) {
          return usd > RANK_SPEND_CAP_NO_STEP_USD ? `past the $${RANK_SPEND_CAP_NO_STEP_USD.toFixed(2)} cap for an account with no step (a quarter of the cheapest step)` : null;
        }
        const share = usd / step.priceUsdMonthly;
        return share > RANK_SPEND_SHARE ? `${Math.round(share * 100)}% of its $${step.priceUsdMonthly} step price` : null;
      };
      const hits: CheckHit[] = [];
      for (const account of new Set(rows.map((r) => r.account))) {
        const sites = rows.filter((r) => r.account === account);
        const named = sites.flatMap((r) => {
          const usd = Number(r.usd);
          const line = r.site ? over(usd, r) : null;
          return line ? [{ subject: `site:${r.site}`, text: `Site ${r.site}: rank checks cost $${usd.toFixed(2)} this month, ${line} (account ${account}).` }] : [];
        });
        if (named.length) { hits.push(...named); continue; }
        const usd = sites.reduce((t, r) => t + Number(r.usd), 0);
        const line = over(usd, sites[0]!);
        if (line) hits.push({ subject: account, text: `Account ${account}: rank checks cost $${usd.toFixed(2)} this month across its sites, ${line}.` });
      }
      return hits;
    },
  },
  {
    id: 'endpoint_broken', name: 'Endpoint failing', severity: 'page',
    trigger: `The Health tab marks a route or API/MCP operation failing: server errors at or over ${ENDPOINT_LINES.failShare5xx * 100}% of its requests (the route-timing job's last 24 h of Vercel logs; api_audit's last 24 h), at least ${ENDPOINT_PAGE_MIN_5XX} of them.`,
    read: async (db, now) => {
      const [t] = await db.query<{ ran_at: string; routes: RouteTimingRow[] | null }>(
        `select ran_at, counts->'routes' as routes from job_runs where job = 'route-timing' and outcome = 'ok' and ran_at <= $1 order by ran_at desc limit 1`,
        [iso(now)]);
      const ops = await db.query<AuditOp>(
        `select surface, operation, count(*)::int as calls,
                (count(*) filter (where status between 400 and 499))::int as s4xx,
                (count(*) filter (where status >= 500))::int as s5xx,
                percentile_disc(0.95) within group (order by duration_ms)::int as p95_ms
           from api_audit where at > $1 and at <= $2 group by surface, operation`,
        [iso(minus(now, 1440)), iso(now)]);
      const timing = t?.routes ? { at: new Date(t.ran_at).toISOString(), routes: t.routes } : null;
      // CVA-127: deep health's 503s report other jobs' heartbeats, which rollup_lag and job_missed page on.
      // CVL-811 (CVA-152): The Chat's doors pass while Ask is switched off: their 503s are ask_off, not a failure.
      const h = endpointHealth((timing?.routes ?? []).map((r) => r.route).filter((r) => r !== DEEP_HEALTH_ROUTE), timing, ops, { askOff: !askEnabled(process.env) });
      return [
        ...h.routes.filter((r) => r.status === 'fail' && (r.errors5xx ?? 0) >= ENDPOINT_PAGE_MIN_5XX)
          .map((r) => ({ subject: r.route, text: `${r.route}: ${r.detail} (route-timing run ${timing!.at}). Health tab → Endpoints.` })),
        ...h.operations.filter((o) => o.status === 'fail' && o.s5xx >= ENDPOINT_PAGE_MIN_5XX)
          .map((o) => ({ subject: `${o.surface}:${o.operation}`, text: `${o.surface} ${o.operation}: ${o.detail} (api_audit, last 24 h). Health tab → Endpoints.` })),
      ];
    },
  },
  {
    // CVL-400 row 11 (0447): a plan change whose outcome Stripe never confirmed is HELD, never dropped
    // (it is money). The first hold is a warning signal (billing.plan_change_stuck, daily summary);
    // one held over a day pages, so a person settles it.
    id: 'plan_change_stuck', name: 'Plan change held unconfirmed', severity: 'page',
    trigger: 'An account has held a plan change unconfirmed for over 24 h: Stripe never confirmed the outcome (billing_accounts.plan_change_held_since, kept across reclaims).',
    read: async (db, now) => (await db.query<{ subject: string; since: string }>(
      `select id::text as subject, plan_change_held_since::text as since from billing_accounts
        where plan_change_at is not null and plan_change_held_since is not null and plan_change_held_since < $1`,
      [iso(minus(now, 1440))])).map((r) => ({
      subject: r.subject, text: `Account ${r.subject}: a plan change has been held unconfirmed since ${r.since}. Read the subscription on Stripe and settle it.`,
    })),
  },
  {
    id: 'workspace_spend_spike', name: 'Workspace spend spike', severity: 'page',
    trigger: `A workspace spent over ${SPEND_SPIKE_MIN_CREDITS} credits in the last hour AND over ${SPEND_SPIKE_FACTOR}x its hourly mean of the 7 days before (credit_ledger spend, not ${SPEND_SPIKE_SKIPS.join(', ')}).`,
    read: async (db, now) => (await db.query<{ ws: string; n: number; mean: number }>(
      `with h as (select workspace_id, sum(-amount) as n from credit_ledger
                   where entry_type = 'spend' and workspace_id is not null and action <> all($6::text[]) and created_at > $1 and created_at <= $2 group by 1),
            w as (select workspace_id, sum(-amount) / 168.0 as mean from credit_ledger
                   where entry_type = 'spend' and workspace_id is not null and action <> all($6::text[]) and created_at > $3 and created_at <= $1 group by 1)
       select h.workspace_id::text as ws, h.n::int as n, coalesce(w.mean, 0)::float8 as mean
         from h left join w using (workspace_id) where h.n > $4 and h.n > $5 * coalesce(w.mean, 0)`,
      [iso(minus(now, 60)), iso(now), iso(minus(now, 60 + 7 * 1440)), SPEND_SPIKE_MIN_CREDITS, SPEND_SPIKE_FACTOR, SPEND_SPIKE_SKIPS])).map((r) => ({
      subject: r.ws, text: `Workspace ${r.ws}: ${r.n} credits spent in the last hour; its 7-day hourly mean is ${Math.round(Number(r.mean))}.`,
    })),
  },
  {
    id: 'vendor_errors', name: 'Vendor errors', severity: 'page',
    trigger: `A paid vendor answered 429 or 5xx ${VENDOR_ERROR_MIN} or more times in ${VENDOR_ERROR_WINDOW_MINUTES} min (vendor_calls).`,
    read: async (db, now) => (await db.query<{ vendor: string; n: number }>(
      `select vendor, count(*)::int as n from vendor_calls
        where (status = 'http_429' or status ~ '^http_5[0-9][0-9]$') and created_at > $1 and created_at <= $2
        group by vendor having count(*) >= $3`,
      [iso(minus(now, VENDOR_ERROR_WINDOW_MINUTES)), iso(now), VENDOR_ERROR_MIN])).map((r) => ({
      subject: r.vendor, text: `${r.vendor}: ${r.n} answers of 429 or 5xx in the last ${VENDOR_ERROR_WINDOW_MINUTES} min.`,
    })),
  },
  {
    id: 'email_failed', name: 'Email sends failing', severity: 'page',
    trigger: `${EMAIL_FAILED_MIN} or more email sends failed in the last hour (email_log).`,
    read: async (db, now) => {
      const rows = await db.query<{ lane: string; n: number }>(
        `select lane, count(*)::int as n from email_log
          where status = 'failed' and coalesce(last_event_at, sent_at) > $1 and coalesce(last_event_at, sent_at) <= $2 group by lane`,
        [iso(minus(now, 60)), iso(now)]);
      const total = rows.reduce((s, r) => s + r.n, 0);
      if (total < EMAIL_FAILED_MIN) return [];
      const lanes = rows.sort((a, b) => b.n - a.n || a.lane.localeCompare(b.lane)).map((r) => `${r.lane} ${r.n}`).join(', ');
      return [{ subject: 'all', text: `${total} email sends failed in the last hour (${lanes}).` }];
    },
  },
  {
    id: 'heatmap_nothing_captured', name: 'Heatmap capture got nothing', severity: 'page',
    trigger: 'The newest nightly heatmap run (last 36 h) planned pages and captured none (job_runs heatmap-sweep counts).',
    read: async (db, now) => {
      const [r] = await db.query<{ ran_at: string; planned: number | null; captured: number | null }>(
        `select ran_at, (counts->>'planned')::int as planned, (counts->>'captured')::int as captured
           from job_runs where job = 'heatmap-sweep' and ran_at > $1 and ran_at <= $2 order by ran_at desc limit 1`,
        [iso(minus(now, 36 * 60)), iso(now)]);
      if (!r || !r.planned || r.captured === null || r.captured > 0) return [];
      return [{ subject: 'heatmap-capture', text: `The heatmap run at ${new Date(r.ran_at).toISOString()} planned ${r.planned} page(s) and captured 0.` }];
    },
  },
  {
    // Forms S4 (owner-approved 2026-10-16): the next form miscount surfaces in DAILY, never a page.
    id: 'forms_guard', name: 'Forms look miscounted', severity: 'digest', everyMinutes: 60,
    trigger: `Over 7 days, real forms only: ${GUARD_MIN_STARTS}+ starts with over ${GUARD_LEFT_SHARE * 100}% left unsent or under ${GUARD_SENT_SHARE * 100}% sent, or a form still Not sorted yet with ${GUARD_MIN_STARTS}+ events (forms-guard.ts).`,
    // R21: counts and ids only, never a domain — the line names the workspace id, not the site.
    read: async (db) => (await formsGuard(db)).map((g) => ({ subject: `${g.workspaceId}:${g.reason}`, text: g.text.replace(`Forms on ${g.site} `, `Forms on workspace ${g.workspaceId} `) })),
  },
  {
    // Decision A (release coordinator, 2026-10-17): large sites are compared in full every night, so
    // the run's length is watched — past PARITY_SLOW_MS we revisit (cheap hourly counts + weekly full).
    id: 'rollup_parity_slow', name: 'Rollup parity running long', severity: 'digest',
    trigger: `The newest nightly rollup-parity run (last 36 h) took over ${PARITY_SLOW_MS / 60000} min (job_runs counts.total_ms).`,
    read: async (db, now) => {
      const [r] = await db.query<{ ms: number | null }>(
        `select (counts->>'total_ms')::bigint as ms from job_runs where job = 'rollup-parity' and ran_at > $1 and ran_at <= $2 order by ran_at desc limit 1`,
        [iso(minus(now, 36 * 60)), iso(now)]);
      const ms = r?.ms == null ? null : Number(r.ms);
      return ms !== null && ms > PARITY_SLOW_MS ? [{ subject: 'rollup-parity', text: `The nightly rollup parity took ${Math.round(ms / 60000)} min (watch line ${PARITY_SLOW_MS / 60000} min).` }] : [];
    },
  },
  {
    // [removed when published: a note that named a real site or a private business detail]
    // backfills only 02:00–04:00 UTC and skips a day that runs past DAY_BUILD_TIMEOUT_MS, so a site can stall behind. It
    // pages once a ready site's day rows trail its watermark by over 2 days with no progress (built_at) for 26 h, a night's
    // window included, while the build is on: the rollup runs have carried day_built for over 26 h and within the last hour.
    id: 'rollup_days_behind', name: 'Rollup day rows behind', severity: 'page', everyMinutes: 60,
    trigger: 'A ready site\'s day rows (rollup_local_day_state.days_hi) trail its events watermark by over 2 days and have not moved for 26 h, while the rollup runs carry day_built (the day build is on).',
    read: async (db, now) => (await db.query<{ subject: string; hi: string | null; wm: string; at: string | null }>(
      `with on_ as (select min(ran_at) first, max(ran_at) last from job_runs where job = 'rollup' and ran_at > $1::timestamptz - interval '30 hours' and counts ? 'day_built')
       select s.workspace_id::text as subject, s.days_hi::text as hi, r.events_wm::text as wm, s.built_at::text as at
         from rollup_local_day_state s join rollup_state r on r.workspace_id = s.workspace_id and r.status = 'ready'
        where (select first < $1::timestamptz - interval '26 hours' and last > $1::timestamptz - interval '1 hour' from on_)
          -- CVA-222: with no built day yet, a site counts from its first hour, so a new one stays quiet on its first day.
          and (s.days_hi < (r.events_wm at time zone 'UTC') - interval '2 days 1 hour'
            or (s.days_hi is null and exists (select 1 from rollup_hour h where h.workspace_id = s.workspace_id
              and h.hour > '-infinity'::timestamp and h.hour < (r.events_wm at time zone 'UTC') - interval '2 days 1 hour')))
          and coalesce(s.built_at, '-infinity'::timestamptz) < $1::timestamptz - interval '26 hours'
        order by 1`,
      [iso(now)])).map((r) => ({
      subject: r.subject,
      text: `Site ${r.subject}: day rows stop at ${r.hi ?? 'none built'} (watermark ${r.wm}), no progress since ${r.at ?? 'never'}. Its long reads take the hour rows (slower); see the rollup runs' day_timeout_days.`,
    })),
  },
  {
    // [removed when published: a note that named a real site or a private business detail]
    // rebuilds run in the day. A timed-out day waits for 02–04 UTC (timedOutDays), so two runs in a row with a timeout
    // outside the window means more than one day is too slow for DAY_BUILD_TIMEOUT_MS.
    id: 'rollup_day_timeouts', name: 'Rollup day builds timing out in the day', severity: 'page', everyMinutes: 30,
    trigger: 'The last two rollup runs both ran outside 02:00–04:00 UTC and each had a day build past DAY_BUILD_TIMEOUT_MS (counts.day_timeouts > 0).',
    read: async (db, now) => {
      const runs = await db.query<{ bad: boolean; days: string | null }>(
        `select coalesce((counts->>'day_timeouts')::int, 0) > 0 and extract(hour from ran_at at time zone 'UTC') not between 2 and 3 as bad,
           (counts->'day_timeout_days')::text as days
           from job_runs where job = 'rollup' and ran_at <= $1::timestamptz order by ran_at desc limit 2`, [iso(now)]);
      if (runs.length < 2 || !runs.every((r) => r.bad)) return [];
      return [{ subject: 'rollup', text: `Two rollup runs in a row had a day build past its timeout outside 02:00–04:00 UTC: ${runs.map((r) => r.days ?? '[]').join(' then ')}. Those days wait for the night window; DAY_BUILD_TIMEOUT_MS (rollup-day.mjs) may be too short for them.` }];
    },
  },
  {
    // CVL-442 S12: judged once a day, so it opens at most once per 24 h; the snapshots are the
    // alerter's own run markers (ops-alerter.ts records them), the newest against the one a day before it.
    id: 'cache_hit_low', name: 'Database cache hit rate under 90%', severity: 'page', everyMinutes: CACHE_HIT_WINDOW_HOURS * 60,
    trigger: `The database's buffer cache hit rate over the last ${CACHE_HIT_WINDOW_HOURS} h is under ${CACHE_HIT_MIN * 100}%: the change in pg_stat_database blks_hit and blks_read between the alerter's newest snapshot and the one ${CACHE_HIT_WINDOW_HOURS} h before it (job_runs ops-alerter counts). No snapshot that old, or a stats reset between, judges nothing.`,
    read: async (db, now) => {
      const snaps = `select ran_at, counts->>'blks_hit' as hit, counts->>'blks_read' as read, counts->>'stats_reset' as reset
         from job_runs where job = 'ops-alerter' and counts ? 'blks_hit'`;
      const [n] = await db.query<{ ran_at: string; hit: string; read: string; reset: string | null }>(
        `${snaps} and ran_at <= $1 order by ran_at desc limit 1`, [iso(now)]);
      if (!n) return [];
      const newestAt = new Date(n.ran_at);
      const [b] = await db.query<{ ran_at: string; hit: string; read: string; reset: string | null }>(
        `${snaps} and ran_at <= $1 order by ran_at desc limit 1`, [iso(minus(newestAt, CACHE_HIT_WINDOW_HOURS * 60))]);
      const snap = (r: typeof n): BlockSnapshot => ({ at: iso(new Date(r.ran_at)), hit: Number(r.hit), read: Number(r.read), reset: r.reset });
      const rate = cacheHitRate(snap(n), b ? snap(b) : null);
      if (rate === null || rate >= CACHE_HIT_MIN) return [];
      const hits = Number(n.hit) - Number(b!.hit);
      const reads = Number(n.read) - Number(b!.read);
      // Rounded down, so a rate just under the line never reads as 90.0%.
      return [{ subject: 'database', text: `The buffer cache hit rate was ${(Math.floor(rate * 1000) / 10).toFixed(1)}% over the last ${CACHE_HIT_WINDOW_HOURS} h (${hits} hits, ${reads} reads from disk; pg_stat_database). Move the database compute up one size.` }];
    },
  },
  {
    // CVL-965 (owner 17 Nov): judged once a week (db-size-check.ts). The alerter reads back 7 days of its own fires, so
    // last week's message has aged out when this is judged again: sizes that are still over are sent again as a new
    // alert, and ones that are not just end, with no RECOVERED.
    id: 'db_size_weekly', name: 'Weekly database size check', severity: 'page', everyMinutes: SIZE_CHECK_EVERY_MINUTES,
    trigger: `Once a week, either of two. A table's indexes, taken together and ${BLOAT_MIN_INDEX_BYTES / 2 ** 20} MiB or more, are over ${BLOAT_FACTOR}× the size of the table (pg_relation_size of each index added up, against pg_table_size of the table; each partition on its own, the pg_ schemas left out). The ${BLOAT_TOP} biggest are listed, each with its biggest index. Or ${GROWTH_TABLE.schema}.${GROWTH_TABLE.name} (rows, TOAST and indexes) grew by more than ${(GROWTH_MAX_BYTES_A_WEEK / 2 ** 20).toLocaleString('en-US')} MiB since the alerter's marker of 7 days before. The message carries both. Nothing is changed.`,
    read: (db, now) => weeklySizeHits(db, now),
  },
  {
    // CVL-691 review r2 (owner 2026-10-31): the old-browser job's versions are what visitors send, so a browser's baseline
    // rises at most once per BASELINE_RISE_DAYS. A browser that tries to rise again sooner is held (counts.ramp of the
    // job's newest ok run): a real release is ~4 weeks after the last, so it is read before likely_bot_old_browser is on.
    // A hold that lasts several runs stays one open alert (one page, one recovery), as every check rule's subject does.
    id: 'old_browser_ramp', name: 'Old-browser baseline pushed early', severity: 'page',
    trigger: `The likely-bot-old-browser job's newest ok run held a browser whose current release rose again within ${BASELINE_RISE_DAYS} days of its last rise, or whose baseline is still provisional after its first sighting (job_runs counts.ramp).`,
    // Only the tracker's own labels are named (R21): a visitor-sent one never reaches the page, its subject or the CVA task.
    read: async (db) => (await db.query<{ browser: string; day: string; major: string; base: string; rose: string; first: boolean }>(
      `select r.key as browser, j.counts->>'day' as day, r.value->>'major' as major, r.value->>'baseline' as base, r.value->>'rose' as rose,
              coalesce((r.value->>'first')::boolean, false) as first
         from (select counts from job_runs where job = any($1::text[]) and outcome = 'ok' order by ran_at desc limit 1) j,
              jsonb_each(coalesce(j.counts->'ramp', '{}'::jsonb)) r
        where r.key = any($2::text[])
        order by 1`, [OLD_BROWSER_STATE_JOBS, TRACKER_BROWSERS])).map((r) => ({
      subject: r.browser,
      text: r.first
        ? `likely-bot-old-browser: ${r.browser} came in at ${r.major} on 3+ sites on ${r.day} with no firm baseline (first seen ${r.rose}; provisional at ${r.base}). Held, none of it marked, until a person makes it firm at its real current release: npm run likely-bot-old-browser -- --firm ${r.browser} <major> --by <name>`
        : `likely-bot-old-browser: ${r.browser} tried to rise to ${r.major} on ${r.day}, ${(Date.parse(r.day) - Date.parse(r.rose)) / 86_400_000} days after its last rise (to ${r.base}, on ${r.rose}); a baseline rises at most once per ${BASELINE_RISE_DAYS} days. Held at ${r.major}: none of it marked. Read the run's job_runs counts before likely_bot_old_browser goes or stays on.`,
    })),
  },
  {
    // CVL-966 (owner 17 Nov): a dashboard room slow on a site for two days running goes to Alerts Triage (CVA). Its
    // figures are room_load_daily's (0602), which the stats service writes (room-load.mjs); cached answers, bad requests
    // and requests the browser left are not counted (room-speed-sql.mjs). One open alert per room x site while it holds.
    id: 'room_slow', name: 'Dashboard room slow two days running', severity: 'page', everyMinutes: 60,
    trigger: `A dashboard room's p95 load time on one site was at or over ${ROOM_SLOW_MS / 1000} s (half the rooms' 8 s limit) on both of the last two whole UTC days, with at least ${ROOM_SLOW_MIN_N} counted loads each day (room_load_daily).`,
    read: async (db, now) => (await db.query<{ room: string; ws: string; days: string }>(ROOM_SLOW_SQL,
      [iso(now).slice(0, 10), ROOM_SLOW_MIN_N])).map((r) => ({
      subject: `${r.ws} ${r.room}`,
      text: `Site ${r.ws}: the ${r.room} room loaded slowly two days running (${r.days}; at least these loads: an instance that stops before its flush loses its counts). Its reads are over half the 8 s limit: see room_load_daily and scripts/room-speed.mjs.`,
    })),
  },
];
