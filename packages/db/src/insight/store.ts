/**
 * Stages 7 and 8 — VERIFY and LEARN — plus the persistence they need.
 *
 * This is the half that makes the engine ever-evolving, and it is the half
 * the old one did not have at all: its verification lived in `localStorage`,
 * so a cleared browser erased every ticket and every "issue gone" the owner
 * had ever earned, and no rule ever found out whether it had been right.
 *
 * THE LOOP, ONCE PER WEEK:
 *
 *   persistRun   this week's ranked list is written against the SAME
 *                stable_key as last week's, so a condition has one row and a
 *                history, not a pile of duplicates. A condition that stopped
 *                firing is marked resolved with the date.
 *   verifyDue    every insight whose `verify_after` has passed is measured:
 *                the metric it NAMED at issue time, read out of this week's
 *                signals, against the baseline stored with it.
 *   learn        the verdicts become the rule's precision, which becomes its
 *                weight, its confidence floor, and — when a rule is
 *                consistently ignored — its mute.
 *
 * A verdict is evidence. An owner marking a ticket done is a claim. Only the
 * first one is allowed to change how the engine ranks.
 */

import { isCountMetric } from './verdict-band';
import type { PgDriver } from '../driver';
import type {
  Calibration,
  RuleStats,
  SignalSet,
  Verdict,
} from './types';
import { RULES_VERSION } from './types';
import { RULES } from './rules';
import type { Prior } from './engine';
import { clamp, diffVerdict, percentile } from './math';

interface InsightRow {
  id: string;
  stable_key: string;
  rule_id: string;
  status: string;
  verdict: Verdict;
  first_seen_at: string;
  last_seen_at: string;
  baseline: { metric?: string; value?: number | null; denominator?: number | null; rulesVersion?: string; days?: number | null } | null;
  predicted_metric: string | null;
  predicted_direction: 'up' | 'down' | null;
  predicted_delta_pct: number | null;
  verify_after: string | null;
  history: Array<{ d: string; v: number | null }> | null;
}

// ------------------------------------------------------------ metric reads ---

/**
 * Read the metric a prediction NAMED, out of any later SignalSet.
 *
 * The name is `signalKey` or `signalKey:subject`, plus the two whole-site
 * aggregates that are not signals. Prefer the rate — an absolute count moves
 * with traffic, and a fix that coincided with a quiet week must not read as a
 * success.
 */
export function readMetric(set: SignalSet, name: string): { value: number | null; denominator: number | null } {
  if (name === 'conversions') return { value: set.conversions, denominator: set.sessions };
  const idx = name.indexOf(':');
  const key = idx === -1 ? name : name.slice(0, idx);
  const subject = idx === -1 ? '' : name.slice(idx + 1);
  const s = set.signals.find((x) => x.key === key && x.subject === subject);
  if (!s) return { value: null, denominator: null };
  return s.rate != null ? { value: s.rate, denominator: s.denominator } : { value: s.n, denominator: null };
}

/**
 * Did the named metric move the way the finding said it would?
 *
 * CVL-921 S14 (owner Q-S14): the ONE rule, math.ts diffVerdict, on the rate's
 * counts (results = rate × visits): the 95% interval past 0 AND a move of at
 * least a fifth, 100 visits a side. Worked / worse read in the predicted
 * direction become improved / worse; too few to tell is `inconclusive`.
 *
 * `inconclusive` is a real answer and is used freely: a metric that vanished,
 * too few visits, or a rules version that changed underneath the prediction
 * all mean we cannot say — and saying "no change" in those cases would punish
 * a rule for our own bookkeeping. A bare count (no denominator, an error's
 * reports, a reading that is not a share of its visits) gets no verdict at all
 * (Q-S14 (4)): `inconclusive` too, which learn() counts nowhere and no to-do or
 * finding prints.
 */
export function judge(
  baseline: { metric?: string; value?: number | null; denominator?: number | null; rulesVersion?: string; days?: number | null } | null,
  now: { value: number | null; denominator: number | null },
  direction: 'up' | 'down' | null,
): { verdict: Verdict; deltaPct: number | null } {
  const none = { verdict: 'inconclusive' as const, deltaPct: null };
  if (!baseline || baseline.value == null || now.value == null || !direction) return none;
  if (baseline.rulesVersion && baseline.rulesVersion !== RULES_VERSION) return none;
  if (baseline.denominator == null || now.denominator == null || isCountMetric(baseline.metric)) return none;
  const [v0, v1] = [baseline.denominator, now.denominator];
  const [r0, r1] = [Math.round(baseline.value * v0), Math.round(now.value * v1)];
  if (!(v0 > 0) || !(v1 > 0) || r0 < 0 || r1 < 0 || r0 > v0 || r1 > v1) return none;
  const deltaPct = r0 > 0 ? Math.round(((r1 / v1 - r0 / v0) / (r0 / v0)) * 100) : null;
  const v = diffVerdict(r0, v0, r1, v1).verdict;
  if (v === 'too_few') return { verdict: 'inconclusive', deltaPct };
  if (v === 'no_change') return { verdict: 'no_change', deltaPct };
  return { verdict: (direction === 'up') === (v === 'worked') ? 'improved' : 'worse', deltaPct };
}

// ------------------------------------------------------------------- reads ---

type StatsRow = {
  rule_id: string;
  fired: number;
  acted: number;
  ignored: number;
  improved: number;
  no_change: number;
  worse: number;
  precision: string | null;
  weight: string;
  thresholds: Record<string, number>;
  muted: boolean;
  muted_reason: string | null;
  muted_level: string | null;
};

const STATS_SQL = (mutedLevel: string) =>
  `select rule_id, fired, acted, ignored, improved, no_change, worse, precision, weight,
          thresholds, muted, muted_reason, ${mutedLevel} as muted_level
     from insight_rule_stats where workspace_id = $1`;

/** Postgres `undefined_column`. */
const isMissingColumn = (err: unknown): boolean =>
  (err as { code?: string } | null)?.code === '42703' || /column .* does not exist/i.test(String((err as Error)?.message ?? ''));

export async function loadCalibration(db: PgDriver, workspaceId: string): Promise<Calibration> {
  // `muted_level` arrives with 0271. A `--dry-run` replay against a database
  // the migration has not reached yet must still run, so a missing column is
  // read as "no level recorded" — the value every row had before 0271.
  let rows: StatsRow[];
  try {
    rows = await db.query<StatsRow>(STATS_SQL('muted_level'), [workspaceId]);
  } catch (err) {
    if (!isMissingColumn(err)) throw err;
    rows = await db.query<StatsRow>(STATS_SQL('null::numeric'), [workspaceId]);
  }
  const stats: Record<string, RuleStats> = {};
  const floors: Record<string, number> = {};
  for (const r of rows) {
    const precision = r.precision == null ? null : Number(r.precision);
    stats[r.rule_id] = {
      ruleId: r.rule_id,
      fired: r.fired,
      acted: r.acted,
      ignored: r.ignored,
      improved: r.improved,
      noChange: r.no_change,
      worse: r.worse,
      precision,
      weight: Number(r.weight),
      thresholds: r.thresholds ?? {},
      muted: r.muted,
      mutedReason: r.muted_reason,
      mutedLevel: r.muted_level == null ? null : Number(r.muted_level),
    };
    // A rule that keeps being right earns a lower bar to speak; one that keeps
    // being wrong has to be more certain before it does.
    if (precision != null) floors[r.rule_id] = clamp(0.12 + 0.2 * (1 - precision), 0.05, 0.45);
  }
  return { stats, floors };
}

export async function loadPriors(db: PgDriver, workspaceId: string): Promise<Record<string, Prior>> {
  // The SQL is named before the call (CVL-371): the glossary guard reads a generic's `>` up to the next `<` as one run of
  // words, and a template right after `>(` would be that run.
  const sql = `select stable_key, first_seen_at, verdict, status
       from insights where workspace_id = $1 and status in ('open', 'acted')`;
  const rows = await db.query<{
    stable_key: string;
    first_seen_at: string;
    verdict: Verdict;
    status: string;
  }>(sql, [workspaceId]);
  const out: Record<string, Prior> = {};
  const now = Date.now();
  for (const r of rows) {
    const weeks = Math.max(0, Math.floor((now - Date.parse(r.first_seen_at)) / (7 * 86_400_000)));
    out[r.stable_key] = {
      weeksOpen: weeks,
      verdict: r.verdict,
      actedButStillFiring: r.status === 'acted',
    };
  }
  return out;
}

// Writing a run lives in its own file (split 2026-10-12, no behaviour change).
export { persistRun, type PersistOptions } from './persist';

// -------------------------------------------------------- stage 7 VERIFY ---

export interface VerifyResult {
  stableKey: string;
  ruleId: string;
  verdict: Verdict;
  deltaPct: number | null;
}

/** Measure every prediction that has come due, against the CURRENT window. */
export async function verifyDue(
  db: PgDriver,
  workspaceId: string,
  set: SignalSet,
  now = new Date(),
): Promise<VerifyResult[]> {
  const today = now.toISOString().slice(0, 10);
  // Named before the call, as in loadPriors (CVL-371).
  const sql = `select id, stable_key, rule_id, status, verdict, first_seen_at, last_seen_at, baseline,
            predicted_metric, predicted_direction, predicted_delta_pct, verify_after, history
       from insights
      where workspace_id = $1 and verdict = 'pending'
        and verify_after is not null and verify_after <= $2`;
  const rows = await db.query<InsightRow>(sql, [workspaceId, today]);
  const out: VerifyResult[] = [];
  for (const r of rows) {
    const measured = r.predicted_metric ? readMetric(set, r.predicted_metric) : { value: null, denominator: null };
    const { verdict, deltaPct } = judge(r.baseline, measured, r.predicted_direction);
    await db.exec(
      `update insights
          set verdict = $2, verified_at = $3,
              observed = $4
        where id = $1`,
      [
        r.id,
        verdict,
        now.toISOString(),
        JSON.stringify({ metric: r.predicted_metric, value: measured.value, denominator: measured.denominator, deltaPct }),
      ],
    );
    out.push({ stableKey: r.stable_key, ruleId: r.rule_id, verdict, deltaPct });
  }
  return out;
}

// --------------------------------------------------------- stage 8 LEARN ---

/**
 * Per-workspace thresholds, learned from THIS site's own distribution.
 *
 * A dead-click rate that is remarkable on a brochure site is background on a
 * configurator. The rule keeps its default as a floor — learning may make a
 * rule stricter on a noisy site, never looser than the shape the rule was
 * written for.
 */
const LEARNABLE: Array<{ ruleId: string; threshold: string; signalKey: string; p: number }> = [
  { ruleId: 'friction.dead-block', threshold: 'minRate', signalKey: 'friction.dead_click', p: 0.75 },
  { ruleId: 'health.slow-page', threshold: 'minPoorShare', signalKey: 'page.slow', p: 0.75 },
  { ruleId: 'paths.exit-spike', threshold: 'overMedian', signalKey: 'page.exit', p: 0 },
];

export function learnThresholds(set: SignalSet): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const l of LEARNABLE) {
    if (l.p === 0) continue; // shape-based, not distribution-based
    const rates = set.signals
      .filter((s) => s.key === l.signalKey && s.rate != null && (s.denominator ?? 0) > 0)
      .map((s) => s.rate as number);
    if (rates.length < 5) continue; // too few pages to have a distribution
    const value = percentile(rates, l.p);
    if (value == null) continue;
    const rule = RULES.find((r) => r.id === l.ruleId);
    const floor = rule?.defaults[l.threshold] ?? value;
    out[l.ruleId] = { ...(out[l.ruleId] ?? {}), [l.threshold]: Math.max(floor, value) };
  }
  return out;
}

/**
 * Fold this run's verdicts and this window's distribution into the rule stats.
 *
 * A REPAIR RE-RUN DOUBLE-COUNTS `fired`. That is deliberate rather than worth
 * a dedup table: the only thing `fired` feeds is the ignore RATIO that mutes a
 * rule, and inflating the denominator makes muting harder, never easier — the
 * safe direction for a bookkeeping artefact to push.
 *
 * `acted` and `ignored` come from the owner's own handling of the row and are
 * counted, but only `ignored` is allowed to change anything — a rule the owner
 * keeps hiding is a rule that is wrong for this site, whereas a rule the owner
 * keeps ticking has proved nothing until the metric moves.
 */
export async function learn(
  db: PgDriver,
  workspaceId: string,
  verified: VerifyResult[],
  set: SignalSet,
  fired: string[],
): Promise<void> {
  const thresholds = learnThresholds(set);
  const ruleIds = new Set([...fired, ...verified.map((v) => v.ruleId), ...Object.keys(thresholds)]);
  for (const ruleId of ruleIds) {
    const mine = verified.filter((v) => v.ruleId === ruleId);
    await db.exec(
      `insert into insight_rule_stats (workspace_id, rule_id, fired, improved, no_change, worse, thresholds)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (workspace_id, rule_id) do update set
         fired = insight_rule_stats.fired + excluded.fired,
         improved = insight_rule_stats.improved + excluded.improved,
         no_change = insight_rule_stats.no_change + excluded.no_change,
         worse = insight_rule_stats.worse + excluded.worse,
         thresholds = case when excluded.thresholds = '{}'::jsonb
                           then insight_rule_stats.thresholds else excluded.thresholds end,
         updated_at = now()`,
      [
        workspaceId,
        ruleId,
        fired.filter((f) => f === ruleId).length,
        mine.filter((v) => v.verdict === 'improved').length,
        mine.filter((v) => v.verdict === 'no_change').length,
        mine.filter((v) => v.verdict === 'worse').length,
        JSON.stringify(thresholds[ruleId] ?? {}),
      ],
    );
  }
  // Precision, weight and the mute are derived in one pass so they can never
  // disagree with the counters they came from.
  await db.exec(
    `update insight_rule_stats s set
       precision = case when (s.improved + s.no_change + s.worse) >= 2
                        then round(s.improved::numeric / (s.improved + s.no_change + s.worse), 3)
                        else null end,
       weight = case when (s.improved + s.no_change + s.worse) >= 2
                     then least(2.0, greatest(0.25,
                          0.5 + 1.5 * (s.improved::numeric / (s.improved + s.no_change + s.worse))))
                     else 1.0 end
                * case when s.fired >= 5 and s.ignored::numeric / greatest(s.fired, 1) >= 0.5
                       then 0.5 else 1.0 end,
       muted = (s.fired >= 8 and s.ignored::numeric / greatest(s.fired, 1) >= 0.8),
       -- A rule that is no longer muted forgets the level it was muted at.
       muted_level = case when (s.fired >= 8 and s.ignored::numeric / greatest(s.fired, 1) >= 0.8)
                          then s.muted_level else null end,
       muted_reason = case when (s.fired >= 8 and s.ignored::numeric / greatest(s.fired, 1) >= 0.8)
                           then 'hidden by the owner ' || s.ignored || ' of ' || s.fired || ' times'
                           else null end,
       updated_at = now()
     where s.workspace_id = $1`,
    [workspaceId],
  );
}

// The owner's own handling of a finding lives in its own file — it is the one
// write here driven by a person rather than by the weekly job, and the counter
// arithmetic it has to get right is worth reading on its own.
export { markInsight, unmuteRule } from './mark';