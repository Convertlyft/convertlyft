/**
 * THE OPS ALERTER (admin module A8; decisions doc §8, Q11, R20, R21).
 *
 * Run every 5 minutes by the Vercel cron /api/ops-alerts — a different host
 * from the 19 Railway jobs it watches, so a Railway outage is seen at once.
 * One pass: read the facts, decide (ops-alerts.ts), keep the incident state
 * (0260), send through the send-only ops bot, write its own job_runs marker
 * ('ops-alerter', which cron-health watches, so a dead alerter is seen too).
 *
 * Every section runs on its own: a table that cannot be read costs that rule
 * this run, never the others, and the failure is named in the marker.
 * All time comparisons use `now` passed in as a parameter, so a test can fix it.
 */
import { LIKELY_BOT_SCORE } from './bot-signals';
import { GROWTH_MARKER_KEY, watchedTableBytes } from './db-size-check';
import type { PgDriver } from './driver';
import { DID_WORK_SQL, JOB_REGISTRY, registryRows } from './job-registry.mjs';
import { recordJobRun } from './job-runs';
import {
  AFTER_CRAWL_JOB,
  BIG_SITE_SESSIONS,
  domainOf,
  INGEST_QUIET_HOURS,
  RECENT_MINUTES,
  RECORD_ONLY_RULES,
  SNAPSHOT_KEEP_HOURS,
  RATE_WINDOW_MINUTES,
  SUMMARY_HOUR_UTC,
  bouncesMessage,
  escalateMessage,
  evaluateConditions,
  moneyMessage,
  newErrorsMessage,
  openMessage,
  planActions,
  recoverMessage,
  refusalsMessage,
  summaryMessage,
  yesterdayUtc,
  type Action,
  type ConditionFacts,
  type Finding,
  type JobFacts,
  type OpenIncident,
  type RunFact,
  WEBMCP_TRIAL_URL, trialTokenIn, webmcpTrialAlert,
} from './ops-alerts';
import { SNAPSHOT_GRACE_MINUTES, SPINE_RULES, evaluateSpine, type SpineError } from './ops-alerts-spine';
import type { AlertMeta, Delivery, OpsSender } from './ops-telegram';
import { costAlerts } from './ops-cost-alerts';
import { DEFAULT_PLATFORM_SPEND_USD, pagedSignal } from './ops-alerts-checks';
import { checkRules, recordFire as fire } from './ops-alerter-checks';
import { briefQualityTick, groupOf as briefGroupOf } from './brief-quality';
import { gotrueDrift, readGotrue } from './ops-gotrue-drift';
import { BIG_SITES_SQL, ROOM_DAY_SQL, roomLines, type RoomDayRow } from './room-speed-sql.mjs';

export const ALERTER_JOB = 'ops-alerter';

export interface AlerterDeps {
  db: PgDriver;
  sender: OpsSender;
  /** Fixed by tests; production reads the database clock. */
  now?: Date;
}

export interface AlerterResult {
  findings: number;
  messages: Record<Delivery, number>;
  errors: string[];
  summary: string | null;
}

const iso = (d: Date) => d.toISOString();
/** S1b: the plan-write alarm — at least this many finished writes, more than this share failed. */
export const SEO_PLAN_FAIL_MIN = 5;
export const SEO_PLAN_FAIL_SHARE = 0.2;
const minus = (d: Date, minutes: number) => new Date(d.getTime() - minutes * 60000);
const isoOf = (v: unknown) => new Date(v as string).toISOString();

// ── reads ───────────────────────────────────────────────────────────────────

/**
 * CVL-933: a run that found another holding its lock (counts.overlap = 1, site-reviews alone) did no work and is not
 * one of the newest runs: a long run's own row (its failed_sites) stays in sight while the five-minute firings pass.
 */
async function jobFacts(db: PgDriver): Promise<JobFacts[]> {
  const rows = registryRows();
  const markerJobs = rows.filter((r) => r.marker === 'job_runs').map((r) => r.job);
  const runs = await db.query<{ job: string; ran_at: string; outcome: 'ok' | 'failed'; counts: Record<string, unknown> | null; detail: string | null }>(
    `select j.job, r.ran_at, r.outcome, r.counts, r.detail
       from unnest($1::text[]) as j(job)
       join lateral (select ran_at, outcome, counts, detail from job_runs where job = j.job
                       and coalesce(counts->>'overlap', '0') <> '1' order by ran_at desc limit 2) r on true`,
    [markerJobs],
  );
  // CVL-388 S0: the newest ok run per job, for job_stale (job_runs_job_ran_at_idx serves it). CVL-786: a failed run
  // marked partial did its work (DID_WORK_SQL), so a weekly run that skipped one site does not go stale.
  const oks = await db.query<{ job: string; last_ok: string }>(
    `select j.job, ok.ran_at as last_ok
       from unnest($1::text[]) as j(job)
       join lateral (select ran_at from job_runs where job = j.job and ${DID_WORK_SQL} order by ran_at desc limit 1) ok on true`,
    [markerJobs],
  );
  const lastOk = new Map<string, string | null>(oks.map((r) => [r.job, isoOf(r.last_ok)]));
  const cron = await db.query<{ jobname: string; status: string; start_time: string }>(
    `select jobname, status, start_time from admin_private.cron_job_runs_v
      where status in ('succeeded', 'failed') order by start_time desc`,
  );
  const byJob = new Map<string, RunFact[]>();
  const push = (job: string, run: RunFact) => {
    const list = byJob.get(job) ?? [];
    if (list.length < 2) list.push(run);
    byJob.set(job, list);
  };
  for (const r of runs) push(r.job, { ranAt: isoOf(r.ran_at), outcome: r.outcome, counts: r.counts, detail: r.detail });
  for (const r of cron) {
    push(r.jobname, { ranAt: isoOf(r.start_time), outcome: r.status === 'succeeded' ? 'ok' : 'failed' });
    if (r.status === 'succeeded' && !lastOk.has(r.jobname)) lastOk.set(r.jobname, isoOf(r.start_time));
  }
  for (const list of byJob.values()) list.sort((a, b) => Date.parse(b.ranAt) - Date.parse(a.ranAt));
  return rows.map((entry) => {
    const key = entry.marker === 'pg_cron' ? entry.service : entry.job;
    return { entry, runs: byJob.get(key) ?? [], lastOkAt: lastOk.get(key) ?? null };
  });
}

async function conditionFacts(db: PgDriver, now: Date, errors: string[]): Promise<ConditionFacts> {
  const f: ConditionFacts = {
    now, jobs: [], building: [], archiveHeld: [], keyFailures: [], spend: { todayUsd: 0, thresholdUsd: null }, eventsInQuietWindow: null,
  };
  const section = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (error) {
      errors.push(`${name}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
  };
  await section('jobs', async () => { f.jobs = await jobFacts(db); });
  await section('rollup_state', async () => {
    // CVL-485: held (ready, held_since) or draining (building, no goal): its own alert past a night, from when it began.
    // [removed when published: a note that named a real site or a private business detail]
    f.building = (await db.query<{ workspace_id: string; updated_at: string; held: boolean; build_as_of: string | null }>(
      `select workspace_id::text, coalesce(held_since, updated_at) updated_at, held_since is not null or build_as_of is null held,
              build_as_of
         from rollup_state where status = 'building' or held_since is not null`,
    )).map((r) => ({ workspaceId: r.workspace_id, updatedAt: isoOf(r.updated_at), held: r.held, buildAsOf: r.build_as_of ? isoOf(r.build_as_of) : null }));
    // CVL-582 S17c (B2): a site the writer keeps from a rebuild because a month of its events is archived and dropped
    // (held, a history-rewrite marker, or building): rollup-writer.mjs never drains or resets it until it is restored.
    const [reg] = await db.query<{ ok: boolean }>(`select to_regclass('public.events_archive_months') is not null as ok`);
    if (!reg?.ok) return;
    f.archiveHeld = (await db.query<{ workspace_id: string; months: string[] }>(
      `select a.workspace_id::text, array_agg(to_char(a.month, 'YYYY-MM') order by a.month) months
         from events_archive_months a join rollup_state r on r.workspace_id = a.workspace_id
        where a.state = 'dropped' and (r.held_since is not null or r.status = 'building' or r.events_v < 0 or r.sessions_v < 0)
        group by a.workspace_id order by 1`,
    )).map((r) => ({ workspaceId: r.workspace_id, months: r.months }));
  });
  await section('sites', async () => {
    // CVL-863 B1/B3: every site's size (big = BIG_SITE_SESSIONS) and its domain, which only Telegram writes in.
    f.sites = (await db.query<{ workspace_id: string; site_url: string | null; sessions_total: string | number | null }>(
      `select w.id::text workspace_id, w.site_url, s.sessions_total
         from workspaces w left join workspace_stats s on s.workspace_id = w.id`,
    )).map((r) => ({ workspaceId: r.workspace_id, domain: domainOf(r.site_url), sessionsTotal: Number(r.sessions_total ?? 0) }));
  });
  await section('after_crawl', async () => {
    // CVL-863 B2: insights-after-crawl is not a registry job; its newest FAILED run in the last day is read on its own,
    // so an ok pass after it (5 minutes later) does not hide it (Bugs Lead LOW, Orch delta 10 Nov).
    const [r] = await db.query<{ ran_at: string; outcome: 'ok' | 'failed'; counts: Record<string, unknown> | null; detail: string | null }>(
      `select ran_at, outcome, counts, detail from job_runs where job = $1 and outcome = 'failed' and ran_at > $2 order by ran_at desc limit 1`,
      [AFTER_CRAWL_JOB, iso(minus(now, 1440))]);
    f.afterCrawl = r ? { ranAt: isoOf(r.ran_at), outcome: r.outcome, counts: r.counts, detail: r.detail } : null;
  });
  await section('vendor_calls', async () => {
    f.keyFailures = await db.query<{ vendor: string; calls: number }>(
      `select vendor, count(*)::int as calls from vendor_calls
        where status in ('http_401', 'http_403') and created_at > $1 and created_at <= $2 group by vendor`,
      [iso(minus(now, RECENT_MINUTES)), iso(now)],
    );
  });
  await section('spend', async () => {
    // Spine PR4: unset means the owner's default ceiling, not "no alert" (alert-gap review, 2026-10-16).
    const [t] = await db.query<{ value: string }>(`select value::text from ops_alert_settings where key = 'platform_spend_usd_per_day'`);
    const [s] = await db.query<{ usd: string }>('select cvl_platform_day_spend()::text as usd');
    f.spend = { todayUsd: Number(s?.usd ?? 0), thresholdUsd: t ? Number(t.value) : DEFAULT_PLATFORM_SPEND_USD };
  });
  await section('events_v2', async () => {
    const [r] = await db.query<{ any: boolean }>(
      'select exists (select 1 from events_v2 where received_at > $1 and received_at <= $2) as any',
      [iso(minus(now, INGEST_QUIET_HOURS * 60)), iso(now)],
    );
    f.eventsInQuietWindow = Boolean(r?.any);
  });
  return f;
}

/** Which condition rules each read section feeds. */
const SECTION_RULES: Record<string, string[]> = {
  jobs: ['job_missed', 'job_failing', 'rollup_lag'],
  rollup_state: ['rollup_stuck_building', 'big_site_build_long'],
  sites: ['big_site_job_failed', 'big_site_build_long'],
  after_crawl: ['big_site_job_failed'],
  vendor_calls: ['provider_key_failing'],
  spend: ['platform_spend_over'],
  events_v2: ['ingest_stopped'],
};

// ── state + sends ───────────────────────────────────────────────────────────

async function openIncidents(db: PgDriver): Promise<OpenIncident[]> {
  const rows = await db.query<{ id: string | number; rule: string; grp: string; dedup_key: string; opened_at: string; notified_at: string | null; escalated_at: string | null }>(
    `select id, rule, grp, dedup_key, opened_at, notified_at, escalated_at from ops_alert_incidents where resolved_at is null`,
  );
  return rows.map((r) => ({
    id: Number(r.id), rule: r.rule, grp: r.grp, dedupKey: r.dedup_key, openedAt: isoOf(r.opened_at),
    notifiedAt: r.notified_at ? isoOf(r.notified_at) : null, escalatedAt: r.escalated_at ? isoOf(r.escalated_at) : null,
  }));
}

async function applyAction(db: PgDriver, sender: OpsSender, now: Date, a: Action, tally: Record<Delivery, number>) {
  const send = async (rule: string, kind: AlertMeta['kind'], text: string, key: string | null, id: number | null, group: string, names?: Record<string, string>) => {
    const d = await sender.send(text, { rule, kind, dedupKey: key, group, incidentId: id, at: iso(now), names });
    tally[d] += 1;
    await fire(db, now, rule, kind, text, d, key, id);
    return d;
  };
  const delivered = (d: Delivery) => d !== 'failed';
  const open = async (f: Finding) => {
    const [row] = await db.query<{ id: string | number }>(
      `insert into ops_alert_incidents (rule, grp, dedup_key, opened_at, last_seen_at, detail)
       values ($1, $2, $3, $4, $4, $5::jsonb) on conflict do nothing returning id`,
      [f.rule, f.grp, f.dedupKey, iso(now), JSON.stringify(f.detail)],
    );
    // Spine PR4: opened silently. planActions sends it on the next tick if it still holds.
  };
  const close = (id: number, resolution: string) =>
    db.exec(`update ops_alert_incidents set resolved_at = $2, resolution = $3 where id = $1 and resolved_at is null`, [id, iso(now), resolution]);

  switch (a.type) {
    case 'open':
      return open(a.finding);
    case 'supersede':
      await close(a.incident.id, 'superseded');
      return open(a.finding);
    case 'renotify':
      if (delivered(await send(a.finding.rule, 'open', openMessage(a.finding), a.finding.dedupKey, a.incident.id, a.incident.grp, a.finding.names))) {
        await db.exec('update ops_alert_incidents set notified_at = $2, last_seen_at = $2 where id = $1', [a.incident.id, iso(now)]);
      }
      return;
    case 'escalate':
      if (delivered(await send(a.finding.rule, 'escalate', escalateMessage(a.finding, a.incident.openedAt, now), a.finding.dedupKey, a.incident.id, a.incident.grp, a.finding.names))) {
        await db.exec('update ops_alert_incidents set escalated_at = $2, last_seen_at = $2 where id = $1', [a.incident.id, iso(now)]);
      }
      return;
    case 'touch':
      return db.exec('update ops_alert_incidents set last_seen_at = $2, detail = $3::jsonb where id = $1', [a.incident.id, iso(now), JSON.stringify(a.finding.detail)]);
    case 'recover':
      await close(a.incident.id, 'recovered');
      // A recovery is only news to someone who heard the alarm.
      if (a.incident.notifiedAt) await send(a.incident.rule, 'recover', recoverMessage(a.incident, now), a.incident.dedupKey, a.incident.id, a.incident.grp);
      return;
  }
}

// ── the spine: read, send, and only then write ──────────────────────────────

/** The spine pass (ops-alerts-spine.ts). Every write is after every send, and each is on its own. */
async function spineRules(db: PgDriver, sender: OpsSender, now: Date, tally: Record<Delivery, number>, errors: string[], notes: string[]) {
  /** `soft`: a failure costs that rule this tick and is noted on the marker, but does not fail the run. */
  const read = async <T>(name: string, fn: () => Promise<T>, soft = false): Promise<T | null> => {
    try {
      return await fn();
    } catch (error) {
      (soft ? notes : errors).push(`${name}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      return null;
    }
  };
  // Without its fires the spine cannot tell open from new, so it judges nothing.
  const fires = await read('spine_fires', () => db.query<{ dedup_key: string; kind: string; at: string }>(
    `select distinct on (dedup_key) dedup_key, kind, at from ops_alert_fires
      where rule = any($1::text[]) and delivery <> 'failed' and at > $2 and at <= $3 order by dedup_key, at desc`,
    [SPINE_RULES, iso(minus(now, 7 * 1440)), iso(now)]));
  if (!fires) return;
  // No upper bound on last_seen: a hit landing during this run is still this run's news.
  const errs = await read('spine_errors', async () => (await db.query<{
    fingerprint: string; service: string; type: string; message: string; method: string | null; route: string | null;
    first_seen: string; last_seen: string; count: number; level: string | null; signal: string | null;
  }>(
    `select fingerprint, service, type, message, last_context->>'method' as method, last_context->>'route' as route,
            first_seen, last_seen, count::int as count, last_context->>'level' as level, last_context->>'signal' as signal
       from platform_errors where last_seen > $1 order by last_seen desc limit 500`,
    [iso(minus(now, SNAPSHOT_KEEP_HOURS * 60))])).map((r): SpineError => ({
    fingerprint: r.fingerprint, service: r.service, type: r.type, message: r.message, method: r.method, route: r.route,
    firstSeen: isoOf(r.first_seen), lastSeen: isoOf(r.last_seen), count: Number(r.count), level: r.level, signal: r.signal,
  })));
  const snapshots = await read('spine_snapshots', async () => (await db.query<{ fingerprint: string; at: string; count: number }>(
    `select fingerprint, at, count::int as count from ops_alert_error_counts where at >= $1 and at < $2`,
    [iso(minus(now, RATE_WINDOW_MINUTES + SNAPSHOT_GRACE_MINUTES)), iso(now)])).map((r) => ({ ...r, at: isoOf(r.at), count: Number(r.count) })));
  // 16 five-minute buckets (80 min): this tick's and the two before it, each a last 10 min + trailing
  // 60 (PR4's no-history fallback needs three ticks). The same window 24 h earlier is `prior`.
  // CVA-11 (2026-10-19): each bucket counts distinct VISITS, bot-filtered events left out, not raw events.
  // [removed when published: a note that named a real site or a private business detail]
  // swung the event totals 2–3x and paged a drop that was not one.
  // CVL-523: nor a likely bot, Home's rule (ingest latches sessions.likely_bot from the pageview's score): a crawler
  // [removed when published: a note that named a real site or a private business detail]
  // the score, so the whole session is left out. CASE, not AND: the cast must never meet a non-number.
  const bucketsAt = (end: Date) => db.query<{ ws: string; k: number; n: number }>(
    `with ev as (
       select workspace_id, session_id, received_at, event_key,
              case when event_key <> 'pageview' then false
                   when jsonb_typeof(properties->'_bs') = 'number' then (properties->>'_bs')::numeric >= $3
                   else false end as bot
         from events_v2 where received_at > $2 and received_at <= $1)
     select workspace_id::text as ws, floor(extract(epoch from ($1::timestamptz - received_at)) / 300)::int as k,
            count(distinct session_id) filter (where event_key <> 'bot_filtered')::int as n
       from ev
      where not exists (select 1 from ev b where b.bot and b.session_id = ev.session_id)
      group by 1, 2`,
    [iso(end), iso(minus(end, 80)), LIKELY_BOT_SCORE]);
  // Soft (prod 2026-10-16 13:45Z): a busy tick's slow volume read must not fail the run and page
  // "JobFailed in job:ops-alerter". The volume rule judges nothing this tick; the rest go on.
  const buckets = await read('spine_events', () => bucketsAt(now), true);
  const prior = buckets ? await read('spine_events_prior', () => bucketsAt(minus(now, 1440)), true) : null;

  const pages = evaluateSpine({
    now, errors: errs, snapshots: snapshots ?? [], buckets, prior,
    fires: fires.map((x) => ({ dedupKey: x.dedup_key, kind: x.kind, at: isoOf(x.at) })),
  });
  for (const p of pages) {
    let d: Delivery | 'recorded' = 'recorded';
    if (!RECORD_ONLY_RULES.has(p.rule)) {
      d = await sender.send(p.text, { rule: p.rule, kind: p.kind, dedupKey: p.dedupKey, group: p.dedupKey, incidentId: null, at: iso(now) });
      tally[d] += 1;
    }
    try {
      await fire(db, now, p.rule, p.kind, p.text, d, p.dedupKey, null);
    } catch (error) {
      errors.push(`spine_fire: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
  }
  if (!errs?.length) return;
  try {
    await db.exec(
      `insert into ops_alert_error_counts (at, fingerprint, count)
       select $1, f, c from unnest($2::text[], $3::bigint[]) as s(f, c) on conflict do nothing`,
      [iso(now), errs.map((e) => e.fingerprint), errs.map((e) => e.count)]);
    await db.exec('delete from ops_alert_error_counts where at < $1', [iso(minus(now, SNAPSHOT_KEEP_HOURS * 60))]);
  } catch (error) {
    errors.push(`spine_snapshot: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  }
}

// ── event rules ─────────────────────────────────────────────────────────────

/** The rule's cursor, or null on its first run (set to now: no history flood). */
async function takeCursor(db: PgDriver, rule: string, now: Date): Promise<string | null> {
  const [row] = await db.query<{ cursor_at: string }>('select cursor_at from ops_alert_cursors where rule = $1', [rule]);
  await db.exec(
    `insert into ops_alert_cursors (rule, cursor_at, updated_at) values ($1, $2, $2)
     on conflict (rule) do update set cursor_at = excluded.cursor_at, updated_at = excluded.updated_at`,
    [rule, iso(now)],
  );
  return row ? isoOf(row.cursor_at) : null;
}

/** The refund/dispute hook: A5's admin_money_proposals (alert_status pending → sent). Absent until A5 is live. */
export async function moneyProposalsAvailable(db: PgDriver): Promise<boolean> {
  const [r] = await db.query<{ ok: boolean }>(`select to_regclass('public.admin_money_proposals') is not null as ok`);
  return Boolean(r?.ok);
}

async function eventRules(db: PgDriver, sender: OpsSender, now: Date, tally: Record<Delivery, number>, errors: string[]) {
  const emit = async (rule: string, text: string | null) => {
    if (!text) return null;
    const d = await sender.send(text, { rule, kind: 'event', dedupKey: null, group: null, incidentId: null, at: iso(now) });
    tally[d] += 1;
    await fire(db, now, rule, 'event', text, d, null, null);
    return d;
  };
  const rules: Array<[string, (since: string) => Promise<void>]> = [
    ['new_error_fingerprint', async (since) => {
      // Spine PR4: a warning is never "new" news (it reaches the daily summary), and a signal a
      // page rule judges (ops-alerts-checks.ts) speaks there, once, not here as well.
      const rows = (await db.query<{ fingerprint: string; service: string; type: string; message: string; count: number; method: string | null; route: string | null; signal: string | null }>(
        `select fingerprint, service, type, message, count::int as count, last_context->>'method' as method, last_context->>'route' as route,
                last_context->>'signal' as signal
           from platform_errors where first_seen > $1 and first_seen <= $2
            and coalesce(last_context->>'level', '') <> 'warning' order by first_seen limit 200`, [since, iso(now)]))
        .filter((r) => !pagedSignal(r.signal));
      await emit('new_error_fingerprint', newErrorsMessage(rows));
    }],
    ['email_bounce_complaint', async (since) => {
      const rows = await db.query<{ id: string; status: string; lane: string }>(
        `select id::text, status, lane from email_log where status in ('bounced', 'complained')
            and coalesce(last_event_at, sent_at) > $1 and coalesce(last_event_at, sent_at) <= $2 order by 1 limit 200`, [since, iso(now)]);
      await emit('email_bounce_complaint', bouncesMessage(rows));
    }],
    ['admin_refusals', async (since) => {
      const rows = await db.query<{ reason: string; at: string }>(
        `select reason, at from admin_refusals where at > $1 and at <= $2`, [iso(minus(now, RECENT_MINUTES)), iso(now)]);
      if (rows.some((r) => Date.parse(isoOf(r.at)) > Date.parse(since))) await emit('admin_refusals', refusalsMessage(rows));
    }],
    // S1b (SEO marginal gains, 2026-10-15): briefs whose model write fails — the watch sweep had no
    // model key and 15 of 15 failed unseen. More than 20% of at least 5 finished writes in the last
    // hour fires once per UTC hour.
    ['seo_plan_writes_failing', async () => {
      const [r] = await db.query<{ total: number; failed: number }>(
        // CVL-491: an off-target brief is marked failed on purpose, with no model call (seo-flow-briefs.mjs suggest):
        // not a write that failed, so it is in neither count.
        `select count(*)::int as total, count(*) filter (where suggestions_status = 'failed')::int as failed from seo_briefs
          where suggestions_status in ('ready', 'failed') and updated_at > $1 and updated_at <= $2
            and not coalesce((relevance->>'offTarget')::boolean, false)`, [iso(minus(now, 60)), iso(now)]);
      if (!r || r.total < SEO_PLAN_FAIL_MIN || r.failed / r.total <= SEO_PLAN_FAIL_SHARE) return;
      const key = `seo_plans:${iso(now).slice(0, 13)}`;
      if ((await db.query('select 1 from ops_alert_fires where dedup_key = $1 limit 1', [key])).length) return;
      const text = `SEO plans: ${r.failed} of ${r.total} written in the last hour failed (${Math.round((r.failed / r.total) * 100)}%). Check the model key where briefs are advanced and vendor_calls for openrouter.`;
      const d = await sender.send(text, { rule: 'seo_plan_writes_failing', kind: 'event', dedupKey: key, group: null, incidentId: null, at: iso(now) });
      tally[d] += 1;
      await fire(db, now, 'seo_plan_writes_failing', 'event', text, d, key, null);
    }],
    // CVL-626 B2 (owner 2026-10-30): every brief that ended bad, one alert per build and outcome, at most 3 an hour, then
    // one roll-up for the hour (brief-quality.ts). Its own look-back, not the cursor: a throw loses no brief. One group a
    // UTC day, so the relay adds a day's repeats to one CVA task.
    ['brief_quality', async () => {
      await briefQualityTick(db, iso(now), async ({ text, key }) => {
        const d = await sender.send(text, { rule: 'brief_quality', kind: 'event', dedupKey: key, group: briefGroupOf(iso(now)), incidentId: null, at: iso(now) });
        tally[d] += 1;
        await fire(db, now, 'brief_quality', 'event', text, d, key, null);
      }, (key, text) => fire(db, now, 'brief_quality', 'event', text, 'recorded', key, null));
    }],
    // CVL-388 (owner 2026-10-19): the WebMCP origin-trial token on our live site, 14 days before its own expiry, once
    // per UTC day until a renewed token is deployed. Read once a day (the 06:00 UTC tick), never printed.
    ['webmcp_trial_expiring', async () => {
      if (now.getUTCHours() !== 6 || now.getUTCMinutes() >= 5) return;
      const key = `webmcp_trial:${iso(now).slice(0, 10)}`;
      if ((await db.query('select 1 from ops_alert_fires where dedup_key = $1 limit 1', [key])).length) return;
      const res = await fetch(WEBMCP_TRIAL_URL, { signal: AbortSignal.timeout(8_000) });
      const text = webmcpTrialAlert(res.ok ? trialTokenIn(await res.text()) : null, now);
      if (!text) return;
      const d = await sender.send(text, { rule: 'webmcp_trial_expiring', kind: 'event', dedupKey: key, group: null, incidentId: null, at: iso(now) });
      tally[d] += 1;
      await fire(db, now, 'webmcp_trial_expiring', 'event', text, d, key, null);
    }],
    // CVL-864: GoTrue's version, which CVL-704's reset-confirm rule rests on. Read at the 06:00 UTC tick (one GET, no
    // mail); a different version alerts once per version (ops-gotrue-drift.ts). The reading is logged.
    ['gotrue_drift', async () => {
      if (now.getUTCHours() !== 6 || now.getUTCMinutes() >= 5 || !process.env.SUPABASE_URL?.trim()) return; // no URL: not set up here
      const version = await readGotrue(process.env, fetch);
      console.log(`[ops-alerts] gotrue: version ${version ?? 'unreadable'}`);
      const drift = gotrueDrift(version);
      if (!drift || (await db.query('select 1 from ops_alert_fires where dedup_key = $1 limit 1', [drift.key])).length) return;
      const d = await sender.send(drift.text, { rule: 'gotrue_drift', kind: 'event', dedupKey: drift.key, group: null, incidentId: null, at: iso(now) });
      tally[d] += 1;
      await fire(db, now, 'gotrue_drift', 'event', drift.text, d, drift.key, null);
    }],
  ];
  for (const [rule, run] of rules) {
    try {
      const since = await takeCursor(db, rule, now);
      if (since) await run(since);
    } catch (error) {
      errors.push(`${rule}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
  }
  try {
    // Pending proposals wait for a connected bot rather than being stamped unsent.
    if (sender.connected && (await moneyProposalsAvailable(db))) {
      const rows = await db.query<{ id: string; kind: string }>(
        `select id::text, kind from admin_money_proposals where alert_status = 'pending' order by created_at limit 50`);
      const d = await emit('refund_dispute', moneyMessage(rows));
      if (d === 'sent') {
        await db.exec(`update admin_money_proposals set alert_status = 'sent', alerted_at = $2 where id = any($1::uuid[])`,
          [rows.map((r) => r.id), iso(now)]);
      }
    }
  } catch (error) {
    errors.push(`refund_dispute: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  }
}

// ── the daily summary ───────────────────────────────────────────────────────

/** Each warning signal's growth inside [from, to): first snapshot at/after each edge (PR4). */
async function warningGrowth(db: PgDriver, from: string, to: string): Promise<Array<{ signal: string; n: number }>> {
  const rows = await db.query<{ signal: string; first_seen: string; last_seen: string; count: number; start: number | null; stop: number | null }>(
    `select e.last_context->>'signal' as signal, e.first_seen, e.last_seen, e.count::int as count,
            (select c.count::int from ops_alert_error_counts c where c.fingerprint = e.fingerprint and c.at >= $1 order by c.at limit 1) as start,
            (select c.count::int from ops_alert_error_counts c where c.fingerprint = e.fingerprint and c.at >= $2 order by c.at limit 1) as stop
       from platform_errors e where e.last_context->>'level' = 'warning' and e.last_seen >= $1`, [from, to]);
  const by = new Map<string, number>();
  for (const r of rows) {
    const start = Date.parse(isoOf(r.first_seen)) >= Date.parse(from) ? 0 : r.start;
    const stop = r.stop ?? (Date.parse(isoOf(r.last_seen)) < Date.parse(to) ? Number(r.count) : null);
    if (start === null || stop === null) continue; // unknown: said nowhere rather than guessed
    const signal = r.signal ?? 'warning';
    by.set(signal, (by.get(signal) ?? 0) + Math.max(0, Number(stop) - Number(start)));
  }
  return [...by.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([signal, n]) => ({ signal, n }));
}

async function dailySummary(db: PgDriver, sender: OpsSender, now: Date, findings: Finding[], tally: Record<Delivery, number>): Promise<string | null> {
  if (now.getUTCHours() < SUMMARY_HOUR_UTC) return null;
  const day = yesterdayUtc(now);
  const key = `summary:${day}`;
  const done = await db.query(`select 1 from ops_alert_fires where kind = 'summary' and dedup_key = $1 and delivery <> 'failed' limit 1`, [key]);
  if (done.length) return null;
  const from = `${day}T00:00:00Z`;
  const to = new Date(Date.parse(from) + 86_400_000).toISOString();
  const p = [from, to];
  const n = async (sql: string) => Number((await db.query<{ n: string }>(sql, p))[0]?.n ?? 0);
  const runs = await db.query<{ outcome: string; n: string }>(
    'select outcome, count(*)::text n from job_runs where ran_at >= $1 and ran_at < $2 group by outcome', p);
  const mail = await db.query<{ status: string; n: string }>(
    'select status, count(*)::text n from email_log where sent_at >= $1 and sent_at < $2 group by status', p);
  const mailN = (s: string) => Number(mail.find((m) => m.status === s)?.n ?? 0);
  const [v] = await db.query<{ calls: string; usd: string; unknown: string }>(
    `select count(*)::text calls, coalesce(sum(cost_usd), 0)::text usd, count(*) filter (where cost_usd is null)::text unknown
       from vendor_calls where created_at >= $1 and created_at < $2`, p);
  const alertingJobs = new Set(findings.map((f) => f.detail.job).filter(Boolean));
  const text = summaryMessage({
    day,
    jobsTotal: JOB_REGISTRY.length,
    jobsAlerting: alertingJobs.size,
    runsOk: Number(runs.find((r) => r.outcome === 'ok')?.n ?? 0),
    runsFailed: Number(runs.find((r) => r.outcome === 'failed')?.n ?? 0),
    incidentsOpened: await n('select count(*)::text n from ops_alert_incidents where opened_at >= $1 and opened_at < $2'),
    newErrors: await n('select count(*)::text n from platform_errors where first_seen >= $1 and first_seen < $2'),
    emails: {
      sent: mail.reduce((s, m) => s + (m.status === 'failed' ? 0 : Number(m.n)), 0),
      delivered: mailN('delivered'), bounced: mailN('bounced'), complained: mailN('complained'), failed: mailN('failed'),
    },
    vendor: { calls: Number(v?.calls ?? 0), knownUsd: Number(v?.usd ?? 0), unknownCostCalls: Number(v?.unknown ?? 0) },
    refusals: await n('select count(*)::text n from admin_refusals where at >= $1 and at < $2'),
    events: await n('select count(*)::text n from events_v2 where received_at >= $1 and received_at < $2'),
    digest: (await db.query<{ rule: string; n: string }>(
      `select rule, count(*)::text n from ops_alert_fires where delivery = 'recorded' and kind = 'open' and at >= $1 and at < $2
        group by rule order by count(*) desc, rule`, p)).map((d) => ({ rule: d.rule, n: Number(d.n) })),
    suppressed: (await db.query<{ rule: string; n: string }>(
      `select rule, count(*)::text n from ops_alert_fires where kind = 'event' and delivery = 'recorded'
          and message like 'SUPPRESSED (cooldown)%' and at >= $1 and at < $2
        group by rule order by count(*) desc, rule`, p)).map((d) => ({ rule: d.rule, n: Number(d.n) })),
    warnings: await warningGrowth(db, from, to),
    // CVL-966: a failed read says so in the line and never holds the summary back.
    rooms: await Promise.all([db.query<RoomDayRow>(ROOM_DAY_SQL, [day]), db.query<{ ws: string }>(BIG_SITES_SQL, [BIG_SITE_SESSIONS])])
      .then(([rows, big]) => { const b = new Set(big.map((r) => r.ws)); return roomLines(rows.map((r) => ({ ...r, big: b.has(r.ws ?? '') }))); }, () => null),
  });
  const d = await sender.send(text);
  tally[d] += 1;
  await fire(db, now, 'daily_summary', 'summary', text, d, key, null);
  return text;
}

// ── one pass ────────────────────────────────────────────────────────────────

export async function runOpsAlerter(deps: AlerterDeps): Promise<AlerterResult> {
  const { db, sender } = deps;
  const now = deps.now ?? new Date((await db.query<{ t: string }>('select now() as t'))[0]!.t);
  const errors: string[] = [];
  /** Soft failures (a slow volume read): on the marker's detail, never its outcome. */
  const notes: string[] = [];
  const tally: Record<Delivery, number> = { sent: 0, not_connected: 0, failed: 0 };
  let findings: Finding[] = [];
  let summary: string | null = null;
  try {
    // The spine first: its pages must not wait on, or die with, any write below.
    await spineRules(db, sender, now, tally, errors, notes);
    await checkRules(db, sender, now, tally, errors);
    const facts = await conditionFacts(db, now, errors);
    // The alerter does not judge itself: cron-health watches its marker.
    facts.jobs = facts.jobs.filter((j) => j.entry.job !== ALERTER_JOB);
    findings = evaluateConditions(facts);
    // A rule whose facts could not be read this run must not "recover" its open incidents.
    const unreadable = new Set(errors.map((e) => e.split(':')[0] ?? '').flatMap((section) => SECTION_RULES[section] ?? []));
    const open = (await openIncidents(db)).filter((i) => !unreadable.has(i.rule));
    for (const action of planActions(open, findings, now)) {
      try {
        await applyAction(db, sender, now, action, tally);
      } catch (error) {
        errors.push(`incident ${action.type}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      }
    }
    await eventRules(db, sender, now, tally, errors);
    try {
      // S2c (2026-10-15): the cost-of-actions alarms, once per UTC day each.
      for (const c of await costAlerts(db, sender, now)) {
        tally[c.delivery] += 1;
        await fire(db, now, c.rule, 'event', c.text, c.delivery, c.key, null);
      }
    } catch (error) {
      errors.push(`cost_alerts: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
    try {
      summary = await dailySummary(db, sender, now, findings, tally);
    } catch (error) {
      errors.push(`daily_summary: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
  } finally {
    // CVL-442 S12: the database's block counters on this run's marker; cache_hit_low compares two a day apart.
    // Unreadable is a note, never a failed run.
    const blocks = await db.query<{ blks_hit: string; blks_read: string; stats_reset: string | null }>(
      'select blks_hit::text, blks_read::text, stats_reset::text from pg_stat_database where datname = current_database()',
    ).then(([b]) => (b ? { blks_hit: Number(b.blks_hit), blks_read: Number(b.blks_read), stats_reset: b.stats_reset } : {}))
      .catch((error: unknown) => {
        notes.push(`blocks: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        return {};
      });
    // CVL-965: the watched table's size on the same marker; db_size_weekly compares two a week apart.
    const size = await watchedTableBytes(db).then((b) => (b === null ? {} : { [GROWTH_MARKER_KEY]: b }))
      .catch((error: unknown) => {
        notes.push(`size: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        return {};
      });
    await recordJobRun(db, {
      job: ALERTER_JOB,
      outcome: errors.length ? 'failed' : 'ok',
      counts: { findings: findings.length, ...tally, connected: sender.connected, ...blocks, ...size },
      detail: errors.length || notes.length ? [...errors, ...notes].join(' | ').slice(0, 2000) : null,
      ranAt: deps.now ? iso(now) : undefined,
    }).catch((error: unknown) => console.error(`[ops-alerts] run marker not recorded: ${String(error).slice(0, 200)}`));
  }
  return { findings: findings.length, messages: tally, errors, summary };
}
