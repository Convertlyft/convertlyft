import type { PgDriver } from './driver';
import { isCustomEvent } from './event-meaning';
import type { StageRule } from './stage-rules';

/**
 * WHAT COUNTS AS THE SITE'S RESULT (owner rulings 15 Nov: to-do 10, "confirm = counts, forward-only", and Q-S10, one
 * "What counts as your result?" panel). The result is the site's sale, enquiry or sign-up (owner-words RESULTS).
 *
 * THE LEVER IS THE RESULT STEP. A key counts as the result when it is mapped to the stage model's purchase step (the
 * one /summary reads as `pst`): ingest resolves every new event against the mappings (mappings.ts resolveStage) and
 * stamps the visit converted when it lands there. The stamp is stored once and never re-read, so a key added here
 * counts from the next event on and stored events keep the step they had: FORWARD-ONLY BY CONSTRUCTION. What an event
 * MEANS (event-meaning-store.ts) feeds the warnings and the funnel suggester, never the count.
 *
 * ADDITIVE. Counting a key adds a plain mapping to the result step beside whatever it had (a step such as Intent).
 * The deepest step wins at ingest, so it counts as the result while it is there; Remove deletes that mapping alone,
 * and the key falls back to the step it had. A sent form keeps the Intent step's rule (resolveStage): a form settled
 * as something that is not for getting in touch or signing up never counts.
 *
 * THE LIST (readResultCounting) is the last RESULT_WINDOW_DAYS UTC days of the daily rollup (rollup_daily_events,
 * keyed by site and day): bounded and indexed, never an events read.
 */

export const RESULT_WINDOW_DAYS = 30;
/** The site's own keys listed, the most sent first. */
export const MAX_OWN_CHOICES = 30;
/** Keys in one save. */
export const MAX_COUNT_KEYS = 50;

/** Our tag's keys that can be a result, in the order the panel lists them. */
export const RESULT_TAG_KEYS: readonly string[] = Object.freeze(['purchase', 'form_submit', 'contact_click', 'signup_joined']);
/** Offered on a service or lead-gen site as a suggestion the owner confirms, never ticked for them. */
export const SUGGESTED_KEYS: readonly string[] = Object.freeze(['form_submit', 'contact_click']);
const SUGGEST_FOR: ReadonlySet<string> = new Set(['service', 'lead_gen']);

export interface ResultChoice {
  key: string;
  /** Times sent in the window (the rollup's events). */
  events: number;
  /** It counts as the result now. */
  counts: boolean;
  /** Offered, not ticked (a service or lead-gen site's sent form and contact tap). */
  suggested: boolean;
  /** One of the site's own keys (not our tag's). */
  own: boolean;
}

export interface ResultCounting {
  windowDays: number;
  /** The stored type when Confirmed or Estimated; null otherwise. */
  siteType: string | null;
  /** The site has a result step to count into. */
  hasStep: boolean;
  /** Every key that counts as the result now, sorted. */
  counting: string[];
  /**
   * CVL-1042: keys that count only where a rule matches (a page view only on one page), with the rule, set by our
   * team. Never in `counting`: the key alone does not count, and Remove does not take a rule away.
   */
  countingRules: Array<{ key: string; rule: StageRule }>;
  choices: ResultChoice[];
}

/** The panel's list from the window's counts, what counts now and the site type. Pure. */
export function resultChoices(
  rows: ReadonlyArray<{ key: string; events: number }>,
  counting: readonly string[],
  siteType: string | null,
): ResultChoice[] {
  const counts = new Set(counting);
  const sent = new Map(rows.filter((r) => r.events > 0).map((r) => [r.key, r.events]));
  const suggest = siteType !== null && SUGGEST_FOR.has(siteType);
  const choice = (key: string): ResultChoice => ({
    key,
    events: sent.get(key) ?? 0,
    counts: counts.has(key),
    suggested: suggest && SUGGESTED_KEYS.includes(key) && !counts.has(key),
    own: isCustomEvent(key),
  });
  const ours = RESULT_TAG_KEYS.filter((k) => sent.has(k) || counts.has(k) || (suggest && SUGGESTED_KEYS.includes(k)));
  const own = [...new Set([...sent.keys(), ...counts])]
    .filter((k) => isCustomEvent(k))
    .sort((a, b) => (sent.get(b) ?? 0) - (sent.get(a) ?? 0) || (a < b ? -1 : 1))
    .slice(0, MAX_OWN_CHOICES);
  // A key that counts is always listed, even past the cap.
  const kept = new Set(own);
  for (const k of counting) if (isCustomEvent(k) && !kept.has(k)) own.push(k);
  return [...ours, ...own].map(choice);
}

/** The result step: the stage model's first purchase step, as /summary's `pst` picks it. */
async function resultStep(db: Pick<PgDriver, 'query'>, ws: string): Promise<string | null> {
  const [row] = await db.query<{ id: string }>(
    `select s.id from stages s join funnels f on f.id = s.funnel_id
      where f.workspace_id = $1 and f.kind = 'stage_model' and s.key = 'purchase'
      order by s.position asc, s.id limit 1`,
    [ws],
  );
  return row?.id ?? null;
}

async function countingKeys(db: Pick<PgDriver, 'query'>, ws: string, step: string): Promise<string[]> {
  const rows = await db.query<{ event_key: string }>(
    'select distinct event_key from event_mappings where workspace_id = $1 and stage_id = $2 and rule is null order by event_key',
    [ws, step],
  );
  return rows.map((r) => r.event_key);
}

async function countingRules(db: Pick<PgDriver, 'query'>, ws: string, step: string): Promise<ResultCounting['countingRules']> {
  const rows = await db.query<{ event_key: string; rule: StageRule }>(
    'select event_key, rule from event_mappings where workspace_id = $1 and stage_id = $2 and rule is not null order by event_key, rule::text',
    [ws, step],
  );
  return rows.map((r) => ({ key: r.event_key, rule: r.rule }));
}

/** The panel's read: the window's counts, what counts now, and the site type (Confirmed or Estimated). */
export async function readResultCounting(db: Pick<PgDriver, 'query'>, ws: string): Promise<ResultCounting> {
  const [step, sent, [type]] = await Promise.all([
    resultStep(db, ws),
    db.query<{ key: string; events: number }>(
      `select event_key as key, sum(events)::int as events from rollup_daily_events
        where workspace_id = $1 and day >= (now() at time zone 'UTC')::date - ($2::int - 1)
        group by 1`,
      [ws, RESULT_WINDOW_DAYS],
    ),
    db.query<{ type: string }>(`select type from site_types where workspace_id = $1 and status in ('confirmed', 'estimated')`, [ws]),
  ]);
  const [counting, rules] = step ? await Promise.all([countingKeys(db, ws, step), countingRules(db, ws, step)]) : [[], []];
  const siteType = type?.type ?? null;
  return {
    windowDays: RESULT_WINDOW_DAYS, siteType, hasStep: step !== null, counting, countingRules: rules, choices: resultChoices(sent, counting, siteType),
  };
}

/** Count these keys as the result from now on. Null: the site has no result step. */
export async function countAsResult(db: PgDriver, ws: string, keys: readonly string[]): Promise<{ added: string[]; already: string[] } | null> {
  const step = await resultStep(db, ws);
  if (!step) return null;
  const want = [...new Set(keys)].sort();
  const added = await db.query<{ event_key: string }>(
    `insert into event_mappings (workspace_id, event_key, stage_id, rule)
     select $1, k, $2, null from unnest($3::text[]) as k
     on conflict (workspace_id, event_key, stage_id) do nothing
     returning event_key`,
    [ws, step, want],
  );
  const fresh = new Set(added.map((r) => r.event_key));
  return { added: want.filter((k) => fresh.has(k)), already: want.filter((k) => !fresh.has(k)) };
}

/** Stop counting this key as the result from now on. False: it did not count. */
export async function stopCountingAsResult(db: PgDriver, ws: string, key: string): Promise<boolean> {
  const step = await resultStep(db, ws);
  if (!step) return false;
  const gone = await db.query<{ event_key: string }>(
    // A rule row (CVL-1042) is our team's, never removed from here.
    'delete from event_mappings where workspace_id = $1 and event_key = $2 and stage_id = $3 and rule is null returning event_key',
    [ws, key, step],
  );
  return gone.length > 0;
}
