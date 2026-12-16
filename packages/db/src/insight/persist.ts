/**
 * Persisting one weekly run: the run row, this week's list upserted on the
 * same stable key as last week's, and every open row that did not fire
 * resolved with the date. Split out of `store.ts` (2026-10-12), which had
 * outgrown the 500-line rule, with no change in behaviour.
 */

import type { PgDriver } from '../driver';
import type { Calibration, Insight } from './types';
import { RULES_VERSION } from './types';
import type { Held, TiersMode } from './engine';
import { breakdownOf, detailOf, resolutionOf, type Leaving, type ReadNow } from './held';
import { contractOf } from './contract';
import { daysBetween } from './signals';
import { playbookOf } from './playbooks';

/** Weeks of per-run numbers kept inline on the row. Six months. */
const HISTORY_CAP = 26;

export interface PersistOptions {
  workspaceId: string;
  from: string;
  to: string;
  /** 'weekly' (default) or CVL-530's 'after_crawl' (new findings only; see persistRun). */
  runKind?: string;
  calibration: Calibration;
  suppressedCount: number;
  /** How many predictions this run measured. Written on the run row so a week
   *  that verified nothing is distinguishable from one that verified and found
   *  nothing moved. */
  verifiedCount?: number;
  /** Surfaces the engine had no substrate for. Defaults to none rather than
   *  null: "we did not record this" would read as "nothing was absent". */
  absentSurfaces?: string[];
  /** Test seam only — the run's clock. */
  now?: Date;
  /** #5: the held-back candidates themselves, stored by reason. */
  held?: Held[];
  /** `INSIGHT_TIERS` for this run. */
  tiersMode?: TiersMode;
  /** Visits the level window covered, for the chance line. */
  visits?: number | null;
  /** CVL-388 S11: how many days of this site's data the run could read (the early-signal rule). */
  dataDays?: number;
  /** CVL-846 S20: the site's first day of data (YYYY-MM-DD, the run's UTC days). A finding's days run no further back:
   *  at_stake.days is at most firstDay..to, so a to-do's window never starts before the site existed. */
  firstDay?: string;
  /** CVL-889 S9: each finding's visits affected (stable key → visits; null: not counted), from the weekly run. A finding
   *  it does not name is stored without them. */
  visitsAffected?: ReadonlyMap<string, number | null>;
  /** PT13: Needs-you pages no page type judged this run (the "not counted" line). */
  notCounted?: string[];
  /** This run's reading of a metric a leaving row named, from the window its
   *  rule fires on (the 28-day level window for a level rule), with its length. */
  readNow?: ReadNow;
  /** CVL-921 S14 (owner Q-S14 (2)): this run's 28-day level window (tiers on), the 28 days ending the day before the
   *  run. A prediction armed for the first time stores its metric read here as "before"; without it (tiers not on)
   *  the finding's own reading is stored, as before. */
  readBefore?: ReadBefore;
  /** A muted rule's level at its first muted run (engine `mutedLevels`). */
  mutedLevels?: Record<string, number>;
  /** #3: rules whose substrate was not re-read this run (a crawl the crawler
   *  did not answer for, or one too old to re-list from). Their open rows that
   *  did not fire stay open, marked "not rechecked", exactly like a failed
   *  check's: nothing was looked at, so nothing is resolved. */
  keepOpen?: string[];
  /** CVL-549: single findings held as keepOpen holds a rule's (a partly walled crawl's, on a page it listed). */
  keepOpenKeys?: string[];
  /**
   * CVL-444 S4 (seo_todos_on_crawl): re-read ONLY these rules into the run `runId` (the after-crawl run this crawl's
   * check just wrote): no run row is written; a finding that fires again takes the crawl's numbers, keeps its history
   * and, when its words did not change, its Do line; one of these rules' open findings that did not fire is resolved,
   * as on Monday. Every other rule's rows are left exactly as they are.
   */
  rereadRules?: readonly string[];
  runId?: string;
}

/** A window "before" is read from: a metric's value (a rate, or a bare count) and denominator, and the days it covers. */
export interface ReadBefore {
  read: (metric: string) => { value: number | null; denominator: number | null };
  from: string;
  to: string;
  days: number;
}

/** Write one run's list. Returns the run id. */
/** A weekly run's upsert: a finding that fires again takes this run's numbers and contract. */
const UPSERT_FINDING =
  `on conflict (workspace_id, stable_key) do update set
            run_id = excluded.run_id,
            rule_id = excluded.rule_id,
            severity = excluded.severity,
            title = excluded.title,
            body = excluded.body,
            fix = excluded.fix,
            evidence = excluded.evidence,
            metric_name = excluded.metric_name,
            metric_value = excluded.metric_value,
            denominator = excluded.denominator,
            rate = excluded.rate,
            confidence = excluded.confidence,
            impact_sessions = excluded.impact_sessions,
            impact_value = excluded.impact_value,
            impact_note = excluded.impact_note,
            score = excluded.score,
            rank = excluded.rank,
            -- The contract travels with every re-fire: a lane that was ok
            -- last week and broken this week must read as broken now.
            lane = excluded.lane,
            evidence_class = excluded.evidence_class,
            claim_class = excluded.claim_class,
            lane_state = excluded.lane_state,
            below_floor = excluded.below_floor,
            refusal_guard = excluded.refusal_guard,
            strength = excluded.strength,
            strength_basis = excluded.strength_basis,
            -- The contract is this run's reading, like the rate it is built on.
            lever = excluded.lever, comparison = excluded.comparison, at_stake = excluded.at_stake,
            early_signal = excluded.early_signal, gate_shown = excluded.gate_shown,
            skill_ref = excluded.skill_ref, do_text = excluded.do_text,
            not_rechecked = false,
            resolved_reason = null,
            resolved_reading = null,
            -- A condition that fires again after being resolved is a
            -- regression, and that is a different sentence from "new".
            status = case when cur.status = 'resolved' then 'regressed'
                          when cur.status = 'ignored' then 'ignored'
                          else cur.status end,
            resolved_at = null,
            history = (
              select coalesce(jsonb_agg(h order by ord), '[]'::jsonb)
                from (
                  select h, ord
                    from jsonb_array_elements(cur.history || excluded.history)
                         with ordinality as e(h, ord)
                   order by ord desc
                   limit ${HISTORY_CAP}
                ) kept),
            -- The prediction is re-armed only when there is not already one
            -- waiting to be measured; overwriting it would reset the clock
            -- every week and nothing would ever be verified.
            -- A first-raise "before" (the 28 days before the
            -- prediction was first armed) is kept for the same metric and rules
            -- version: a later, different week never replaces it; a new metric
            -- or version is a new prediction, first armed now. A row armed
            -- before this change has none, and re-arms as it did, never marked
            -- first-raise: its later week is not the one it was raised on.
            baseline = case when cur.verdict = 'pending' and cur.verify_after is not null then cur.baseline
                            when (cur.baseline ->> 'firstRaise')::boolean is true
                                 and cur.baseline ->> 'metric' is not distinct from excluded.baseline ->> 'metric'
                                 and cur.baseline ->> 'rulesVersion' is not distinct from excluded.baseline ->> 'rulesVersion'
                            then cur.baseline
                            when cur.baseline is null or (cur.baseline ->> 'firstRaise')::boolean is true then excluded.baseline
                            else excluded.baseline - 'firstRaise' end,
            predicted_metric = case when cur.verdict = 'pending' and cur.verify_after is not null
                            then cur.predicted_metric else excluded.predicted_metric end,
            predicted_direction = case when cur.verdict = 'pending' and cur.verify_after is not null
                            then cur.predicted_direction else excluded.predicted_direction end,
            predicted_delta_pct = case when cur.verdict = 'pending' and cur.verify_after is not null
                            then cur.predicted_delta_pct else excluded.predicted_delta_pct end,
            verify_after = case when cur.verdict = 'pending' and cur.verify_after is not null
                            then cur.verify_after else excluded.verify_after end,
            last_seen_at = excluded.last_seen_at`;
/** A crawl-day run's insert: only findings that are new; a finding Monday wrote is left as it is (persistRun). */
const ADD_NEW_ONLY = 'on conflict (workspace_id, stable_key) do nothing';
/** CVL-444 S4: a crawl rule's re-read: this crawl's numbers, the history kept, the Do line kept when the words did not change. */
const REREAD_UPSERT = UPSERT_FINDING
  .replace('skill_ref = excluded.skill_ref, do_text = excluded.do_text,',
    'skill_ref = excluded.skill_ref,\n            do_text = case when cur.title = excluded.title then cur.do_text else excluded.do_text end,')
  .replace(/history = \([\s\S]*?\) kept\),/, 'history = cur.history,');

export async function persistRun(
  db: PgDriver,
  insights: Insight[],
  opts: PersistOptions,
): Promise<string> {
  const now = opts.now ?? new Date();
  const runKind = opts.runKind ?? 'weekly';
  // CVL-530: a crawl-day run (scripts/insight/after-crawl.ts) ADDS the findings that are new. A finding Monday wrote
  // keeps its status, numbers, prediction and Do line; nothing is resolved, regressed or marked not rechecked: only
  // the weekly run reads a week and moves findings on it.
  const reread = opts.rereadRules !== undefined && opts.runId !== undefined;
  const crawlDay = runKind === 'after_crawl' && !reread;
  return db.transaction(async (tx) => {
    // CVL-444 S4: one write of a site's insights at a time (Monday's run, a crawl day's, its crawl-rule re-read).
    await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`insights:${opts.workspaceId}`]);
    const [run] = reread ? [{ id: opts.runId! }] : await tx.query<{ id: string }>(
      `insert into insight_runs (workspace_id, run_kind, window_from, window_to, rules_version,
                                 calibration, issued, suppressed, verified, computed_at,
                                 absent_surfaces, suppressed_breakdown, suppressed_detail, tiers_mode)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       on conflict (workspace_id, run_kind, window_from, window_to) do update
         set rules_version = excluded.rules_version, calibration = excluded.calibration,
             issued = excluded.issued, suppressed = excluded.suppressed,
             verified = excluded.verified, computed_at = excluded.computed_at,
             absent_surfaces = excluded.absent_surfaces,
             suppressed_breakdown = excluded.suppressed_breakdown,
             suppressed_detail = excluded.suppressed_detail, tiers_mode = excluded.tiers_mode
       returning id`,
      [
        opts.workspaceId,
        runKind,
        opts.from,
        opts.to,
        RULES_VERSION,
        JSON.stringify(opts.calibration),
        insights.length,
        opts.suppressedCount,
        opts.verifiedCount ?? 0,
        now.toISOString(),
        opts.absentSurfaces ?? [],
        JSON.stringify(opts.held ? breakdownOf(opts.held, opts.visits ?? null, opts.notCounted ?? []) : {}),
        JSON.stringify(opts.held ? detailOf(opts.held) : []),
        opts.tiersMode ?? null,
      ],
    );
    // `returning id` on an upsert always yields a row; a driver that does not
    // is a driver this code cannot write against, and silently writing zero
    // insights would look exactly like a quiet week.
    if (!run) throw new Error('insight_runs upsert returned no row');
    const runId = run.id;

    for (const i of insights) {
      const k = contractOf(i, {
        dataDays: opts.dataDays ?? Number.POSITIVE_INFINITY,
        ...(opts.firstDay && opts.firstDay <= opts.to ? { maxDays: daysBetween(opts.firstDay, opts.to) } : {}),
        ...(opts.visitsAffected?.has(i.stableKey) ? { visits: opts.visitsAffected.get(i.stableKey) ?? null } : {}),
      });
      const verifyAfter = i.prediction
        ? new Date(now.getTime() + i.prediction.afterDays * 86_400_000).toISOString().slice(0, 10)
        : null;
      // CVL-921 S14: "before" is the prediction's metric over this run's 28-day level window when there is one (the
      // upsert keeps it once set); a metric that window cannot read keeps the finding's own reading, as before.
      const before = i.prediction && opts.readBefore ? opts.readBefore.read(i.prediction.metric) : null;
      const baseline = i.prediction
        ? JSON.stringify(before && before.value != null && opts.readBefore
          ? {
              metric: i.prediction.metric,
              value: before.value,
              denominator: before.denominator,
              rulesVersion: RULES_VERSION,
              window: { from: opts.readBefore.from, to: opts.readBefore.to },
              days: opts.readBefore.days,
              firstRaise: true,
            }
          : {
              metric: i.prediction.metric,
              value: i.rate ?? i.metricValue,
              denominator: i.denominator,
              rulesVersion: RULES_VERSION,
              window: { from: opts.from, to: opts.to },
              // #4: a level is read over 28 days.
              days: i.windowDays ?? null,
            })
        : null;
      await tx.exec(
        `insert into insights as cur (
            workspace_id, run_id, rule_id, stable_key, subject_kind, subject, surface, severity,
            title, body, fix, evidence, metric_name, metric_value, denominator, rate, confidence,
            impact_sessions, impact_value, impact_note, effort, score, rank, status, history,
            baseline, predicted_metric, predicted_direction, predicted_delta_pct, verify_after,
            first_seen_at, last_seen_at,
            lane, evidence_class, claim_class, lane_state, below_floor, refusal_guard,
            strength, strength_basis,
            lever, comparison, at_stake, early_signal, gate_shown, skill_ref, do_text)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,
                 $23,'open',$24,$25,$26,$27,$28,$29,$30,$30,$31,$32,$33,$34,$35,$36,$37,$38,
                 $39,$40,$41,$42,$43,$44,$45)
         ${crawlDay ? ADD_NEW_ONLY : reread ? REREAD_UPSERT : UPSERT_FINDING}`,
        [
          opts.workspaceId,
          runId,
          i.ruleId,
          i.stableKey,
          i.subjectKind,
          i.subject,
          i.surface,
          i.severity,
          i.title,
          i.body,
          i.fix ?? null,
          JSON.stringify(i.evidence),
          i.metricName,
          i.metricValue,
          i.denominator,
          i.rate,
          i.confidence,
          i.impactSessions,
          i.impactValue,
          i.impactNote ?? null,
          i.effort,
          i.score,
          i.rank,
          JSON.stringify([{ d: opts.to, v: i.rate ?? i.metricValue }]),
          baseline,
          i.prediction?.metric ?? null,
          i.prediction?.direction ?? null,
          i.prediction?.deltaPct ?? null,
          verifyAfter,
          now.toISOString(),
          i.lane,
          i.evidenceClass,
          i.claimClass ?? null,
          i.laneState,
          i.belowFloor ?? false,
          i.refusalGuard ?? null,
          i.strength ?? null,
          i.strengthBasis ? JSON.stringify(i.strengthBasis) : null,
          JSON.stringify(k.lever),
          k.comparison ? JSON.stringify(k.comparison) : null,
          JSON.stringify(k.at_stake),
          k.early_signal,
          k.gate.shown,
          playbookOf(i.ruleId),
          i.fix ?? null,
        ],
      );
    }

    // Anything open that did NOT fire this run is gone. Recorded with the date
    // so "it went away the week after you shipped" is a fact on the row rather
    // than something the owner has to remember.
    //
    // #5: EXCEPT a row whose check did not run. A rule that threw this week
    // measured nothing, so its open rows stay open, marked "not rechecked";
    // reading them as resolved would be our failure dressed as the site's fix.
    if (crawlDay) return runId;
    const keys = insights.map((i) => i.stableKey);
    const failed = [
      ...(opts.held ?? []).filter((h) => h.code === 'failed').map((h) => h.ruleId),
      ...(opts.keepOpen ?? []),
    ];
    // #3: a crawl problem now in the roll-up WAS re-read, so it leaves (saying
    // so) even when its rule is kept open.
    const settled = (opts.held ?? []).filter((h) => h.code === 'rolled_up' || h.platform === true).map((h) => h.stableKey);
    await tx.exec(
      `update insights set not_rechecked = true
         where workspace_id = $1 and status in ('open', 'acted', 'regressed')
           and not (stable_key = any($2::text[])) and (rule_id = any($3::text[]) or stable_key = any($6::text[]))
           and not (stable_key = any($4::text[]))
           and ($5::text[] is null or rule_id = any($5::text[]))`,
      [opts.workspaceId, keys, failed, settled, opts.rereadRules ?? null, opts.keepOpenKeys ?? []],
    );
    const leaving = await tx.query<Leaving>(
      `select stable_key, rule_id, metric_name, metric_value, denominator, rate, predicted_metric,
              strength_basis->>'window' as basis_window, strength_basis->>'unit' as basis_unit
         from insights
        where workspace_id = $1 and status in ('open', 'acted', 'regressed')
          and not (stable_key = any($2::text[]))
          and ((not (rule_id = any($3::text[])) and not (stable_key = any($6::text[]))) or stable_key = any($4::text[]))
          and ($5::text[] is null or rule_id = any($5::text[]))`,
      [opts.workspaceId, keys, failed, settled, opts.rereadRules ?? null, opts.keepOpenKeys ?? []],
    );
    const held = new Map((opts.held ?? []).map((h) => [h.stableKey, h]));
    for (const row of leaving) {
      const { reason, reading } = resolutionOf(row, held, opts.readNow);
      await tx.exec(
        `update insights set status = 'resolved', resolved_at = $3, resolved_reason = $4, resolved_reading = $5
          where workspace_id = $1 and stable_key = $2`,
        [opts.workspaceId, row.stable_key, now.toISOString(), reason, JSON.stringify(reading)],
      );
    }

    // A muted rule's level, recorded once, at its first muted run (#5).
    for (const [ruleId, level] of Object.entries(opts.mutedLevels ?? {})) {
      await tx.exec(
        `update insight_rule_stats set muted_level = $3
          where workspace_id = $1 and rule_id = $2 and muted and muted_level is null`,
        [opts.workspaceId, ruleId, level],
      );
    }

    return runId;
  });
}
