import type { PgDriver } from './driver';
import type { RankMarket } from './seo-rank';
import { pricingV2On } from './pricing-v2';

/**
 * SEO wave 2, P3 — WHICH BATCH DAYS BUY A MARKET.
 *
 * Since S20 every tracked market was bought every Monday and that was the only
 * rhythm there was. The owner made open-seo the base of the SEO room, and its
 * tracker lets each tracked domain run daily, weekly, monthly or only when the
 * owner presses Check now. So the batch now FIRES every day at 02:00 UTC
 * (`rank-cron`, scripts/railway-fleet.mjs) and ASKS this module, market by
 * market, whether to buy. A day nothing is due on buys nothing and creates no
 * run row.
 *
 * THE CALENDAR, AND WHY IT IS A CALENDAR RATHER THAN "SEVEN DAYS SINCE".
 *   daily    every batch day
 *   weekly   Mondays — the day every market was bought on before this, so an
 *            existing market keeps exactly the bill it had
 *   monthly  the first Monday of each month
 *   manual   never; only Check now (`run-rank-now`) buys it
 * A fixed calendar can be said in a sentence the owner can check ("every
 * Monday") and it cannot drift: a "seven days since the last check" rule moves
 * the day every time a check runs late, and a check the owner ran by hand on a
 * Thursday would silently move his weekly day to Thursday.
 *
 * A SITE'S FIRST RANK RUN BUYS EVERY MARKET IT HAS, whatever their schedules.
 * That is S20's "the first run fires at setup", kept: a site set up on a
 * Tuesday hears about its rankings on Wednesday morning, not the following
 * Monday. "First" means no rank run of this site was ATTEMPTED on an earlier
 * day — a never-attempted first-run marker does not count, and a batch killed
 * half way through its first day resumes that day against the same markets.
 *
 * IT IS THE SITE'S FIRST RUN, NOT A MARKET'S. A market added to a site that has
 * run before waits for its own schedule's day, as every market did before P3.
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * been checked, and that rule would have bought it the first morning after
 * [removed when published: a note that named a real site or a private business detail]
 * before the Monday check of 2026-10-12.
 *
 * IT CANNOT DOUBLE-BUY, AND THAT IS NOT THIS FILE'S DOING. A market due today is
 * bought through intent rows tagged with today's date (`rankIntentTag`), so a
 * second pass, a resume, or a Check now pressed the same morning re-enters at
 * the never-repost fence and buys nothing twice. What this file adds is the
 * other half: a market that is NOT due today is never handed to the batch at
 * all, so a weekly market is not bought on a Tuesday because a daily market on
 * the same site was.
 */

export const RANK_SCHEDULES = ['daily', 'weekly', 'monthly', 'manual'] as const;
export type RankSchedule = (typeof RANK_SCHEDULES)[number];

/** What a row without the column (or before 0223) is bought on. */
export const DEFAULT_RANK_SCHEDULE: RankSchedule = 'weekly';

/** The UTC weekday weekly and monthly checks fall on, 0 = Sunday. */
export const RANK_CHECK_WEEKDAY = 1;

export function isRankSchedule(value: unknown): value is RankSchedule {
  return typeof value === 'string' && (RANK_SCHEDULES as readonly string[]).includes(value);
}

/**
 * Whether a market on `schedule` is due on the batch day `runDate`
 * (`YYYY-MM-DD`, UTC). A schedule this code does not know is never due: a
 * value nobody can explain to the owner must not spend his money.
 */
export function rankMarketDueOn(schedule: string | null | undefined, runDate: string): boolean {
  const day = new Date(`${runDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(runDate) || Number.isNaN(day.getTime())) return false;
  switch (schedule ?? DEFAULT_RANK_SCHEDULE) {
    case 'daily':
      return true;
    case 'weekly':
      return day.getUTCDay() === RANK_CHECK_WEEKDAY;
    case 'monthly':
      return day.getUTCDay() === RANK_CHECK_WEEKDAY && day.getUTCDate() <= 7;
    default:
      return false;
  }
}

/** A tracked market with the schedule it is bought on. */
export interface ScheduledRankMarket extends RankMarket {
  schedule: RankSchedule;
}

interface DueRow {
  target_domain: string;
  depth: number;
  location_code: number;
  language_code: string;
  device: string;
  keywords: string[] | null;
  schedule: string | null;
  site_ran_before: boolean;
}

/**
 * EVERY market of this site the batch should buy on `runDate`, in
 * `rankMarkets`' order (the confirmed Market first, then the key's own order —
 * the first one is the one the workspace-level halves ride).
 *
 * Only markets holding keywords come back: a market with none has nothing to
 * buy, which is `marketsWithKeywords`' rule in the runner too.
 *
 * THE SCHEDULE IS READ THROUGH `to_jsonb(t)`, NOT AS A COLUMN, on purpose.
 * This is the money path, and a deploy that lands before 0223 is applied would
 * otherwise fail every batch on "column schedule does not exist" — a missed
 * week for every site. Read this way a row without the column is 'weekly',
 * which is exactly what it was bought on before.
 */
export async function rankMarketsDueOn(
  db: PgDriver,
  workspaceId: string,
  runDate: string,
  v2: boolean = pricingV2On(),
  { all = false }: { all?: boolean } = {},
): Promise<ScheduledRankMarket[]> {
  // Pricing v2: keywords are checked on the plan's cadence (paid daily, Free weekly), not a stored choice;
  // a market the owner set to manual stays manual.
  const cadence = v2
    ? ((await db.query<{ cadence: string | null }>(
        `SELECT a.cadence FROM workspaces w, public.cvl_account_allowances(w.billing_account_id) a
          WHERE w.id = $1 AND a.kind = 'keywords'`, [workspaceId]))[0]?.cadence ?? null)
    : null;
  const rows = await db.query<DueRow>(
    `SELECT t.target_domain, t.depth, t.location_code, t.language_code, t.device, t.keywords,
            to_jsonb(t) ->> 'schedule' AS schedule,
            EXISTS (
              SELECT 1 FROM operator_runs r
               WHERE r.workspace_id = t.workspace_id
                 AND r.run_type = 'seo_rank_batch'
                 AND r.run_date < $2::date
                 AND r.attempt > 0
            ) AS site_ran_before
       FROM seo_rank_targets t
      WHERE t.workspace_id = $1 AND cardinality(t.keywords) > 0
      ORDER BY t.is_primary DESC, t.location_code, t.language_code, t.device`,
    [workspaceId, runDate],
  );
  return rows
    .map((row) => (cadence && row.schedule !== 'manual' ? { ...row, schedule: cadence } : row))
    // S35: `all` is every market the site tracks on a schedule (not manual), whatever today is: the 2-weekly
    // deep checks fall on each search's own day, which need not be its market's top-10 day.
    .filter((row) => (all ? row.schedule !== 'manual' : !row.site_ran_before || rankMarketDueOn(row.schedule, runDate)))
    .map((row) => ({
      targetDomain: row.target_domain,
      depth: row.depth,
      locationCode: row.location_code,
      languageCode: row.language_code,
      device: row.device,
      keywords: row.keywords ?? [],
      schedule: isRankSchedule(row.schedule) ? row.schedule : DEFAULT_RANK_SCHEDULE,
    }));
}
