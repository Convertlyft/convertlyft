/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 * docs/seo-s35-wall-experiment.md, "Before it switches on", "How big, and when
 * we read it" and "The decision", in code. `stepWallExperiment` is one daily
 * pass of scripts/seo-wall-experiment.ts:
 *
 *   draft    → running   at ≥ 168 eligible visitors with a finished scan in the
 *                        last 14 full UTC days (2 × samplePerArm(0.20, 1.0)).
 *   running  → stopped   harm only: sample-ratio mismatch p < 0.001 (assigned,
 *                        finished-scan denominator, exposure), daily; or scan
 *                        completion differing by more than 5 points between the
 *                        arms at p < 0.01, checked weekly. Never for a win.
 *            → sized     once, at ≥ 14 days: N per arm = samplePerArm(pooled
 *                        claim rate, 1.0); not reachable within 90 days at the
 *                        measured rate → stopped, not decidable, B stays.
 *            → closed    N per arm reached and ≥ 14 days: enrolment ends
 *                        (awaiting_read), so the last cohort is fixed.
 *   awaiting → read      7 days after the close, the last cohort's claim window
 *                        has closed: A ahead of B at two-sided α = 0.05 → ship A;
 *                        otherwise keep B. Read once.
 *
 * `readWallExperiment` is the readout: counts always, labelled "not a result"
 * until the read, and the read's decision after it. Internal visitors are
 * excluded at read time as well as at assignment.
 */
import type { PgDriver } from './driver';
import { experimentPower, MAX_REASONABLE_DAYS, samplePerArm } from './experiment-power';
import { SRM_ALPHA } from './experiment-results';
import { srmPValue, twoProportionTest } from './experiment-stats';
import {
  DOGFOOD_WORKSPACE_ID,
  WALL_ARMS,
  WALL_EXPERIMENT_ID,
  WALL_LIFT,
  WALL_PLAN_DOC,
  WALL_SPLIT,
  ensureWallExperiment,
} from './seo-wall-experiment';

const DAY = 86_400_000;
const WINDOW_DAYS = 14;
const CLAIM_WINDOW_DAYS = 7;
const COMPLETION_DROP = 0.05;
const COMPLETION_ALPHA = 0.01;
const READ_ALPHA = 0.05;

/** "168 eligible visitors with a finished scan in the last 14 full days (84 per arm)". */
export const SWITCH_ON_VISITORS = WALL_SPLIT.length * samplePerArm(0.2, WALL_LIFT);

// CVL-600 (0509): 'superseded' — retired by hand when free audit v2 (CVL-599) replaced the wall it tested; never set here.
export type StopReason = 'srm' | 'completion_drop' | 'not_decidable' | 'awaiting_read' | 'read_ship_a' | 'read_keep_b' | 'superseded';

interface Row {
  status: 'draft' | 'running' | 'stopped';
  started_at: string | null;
  stopped_at: string | null;
  target_per_arm: number | null;
  stop_reason: StopReason | null;
}

export interface ArmReadout {
  arm: 'A' | 'B';
  control: boolean;
  /** Eligible visitors assigned to this arm (the units). */
  assigned: number;
  /** Units with an experiment_exposure: the arm actually rendered. */
  exposed: number;
  /** Primary denominator: units with at least one finished scan. */
  finished: number;
  /** Primary numerator: of those, units that saved a scan they ran within 7 days of it finishing. */
  claimed: number;
  /** claimed ÷ finished; null over zero, never 0. */
  rate: number | null;
  /** Guardrail: finished ÷ assigned. */
  completion: number | null;
  /** Secondary, per scan: finished scans, claimed scans, and their ratio. */
  scans_finished: number;
  scans_claimed: number;
  per_scan_rate: number | null;
  /** Secondary: result-link opens by anyone but the scanner. */
  share_opens: number;
  /** Secondary: units with a pageview on days 1–7 after their first finished scan. */
  returned_7d: number;
  /** Secondary: units whose account bought a plan within 30 days of their first finished scan. */
  paid_30d: number;
  /** Guardrail: units shown a problem after assignment. */
  problem_visitors: number;
  /** Guardrail: median ms from the scan being accepted to its first page row. */
  ttfp_median_ms: number | null;
}

export interface WallReadout {
  experiment_id: string;
  plan: string;
  status: Row['status'] | 'missing';
  started_at: string | null;
  stopped_at: string | null;
  stop_reason: StopReason | null;
  target_per_arm: number | null;
  /** 'result' only after the one read. */
  label: 'not a result' | 'result';
  decision: 'ship_a' | 'keep_b' | null;
  days_running: number | null;
  switch_on: { eligible_finished_visitors: number; needed: number };
  arms: ArmReadout[];
  /** The primary comparison (A − B), display only until the read. */
  primary: { diff: number; z: number; p: number };
  completion: { diff: number; p: number };
  srm: { assigned_p: number; finished_p: number; exposure_p: number };
  /** Watched, not a stop rule: refusals by the crawler's abuse gate (429) and 400s, by UTC day and arm. */
  abuse: Array<{ day: string; arm: string | null; rate_limited: number; refused_400: number }>;
  /** Accounts whose visitor ids were assigned different arms (cross-device, cleared storage). */
  reassignment: { accounts: number; reassigned: number };
}

const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

async function loadRow(db: PgDriver, workspaceId: string): Promise<Row | null> {
  const rows = await db.query<Row>(
    `select status, ${iso('started_at')} as started_at, ${iso('stopped_at')} as stopped_at, target_per_arm, stop_reason
       from swap_experiments where id = $1 and workspace_id = $2`,
    [WALL_EXPERIMENT_ID, workspaceId],
  );
  return rows[0] ?? null;
}

/** Visitors in `workspaceId` that are ours: the same predicate the door uses. */
const INTERNAL_VISITORS = `
  select v.id from visitors v
   where v.workspace_id = $1
     and (exists (select 1 from internal_visitors iv where iv.anonymous_id = v.anonymous_id)
          or exists (select 1 from signup_attributions sa where sa.anonymous_id = v.anonymous_id and sa.cohort = 'internal'))`;

/** Distinct eligible, non-internal visitors with a crawl_finished in [from, to). */
async function eligibleFinishedVisitors(db: PgDriver, workspaceId: string, from: Date, to: Date): Promise<number> {
  const rows = await db.query<{ n: number }>(
    `select count(distinct f.visitor_id)::int as n
       from events_v2 f
      where f.workspace_id = $1 and f.event_key = 'crawl_finished'
        and f.occurred_at >= $2::timestamptz and f.occurred_at < $3::timestamptz
        and coalesce((f.properties->>'eligible')::boolean, false)
        and f.visitor_id not in (${INTERNAL_VISITORS})`,
    [workspaceId, from.toISOString(), to.toISOString()],
  );
  return rows[0]?.n ?? 0;
}

type Counts = Omit<ArmReadout, 'control' | 'rate' | 'completion' | 'per_scan_rate'>;

/** Per arm, every count the plan names, for units assigned up to `close`. */
async function armCounts(db: PgDriver, workspaceId: string, close: Date): Promise<Counts[]> {
  return db.query<Counts>(
    `with internal_v as (${INTERNAL_VISITORS}),
     units as (
       select a.visitor_id, min(a.properties->>'arm') as arm, min(a.occurred_at) as assigned_at
         from events_v2 a
        where a.workspace_id = $1 and a.event_key = 'experiment_assigned' and a.properties->>'experiment_id' = $2
          and a.occurred_at <= $3::timestamptz and a.visitor_id not in (select id from internal_v)
        group by a.visitor_id),
     fin as (
       select u.visitor_id, u.arm, f.properties->>'crawl_run_id' as run, min(f.occurred_at) as finished_at
         from units u
         join events_v2 f on f.workspace_id = $1 and f.event_key = 'crawl_finished' and f.visitor_id = u.visitor_id
                         and f.occurred_at >= u.assigned_at and f.occurred_at <= $3::timestamptz
        group by 1, 2, 3),
     claimed as (
       select distinct fin.visitor_id, fin.arm, fin.run
         from fin
         join events_v2 c on c.workspace_id = $1 and c.event_key = 'scan_claimed' and c.visitor_id = fin.visitor_id
                         and c.properties->>'crawl_run_id' = fin.run
                         and c.occurred_at <= fin.finished_at + interval '${CLAIM_WINDOW_DAYS} days'),
     first_fin as (select visitor_id, arm, min(finished_at) as at from fin group by 1, 2),
     exposed as (
       select distinct e.visitor_id, e.properties->>'arm' as arm
         from events_v2 e
        where e.workspace_id = $1 and e.event_key = 'experiment_exposure' and e.properties->>'experiment_id' = $2
          and e.occurred_at <= $3::timestamptz and e.visitor_id not in (select id from internal_v)),
     shares as (
       select fin.arm, count(*)::int as n
         from fin join events_v2 s on s.workspace_id = $1 and s.event_key = 'share_link_opened'
                                  and s.properties->>'crawl_run_id' = fin.run and s.visitor_id <> fin.visitor_id
        group by 1),
     returned as (
       select ff.arm, count(distinct ff.visitor_id)::int as n
         from first_fin ff join events_v2 p on p.workspace_id = $1 and p.event_key = 'pageview' and p.visitor_id = ff.visitor_id
                                           and p.occurred_at >= ff.at + interval '1 day' and p.occurred_at < ff.at + interval '8 days'
        group by 1),
     paid as (
       select ff.arm, count(distinct ff.visitor_id)::int as n
         from first_fin ff
         join visitors v on v.id = ff.visitor_id
         join signup_attributions sa on sa.anonymous_id = v.anonymous_id
         join stripe_events se on se.workspace_id = sa.workspace_id and se.applied = 'plan'
                              and se.received_at >= ff.at and se.received_at < ff.at + interval '30 days'
        group by 1),
     problems as (
       select u.arm, count(distinct u.visitor_id)::int as n
         from units u join events_v2 p on p.workspace_id = $1 and p.event_key = 'scan_problem_shown' and p.visitor_id = u.visitor_id
                                      and p.occurred_at >= u.assigned_at and p.occurred_at <= $3::timestamptz
        group by 1),
     ttfp as (
       select u.arm, percentile_cont(0.5) within group (order by (p.properties->>'ms_since_accept')::numeric) as ms
         from units u join events_v2 p on p.workspace_id = $1 and p.event_key = 'scan_first_page_shown' and p.visitor_id = u.visitor_id
                                      and p.occurred_at >= u.assigned_at and p.occurred_at <= $3::timestamptz
                                      and jsonb_typeof(p.properties->'ms_since_accept') = 'number'
        group by 1),
     arms as (select unnest($4::text[]) as arm)
     select arms.arm,
            (select count(*) from units u where u.arm = arms.arm)::int as assigned,
            (select count(*) from exposed x where x.arm = arms.arm)::int as exposed,
            (select count(distinct visitor_id) from fin where fin.arm = arms.arm)::int as finished,
            (select count(distinct visitor_id) from claimed c where c.arm = arms.arm)::int as claimed,
            (select count(*) from fin where fin.arm = arms.arm)::int as scans_finished,
            (select count(*) from claimed c where c.arm = arms.arm)::int as scans_claimed,
            coalesce((select n from shares where shares.arm = arms.arm), 0)::int as share_opens,
            coalesce((select n from returned r where r.arm = arms.arm), 0)::int as returned_7d,
            coalesce((select n from paid where paid.arm = arms.arm), 0)::int as paid_30d,
            coalesce((select n from problems where problems.arm = arms.arm), 0)::int as problem_visitors,
            (select ms from ttfp where ttfp.arm = arms.arm)::float8 as ttfp_median_ms
       from arms`,
    [workspaceId, WALL_EXPERIMENT_ID, close.toISOString(), [...WALL_ARMS]],
  );
}

const ratio = (x: number, n: number): number | null => (n > 0 ? x / n : null);
const byArm = (counts: Counts[], arm: 'A' | 'B') => counts.find((c) => c.arm === arm)!;
/** Hours dropped: the daily pass's 14-, 7- and 90-day marks then land on its own runs. */
const hourFloor = (d: Date) => new Date(Math.floor(d.getTime() / 3_600_000) * 3_600_000);
const utcMidnight = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

function srmOf(counts: Counts[]) {
  const pair = (k: 'assigned' | 'finished' | 'exposed') => [byArm(counts, 'B')[k], byArm(counts, 'A')[k]];
  return {
    assigned_p: srmPValue(pair('assigned'), WALL_SPLIT),
    finished_p: srmPValue(pair('finished'), WALL_SPLIT),
    exposure_p: srmPValue(pair('exposed'), WALL_SPLIT),
  };
}
const completionTest = (counts: Counts[]) => {
  const b = byArm(counts, 'B');
  const a = byArm(counts, 'A');
  return twoProportionTest({ n: b.assigned, x: b.finished }, { n: a.assigned, x: a.finished });
};
const primaryTest = (counts: Counts[]) => {
  const b = byArm(counts, 'B');
  const a = byArm(counts, 'A');
  return twoProportionTest({ n: b.finished, x: b.claimed }, { n: a.finished, x: a.claimed });
};

export interface StepResult {
  action: 'none' | 'switched_on' | 'sized' | 'closed' | 'stopped' | 'read';
  status: Row['status'] | 'missing';
  stop_reason: StopReason | null;
  target_per_arm: number | null;
}

async function stop(db: PgDriver, reason: StopReason, now: Date): Promise<void> {
  await db.exec(
    `update swap_experiments set status = 'stopped', stopped_at = $2, stop_reason = $3, updated_at = $2 where id = $1`,
    [WALL_EXPERIMENT_ID, now.toISOString(), reason],
  );
}

/** One daily pass. Idempotent within a day; every transition is the plan's. */
export async function stepWallExperiment(db: PgDriver, input: { workspaceId?: string; now?: Date } = {}): Promise<StepResult> {
  const workspaceId = input.workspaceId ?? DOGFOOD_WORKSPACE_ID;
  const now = input.now ?? new Date();
  await ensureWallExperiment(db, workspaceId);
  const row = await loadRow(db, workspaceId);
  if (!row) return { action: 'none', status: 'missing', stop_reason: null, target_per_arm: null };
  const done = (action: StepResult['action'], over: Partial<StepResult> = {}): StepResult => ({
    action, status: row.status, stop_reason: row.stop_reason, target_per_arm: row.target_per_arm, ...over,
  });

  if (row.status === 'draft') {
    const today = utcMidnight(now);
    const n = await eligibleFinishedVisitors(db, workspaceId, new Date(today.getTime() - WINDOW_DAYS * DAY), today);
    if (n < SWITCH_ON_VISITORS) return done('none');
    await db.exec(
      `update swap_experiments set status = 'running', started_at = $2, updated_at = $3 where id = $1 and status = 'draft'`,
      [WALL_EXPERIMENT_ID, hourFloor(now).toISOString(), now.toISOString()],
    );
    return done('switched_on', { status: 'running' });
  }

  if (row.status === 'running') {
    const days = (now.getTime() - new Date(row.started_at!).getTime()) / DAY;
    const counts = await armCounts(db, workspaceId, now);
    const halt = async (reason: StopReason) => { await stop(db, reason, now); return done('stopped', { status: 'stopped', stop_reason: reason }); };

    const srm = srmOf(counts);
    if (Math.min(srm.assigned_p, srm.finished_p, srm.exposure_p) < SRM_ALPHA) return halt('srm');
    if (days >= 7 && Math.floor(days) % 7 === 0) {
      const c = completionTest(counts);
      if (Math.abs(c.diff) > COMPLETION_DROP && c.p < COMPLETION_ALPHA) return halt('completion_drop');
    }

    let target = row.target_per_arm;
    let action: StepResult['action'] = 'none';
    if (target === null && days >= WINDOW_DAYS) {
      // BLINDED: the pooled claim rate over both arms, never split.
      const finished = counts.reduce((n, c) => n + c.finished, 0);
      const claimed = counts.reduce((n, c) => n + c.claimed, 0);
      const verdict = experimentPower({
        baselineRate: finished > 0 ? claimed / finished : 0,
        relativeLift: WALL_LIFT,
        visitorsPerDay: finished / days,
        arms: WALL_ARMS.length,
      });
      if (!verdict.feasible) return halt('not_decidable');
      target = verdict.perArm;
      await db.exec('update swap_experiments set target_per_arm = $2, updated_at = $3 where id = $1',
        [WALL_EXPERIMENT_ID, target, now.toISOString()]);
      action = 'sized';
    }
    if (target !== null && days >= WINDOW_DAYS && Math.min(...counts.map((c) => c.finished)) >= target) {
      await stop(db, 'awaiting_read', now);
      return done('closed', { status: 'stopped', stop_reason: 'awaiting_read', target_per_arm: target });
    }
    if (days >= MAX_REASONABLE_DAYS) return halt('not_decidable');
    return done(action, { target_per_arm: target });
  }

  if (row.stop_reason === 'awaiting_read') {
    const closedAt = new Date(row.stopped_at!);
    if (now.getTime() < closedAt.getTime() + CLAIM_WINDOW_DAYS * DAY) return done('none');
    const t = primaryTest(await armCounts(db, workspaceId, closedAt));
    const reason: StopReason = t.diff > 0 && t.p < READ_ALPHA ? 'read_ship_a' : 'read_keep_b';
    await db.exec('update swap_experiments set stop_reason = $2, updated_at = $3 where id = $1',
      [WALL_EXPERIMENT_ID, reason, now.toISOString()]);
    return done('read', { stop_reason: reason });
  }
  return done('none');
}

async function abuseByDay(db: PgDriver, workspaceId: string, from: Date, to: Date): Promise<WallReadout['abuse']> {
  return db.query(
    `select to_char(r.occurred_at at time zone 'UTC', 'YYYY-MM-DD') as day, r.properties->>'arm' as arm,
            (count(*) filter (where r.properties->>'http_status' = '429'))::int as rate_limited,
            (count(*) filter (where r.properties->>'http_status' = '400'))::int as refused_400
       from events_v2 r
      where r.workspace_id = $1 and r.event_key = 'crawl_requested' and r.properties->>'outcome' = 'refused'
        and r.occurred_at >= $2::timestamptz and r.occurred_at <= $3::timestamptz and not r.is_internal
      group by 1, 2
      order by 1, 2 nulls first`,
    [workspaceId, from.toISOString(), to.toISOString()],
  );
}

/** Accounts whose own visitor and the visitors that requested the scans it
 *  claimed were dealt different arms. */
async function reassignment(db: PgDriver, workspaceId: string): Promise<WallReadout['reassignment']> {
  const rows = await db.query<{ accounts: number; reassigned: number }>(
    `with units as (
       select a.visitor_id, min(a.properties->>'arm') as arm
         from events_v2 a
        where a.workspace_id = $1 and a.event_key = 'experiment_assigned' and a.properties->>'experiment_id' = $2
        group by 1),
     acct_arms as (
       select sa.user_id, u.arm
         from signup_attributions sa
         join visitors v on v.workspace_id = $1 and v.anonymous_id = sa.anonymous_id
         join units u on u.visitor_id = v.id
       union
       select sa.user_id, u.arm
         from signup_attributions sa
         join seo_audit_runs r on r.workspace_id = sa.workspace_id and r.source = 'free-scan' and r.claimed_scan_id is not null
         join events_v2 q on q.workspace_id = $1 and q.event_key = 'crawl_requested' and q.properties->>'crawl_run_id' = r.claimed_scan_id
         join units u on u.visitor_id = q.visitor_id),
     per as (select user_id, count(distinct arm) as arms from acct_arms group by 1)
     select count(*)::int as accounts, (count(*) filter (where arms > 1))::int as reassigned from per`,
    [workspaceId, WALL_EXPERIMENT_ID],
  );
  return rows[0] ?? { accounts: 0, reassigned: 0 };
}

const DECISION: Partial<Record<StopReason, 'ship_a' | 'keep_b'>> = {
  read_ship_a: 'ship_a',
  read_keep_b: 'keep_b',
  // Stopped without a read: B, the control and today's page, stays.
  srm: 'keep_b',
  completion_drop: 'keep_b',
  not_decidable: 'keep_b',
};

/** The readout. Every figure is a query on the dogfood workspace's events. */
export async function readWallExperiment(db: PgDriver, input: { workspaceId?: string; now?: Date } = {}): Promise<WallReadout> {
  const workspaceId = input.workspaceId ?? DOGFOOD_WORKSPACE_ID;
  const now = input.now ?? new Date();
  const row = await loadRow(db, workspaceId);
  const started = row?.started_at ? new Date(row.started_at) : null;
  const close = row?.status === 'stopped' && row.stopped_at ? new Date(row.stopped_at) : now;
  const today = utcMidnight(now);
  const counts = await armCounts(db, workspaceId, close);
  const primary = primaryTest(counts);
  const completion = completionTest(counts);
  return {
    experiment_id: WALL_EXPERIMENT_ID,
    plan: WALL_PLAN_DOC,
    status: row?.status ?? 'missing',
    started_at: row?.started_at ?? null,
    stopped_at: row?.stopped_at ?? null,
    stop_reason: row?.stop_reason ?? null,
    target_per_arm: row?.target_per_arm ?? null,
    label: row?.stop_reason === 'read_ship_a' || row?.stop_reason === 'read_keep_b' ? 'result' : 'not a result',
    decision: (row?.stop_reason && DECISION[row.stop_reason]) || null,
    days_running: started ? Math.floor((close.getTime() - started.getTime()) / DAY) : null,
    switch_on: {
      eligible_finished_visitors: await eligibleFinishedVisitors(db, workspaceId, new Date(today.getTime() - WINDOW_DAYS * DAY), today),
      needed: SWITCH_ON_VISITORS,
    },
    arms: WALL_ARMS.map((arm) => {
      const c = byArm(counts, arm);
      return {
        ...c,
        arm,
        control: arm === WALL_ARMS[0],
        rate: ratio(c.claimed, c.finished),
        completion: ratio(c.finished, c.assigned),
        per_scan_rate: ratio(c.scans_claimed, c.scans_finished),
      };
    }),
    primary: { diff: primary.diff, z: primary.z, p: primary.p },
    completion: { diff: completion.diff, p: completion.p },
    srm: srmOf(counts),
    abuse: await abuseByDay(db, workspaceId, started ?? new Date(today.getTime() - WINDOW_DAYS * DAY), close),
    reassignment: await reassignment(db, workspaceId),
  };
}
