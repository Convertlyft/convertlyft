/**
 * WHAT AN EXPERIMENT ACTUALLY SHOWED — and, far more often, what it cannot show
 * yet.
 *
 * The counting half is ordinary SQL. The half that matters is the REFUSAL: at
 * [removed when published: a note that named a real site or a private business detail]
 * of its life with no answer, and a panel that shows a green arrow during that
 * period is not reporting a result, it is reporting noise with a direction.
 * `voice.md` forbids exactly this — "your traffic is up 40% because of our
 * change" — and a statistics feature is where that rule is easiest to break by
 * accident.
 *
 * So `readExperiment` returns counts and rates always, and a WINNER only when
 * the difference clears a real bar. Until then it says so, in words.
 *
 * TWO HEALTH SIGNALS RIDE ALONGSIDE, because a broken experiment and a null
 * result look identical in the numbers:
 *
 *   `missedByArm` — the audience matched and the ELEMENT WAS ABSENT. Divergence
 *   between arms means the selector or the assignment is broken, and the panel
 *   must say the test is untrustworthy rather than report its number.
 *
 *   sample-ratio mismatch — arms arriving in the wrong proportion. Assignment is
 *   a hash and should split as configured; when it does not, something upstream
 *   is filtering one arm and the comparison is meaningless.
 *
 * See `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md` §6.7 and §7.
 */
import type { PgDriver } from './driver';
import { srmPValue } from './experiment-stats';
import { OCCURRED_AT_MAX_AHEAD_MS } from './ingest-caps';

export interface ArmResult {
  readonly arm: string;
  readonly control: boolean;
  /** Visitors who could see the change: audience matched AND element present. */
  readonly exposed: number;
  /** Of those, how many did the goal afterwards. */
  readonly converted: number;
  /** Percent, or null over zero exposed — never 0. */
  readonly rate: number | null;
}

export interface ExperimentReading {
  readonly arms: readonly ArmResult[];
  /** Arms whose share of traffic is far from the split they were given. */
  readonly ratioSuspect: boolean;
  /** The sentence the owner reads. Never names a winner it cannot support. */
  readonly verdictLine: string;
  /** True only when one arm is genuinely ahead. */
  readonly decided: boolean;
}

/**
 * Per arm: exposed visitors, and how many of them did the goal AFTER their
 * first exposure.
 *
 * "AFTER" IS LOAD-BEARING. A visitor who bought before they ever saw the
 * variant did not buy because of it, and counting them would let an experiment
 * inherit conversions that predate it — which flatters whichever arm happens to
 * hold more returning customers.
 */
export async function readArmCounts(
  db: PgDriver,
  workspaceId: string,
  experimentId: string,
  /** Null counts exposures only (G1): the split check needs no goal. */
  goalEventKey: string | null,
  goalPath: string | null,
): Promise<ArmResult[]> {
  const rows = await db.query<{ arm: string; control: boolean; exposed: number; converted: number }>(
    `WITH exposure AS (
       SELECT e.properties->>'arm' AS arm,
              (e.properties->>'control')::boolean AS control,
              e.visitor_id,
              MIN(e.occurred_at) AS first_seen
         FROM events_v2 e
        WHERE e.workspace_id = $1
          AND e.event_key = 'experiment_exposure'
          AND e.properties->>'experiment_id' = $2
        GROUP BY 1, 2, 3
     ),
     converted AS (
       SELECT x.arm, x.visitor_id
         FROM exposure x
         JOIN events_v2 g
           ON g.workspace_id = $1
          AND g.visitor_id = x.visitor_id
          AND $3::text IS NOT NULL
          AND g.event_key = $3
          AND g.occurred_at >= x.first_seen
          AND ($4::text IS NULL OR g.path LIKE '%' || $4 || '%')
        GROUP BY 1, 2
     )
     SELECT x.arm,
            bool_or(x.control) AS control,
            COUNT(DISTINCT x.visitor_id)::int AS exposed,
            COUNT(DISTINCT c.visitor_id)::int AS converted
       FROM exposure x
       LEFT JOIN converted c ON c.arm = x.arm AND c.visitor_id = x.visitor_id
      GROUP BY x.arm
      ORDER BY bool_or(x.control) DESC, x.arm ASC`,
    [workspaceId, experimentId, goalEventKey, goalPath],
  );
  return rows.map((r) => ({
    arm: r.arm,
    control: r.control === true,
    exposed: r.exposed,
    converted: r.converted,
    // A RATE OVER ZERO EXPOSED IS NULL, NOT ZERO — the law cvl_kpi already
    // obeys. "0% converted" about an arm nobody entered is a claim about
    // behaviour that nothing measured.
    rate: r.exposed === 0 ? null : Math.round((r.converted / r.exposed) * 10000) / 100,
  }));
}

/** CVL-738: how far past its received_at ingest lets an event's occurred_at go (ingest-caps.ts), the slack of every
 *  arm read's received_at floor. Derived, so a wider clamp widens the floors with it. */
export const RECEIVED_SLACK = `${OCCURRED_AT_MAX_AHEAD_MS / 1000} seconds`;

/**
 * G5: per arm, the counts the results engine needs — exposed people, how many
 * did the goal after first exposure, how many did it in the 28 days BEFORE
 * (the CUPED covariate), and both. ONE query, bounded to this experiment's
 * exposed visitors and, for the goal, to 28 days before each one's first
 * exposure onward.
 */
export async function readArmStats(
  db: PgDriver,
  workspaceId: string,
  experimentId: string,
  goalEventKey: string | null,
  goalPath: string | null,
): Promise<Array<{ arm: string; control: boolean; n: number; y: number; xs: number; xy: number }>> {
  const rows = await db.query<{ arm: string; control: boolean; n: number; y: number; xs: number; xy: number }>(
    // CVL-738: x and g are each computed once (MATERIALIZED): left to the planner, the per-visitor goal read ran again
    // [removed when published: a note that named a real site or a private business detail]
    // goal events are one bounded set, joined by visitor, and every read has a received_at floor that loses no counted
    // row, so a month the experiment cannot reach is never scanned: an exposure is received after its experiment was
    // created (none known: no floor), and an event's occurred_at is at most RECEIVED_SLACK past its received_at (ingest's
    // clamp), so a goal 28 days before the earliest exposure was received after that, less the slack.
    `WITH x AS MATERIALIZED (
       SELECT e.properties->>'arm' AS arm,
              bool_or((e.properties->>'control')::boolean) AS control,
              e.visitor_id,
              MIN(e.occurred_at) AS first_seen
         FROM events_v2 e
        WHERE e.workspace_id = $1
          AND e.event_key = 'experiment_exposure'
          AND e.properties->>'experiment_id' = $2
          AND e.received_at >= coalesce((SELECT s.created_at FROM swap_experiments s WHERE s.workspace_id = $1 AND s.id::text = $2),
                                        '-infinity'::timestamptz) - interval '${RECEIVED_SLACK}'
        GROUP BY 1, 3
     ),
     goal AS MATERIALIZED (
       SELECT ge.visitor_id, ge.occurred_at
         FROM events_v2 ge
        WHERE ge.workspace_id = $1
          AND $3::text IS NOT NULL
          AND ge.event_key = $3
          AND ($4::text IS NULL OR ge.path LIKE '%' || $4 || '%')
          AND ge.received_at >= (SELECT MIN(first_seen) FROM x) - interval '28 days ${RECEIVED_SLACK}'
          AND ge.visitor_id IN (SELECT visitor_id FROM x)
     ),
     g AS MATERIALIZED (
       SELECT x.arm, x.visitor_id,
              bool_or(goal.occurred_at >= x.first_seen) AS y,
              bool_or(goal.occurred_at < x.first_seen) AS pre
         FROM x
         JOIN goal
           ON goal.visitor_id = x.visitor_id
          AND goal.occurred_at >= x.first_seen - interval '28 days'
        GROUP BY 1, 2
     )
     SELECT x.arm,
            bool_or(x.control) AS control,
            COUNT(*)::int AS n,
            (COUNT(*) FILTER (WHERE g.y))::int AS y,
            (COUNT(*) FILTER (WHERE g.pre))::int AS xs,
            (COUNT(*) FILTER (WHERE g.y AND g.pre))::int AS xy
       FROM x
       LEFT JOIN g ON g.arm = x.arm AND g.visitor_id = x.visitor_id
      GROUP BY x.arm
      ORDER BY bool_or(x.control) DESC, x.arm ASC`,
    [workspaceId, experimentId, goalEventKey, goalPath],
  );
  return rows.map((r) => ({ ...r, control: r.control === true }));
}

/**
 * Is one arm genuinely ahead?
 *
 * A two-proportion z test at 95%, which is the same bar the pre-flight sizes
 * for — so a test that reaches its planned sample is a test this can answer,
 * and the two halves of the feature cannot disagree about what "enough" means.
 */
function ahead(control: ArmResult, variant: ArmResult): boolean {
  if (control.exposed === 0 || variant.exposed === 0) return false;
  const p1 = control.converted / control.exposed;
  const p2 = variant.converted / variant.exposed;
  const pooled = (control.converted + variant.converted) / (control.exposed + variant.exposed);
  if (pooled === 0 || pooled === 1) return false;
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / control.exposed + 1 / variant.exposed));
  if (se === 0) return false;
  return Math.abs((p2 - p1) / se) >= 1.96;
}

/** The sample-ratio alarm: chi-square p below this is not sampling noise. */
export const SRM_ALPHA = 0.001;

/**
 * Arms arriving far from the split they were given: a chi-square
 * goodness-of-fit against the CONFIGURED split, alarming at p < 0.001 (S35,
 * docs/seo-s35-wall-experiment.md). It replaced a fixed 20% band off an EVEN
 * split, which ignored `arms_split` and let a 10% deviation at N = 1,000 —
 * already p < 0.001 — through. `split` is control first, as the arms are
 * ordered; without one, the arms are taken as even.
 */
function ratioMismatch(arms: readonly ArmResult[], split?: readonly number[]): boolean {
  const weights = split && split.length === arms.length ? split : arms.map(() => 1);
  return srmPValue(arms.map((a) => a.exposed), weights) < SRM_ALPHA;
}

export interface ReadOptions {
  /** `swap_experiments.arms_split`, control first. */
  readonly split?: readonly number[];
  /**
   * A pre-registered, fixed-horizon test (swap_experiments.plan_doc set, S35):
   * read ONCE, by its own job, at its horizon. Any other reading shows counts
   * labelled "not a result" and never a winner — re-testing on every read is
   * the peeking that inflates false positives.
   */
  readonly fixedHorizon?: boolean;
}

export function readExperiment(arms: readonly ArmResult[], opts: ReadOptions = {}): ExperimentReading {
  const control = arms.find((a) => a.control);
  const variants = arms.filter((a) => !a.control);
  const ratioSuspect = ratioMismatch(arms, opts.split);

  if (!control || variants.length === 0) {
    return {
      arms,
      ratioSuspect,
      decided: false,
      verdictLine: 'This experiment has no control arm on record yet, so there is nothing to compare against.',
    };
  }
  if (ratioSuspect) {
    return {
      arms,
      ratioSuspect,
      decided: false,
      verdictLine:
        'The arms are not arriving in the proportions they were given, which means something is filtering ' +
        'one of them. Until that is explained the comparison cannot be trusted, whatever the numbers say.',
    };
  }
  if (opts.fixedHorizon) {
    return {
      arms,
      ratioSuspect,
      decided: false,
      verdictLine:
        'Running counts, not a result. This test was registered in advance to be read once, at its horizon, ' +
        'by its own job; until then these numbers say nothing about which arm wins.',
    };
  }

  const winner = variants.find((v) => ahead(control, v));
  if (!winner) {
    return {
      arms,
      ratioSuspect,
      decided: false,
      // "WE CANNOT SAY YET" IS THE HONEST ANSWER AND THE REQUIRED ONE. It is
      // not the same as "no difference", and voice.md forbids the second before
      // an equivalence test passes.
      verdictLine:
        'No arm is ahead by enough to call yet. That is not the same as "no difference" — it means the ' +
        'numbers so far are within what chance produces. Leave it running, or stop it because you have ' +
        'learned enough, but do not read a winner into it.',
    };
  }
  const direction = (winner.rate ?? 0) >= (control.rate ?? 0) ? 'ahead of' : 'behind';
  return {
    arms,
    ratioSuspect,
    decided: true,
    verdictLine: `${winner.arm} is ${direction} the control by more than chance explains, on ${winner.exposed.toLocaleString('en-GB')} people.`,
  };
}
