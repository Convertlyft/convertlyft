import { creditsSpentBetween, creditsSpentByAction } from './credit-ledger';
import type { MemberStore } from './members';
import { billingPeriod, fitsPlan, type SoldPlanId } from './plans';
import { readAccountMeters, type Usage } from './usage';
import { countAccountUsage } from './usage-counters';

/**
 * THE PLANS & BILLING PAGE'S READS (pricing spec §5.1) — beside the ledger
 * summary the page already had, the three things it draws that nothing else
 * read before:
 *
 *   meters  the month's visits, pages and replays for the account, against
 *           the plan's quotas (0267) — the same read the usage panel makes;
 *   drawn   what drew credits this month, by the ledger's own action;
 *   fits    the smallest plan (and Scale step) whose allowances cover the
 *           LAST 30 DAYS of visits, pages and credits, with the basis it was
 *           read from — so "fits your usage" is a counted claim, never a nudge.
 *
 * THE 30-DAY BASIS IS COUNTED AT MOST ONCE AN HOUR per account and kept in
 * `account_usage_fit` (0268): a month of sessions is not a thing to scan on
 * every page read, and the fit changes slowly. The row says when it was
 * counted, and the page prints that. Nothing here sets a price, grants, or
 * spends.
 */

/** "Fits your usage" reads this many whole UTC days back from today, inclusive of today. */
export const FITS_WINDOW_DAYS = 30;
/** A stored basis older than this is recounted on the read. */
export const FITS_CACHE_MS = 60 * 60 * 1000;

export interface PlanPageReads {
  meters: Usage['meters'];
  drawn: Array<{ action: string; credits: number }>;
  fits: {
    plan: SoldPlanId;
    /** The Scale step, when the fit is Scale. */
    visits: number | null;
    /** True past the top step: the spec's "email us", never an invented plan. */
    over: boolean;
    basis: { visits: number; pages: number; credits: number; from: string; to: string; days: number; as_of: string };
  } | null;
}

interface FitRow {
  from_day: string;
  to_day: string;
  visits: number | string;
  pages: number | string;
  credits: number | string;
  computed_at: string;
}

const FIT_ROW = `from_day::text, to_day::text, visits, pages, credits::text, computed_at::text`;

export async function readPlanPage(db: MemberStore, workspaceId: string, opts: { now?: Date } = {}): Promise<PlanPageReads> {
  const now = opts.now ?? new Date();
  // 0245: the pool's months are UTC, and so is the window.
  const period = billingPeriod(now, 'UTC');
  const [acct] = await db.query<{ id: string | null }>('select billing_account_id::text as id from workspaces where id = $1', [workspaceId]);
  const meters = await readAccountMeters(db, workspaceId, now);
  const drawn = acct?.id ? await creditsSpentByAction(db, workspaceId, period) : [];
  if (!acct?.id) return { meters, drawn, fits: null };

  let fit = (await db.query<FitRow>(`select ${FIT_ROW} from account_usage_fit where account_id = $1`, [acct.id]))[0] ?? null;
  if (!fit || now.getTime() - new Date(fit.computed_at).getTime() > FITS_CACHE_MS) {
    fit = await countFit(db, acct.id, workspaceId, now);
  }
  const basis = { visits: Number(fit.visits), pages: Number(fit.pages), credits: Number(fit.credits) };
  return {
    meters,
    drawn,
    fits: {
      ...fitsPlan(basis),
      basis: { ...basis, from: fit.from_day, to: fit.to_day, days: FITS_WINDOW_DAYS, as_of: fit.computed_at },
    },
  };
}

/** Count the window and store it (upsert), stamped with the caller's clock. */
async function countFit(db: MemberStore, accountId: string, workspaceId: string, now: Date): Promise<FitRow> {
  // [today − 29 days 00:00, tomorrow 00:00): thirty whole UTC days, today included.
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const from = new Date(to.getTime() - FITS_WINDOW_DAYS * 86_400_000);
  const day = (d: Date): string => d.toISOString().slice(0, 10);
  // `countAccountUsage` needs only `query`, which is all a MemberStore has.
  const counters = db as unknown as Parameters<typeof countAccountUsage>[0];
  const usage = await countAccountUsage(counters, accountId, day(from), day(to));
  const credits = await creditsSpentBetween(db, workspaceId, from.toISOString(), to.toISOString());
  const rows = await db.query<FitRow>(
    `insert into account_usage_fit (account_id, from_day, to_day, visits, pages, credits, computed_at)
     values ($1, $2::date, $3::date, $4, $5, $6, $7::timestamptz)
     on conflict (account_id) do update
       set from_day = excluded.from_day, to_day = excluded.to_day, visits = excluded.visits,
           pages = excluded.pages, credits = excluded.credits, computed_at = excluded.computed_at
     returning ${FIT_ROW}`,
    [accountId, day(from), day(now), usage.visits, usage.pages, credits, now.toISOString()],
  );
  return rows[0]!;
}
