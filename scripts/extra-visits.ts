/**
 * EXTRA VISITS — the month's charge for the visits above the top step (CVL-590, CVL-585 S6; owner grill Q16–Q19).
 *
 *   npm run extra-visits                       # Railway cron, daily 23:55 UTC (scripts/railway-fleet.mjs)
 *   npm run extra-visits -- --dry-run          # the report only, whatever the flag says
 *   npm run extra-visits -- --dry-run --month 2026-10
 *
 * Every day it writes the open month's terms; from the 2nd it decides the month before from its terms, once
 * (packages/db/src/extra-visits-job.ts). With the runtime flag extra_visits_charge off (the default) it decides and
 * charges nothing: it reports one line per account, what it would charge or why not. On, it charges through Stripe,
 * once per account and month. --dry-run writes nothing at all: no terms, no stored count, no run marker (review of
 * #1840 r4). Every other run records its run for cron-health: 'failed' when any account could not be counted or
 * charged, so the ops alerter hears of it.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import { stripeInvoicer } from '../apps/connect-server/lib/extra-visits-invoicer';
import { stripeEnv } from '../apps/connect-server/lib/stripe-env';
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { runExtraVisits, type ExtraVisitsRow, type Invoicer, type RunOptions } from '../packages/db/src/extra-visits-job';
import { recordJobRun } from '../packages/db/src/job-runs';
import { EXTRA_VISITS_CHARGE_FLAG } from '../packages/db/src/pricing-v2';
import { isFlagOn } from '../packages/db/src/runtime-flags';
import { previousMonth, utcMonth } from '../packages/db/src/usage-counters';

export const JOB = 'extra-visits';

export interface ExtraVisitsRun {
  /** The month decided this run (the month before, from the 2nd; or --month), or null. */
  month: string | null;
  charge: boolean;
  rows: ExtraVisitsRow[];
  /** Why charging did not happen though the flag is on: no Stripe key. */
  skipped?: string;
}

export async function runExtraVisitsJob(
  db: PgDriver,
  opts: { now?: Date; dryRun?: boolean; month?: string; invoicer?: Invoicer | null; env?: Record<string, string | undefined>; visits?: RunOptions['visits'] } = {},
): Promise<ExtraVisitsRun> {
  const now = opts.now ?? new Date();
  // A month still open would be decided, for good, from a part of its visits (review of #1840 r2): report it only.
  if (opts.month !== undefined && !opts.dryRun && opts.month >= utcMonth(now)) throw new Error('--month must be a closed month, or use --dry-run');
  const month = opts.month ?? (now.getUTCDate() >= 2 ? previousMonth(utcMonth(now)) : null);
  const flagOn = !opts.dryRun && (await isFlagOn(db as never, EXTRA_VISITS_CHARGE_FLAG));
  let invoicer = opts.invoicer ?? null;
  if (flagOn && invoicer === null) {
    const stripe = stripeEnv(opts.env ?? process.env);
    invoicer = stripe ? stripeInvoicer(stripe) : null;
  }
  const charge = flagOn && invoicer !== null;
  // Every run writes the open month's terms (extra-visits-job.ts step 1), the flag off or not, so a month's terms
  // are there the day charging is turned on. With the flag on and no key, nothing is decided or charged.
  const skipped = flagOn && !charge ? 'charging is on but no Stripe key is set (CVL_STRIPE_SECRET_KEY)' : undefined;
  const rows = await runExtraVisits(db, charge ? invoicer : null, { now, charge, dryRun: opts.dryRun, month: opts.month, visits: opts.visits });
  const n = (s: ExtraVisitsRow['status']) => rows.filter((r) => r.status === s).length;
  const failed = n('failed') > 0 || skipped !== undefined;
  if (!opts.dryRun) {
    await recordJobRun(db, {
      job: JOB,
      outcome: failed ? 'failed' : 'ok',
      counts: {
        month, charge, accounts: rows.length, charged: n('charged'), dry_run: n('dry_run'), none: n('none'), failed: n('failed'),
        cents: rows.filter((r) => r.status === 'charged' || r.status === 'dry_run').reduce((s, r) => s + (r.cents ?? 0), 0),
      },
      detail: skipped ?? (failed ? rows.filter((r) => r.status === 'failed').slice(0, 20).map((r) => `${r.account_id} ${r.month}: ${r.reason}`).join('; ') : null),
      ranAt: opts.now ? opts.now.toISOString() : undefined,
    });
  }
  return { month, charge, rows, ...(skipped ? { skipped } : {}) };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf('--month');
  const month = at > -1 ? `${args[at + 1]}-01` : undefined;
  if (month !== undefined && !/^\d{4}-\d{2}-01$/.test(month)) throw new Error('--month takes YYYY-MM');
  const db = await openDriver();
  try {
    const out = await runExtraVisitsJob(db, { dryRun: args.includes('--dry-run'), month });
    for (const r of out.rows) console.log(JSON.stringify(r));
    console.log(`${JOB}: ${out.month ?? '-'} ${out.charge ? 'charging' : 'report only'}: ${out.rows.length} account(s)${out.skipped ? ` (${out.skipped})` : ''}`);
    if (out.rows.some((r) => r.status === 'failed')) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

// THE MODULE IS THE JOB, EXCEPT UNDER THE TEST RUNNER (rank-cron.ts): vite-node puts no script path in process.argv
// (scripts/tests/cron-entry-points.test.ts).
if (!process.env.VITEST) {
  main().catch((error) => {
    console.error(`${JOB}: ${(error as Error).stack ?? error}`);
    process.exit(1);
  });
}
