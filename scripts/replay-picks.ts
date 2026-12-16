/**
 * REPLAY PICKS — E9 (SPEED-SCALE-BUILD): "What to watch". Once a day, for every site with scored
 * recordings that started on its previous report day (its own zone, K2), the three with the highest friction score
 * (E8), each with a line built by code from its counted events and, where allowed, a narration.
 *
 * [removed when published: a note that named a real site or a private business detail]
 *
 * The narration is a routed model call (narrateRun, class `replay_summary`), metered into
 * vendor_calls as feature `replay-summary`, and kept only when every numeral in it is in the
 * payload (packages/db/src/replay-picks.ts). It runs only for a site on a paid plan, or one named
 * in REPLAY_SUMMARY_WORKSPACES (comma-separated ids): the spec has the cost per summary measured
 * in vendor_calls before it goes on Free. A site that already has the day's picks is never picked
 * (or paid for) again. Runs as the fleet's role (cvl_cron, granted replay_picks in 0289).
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { SITES_TO_PICK_SQL, SUMMARY_SPINE, pickSite, type PickDeps } from '../packages/db/src/replay-picks';
import { getWorkspacePlan } from '../packages/db/src/workspace-plan';
import { operatorCostCap, spendBlock } from '../packages/db/src/operator-budget';
import { narrateRun } from '../packages/operator/src/operator-narrate';
import { resolveRunModel } from '../packages/db/src/operator-routing';
import { recordVendorCall } from '../apps/web/vendor-calls.mjs';

export const JOB = 'replay-picks';
const RUN_CLASS = 'replay_summary' as const;

/**
 * The same checks as every paid action (Monetization's contract, 0276): the account may spend
 * (not suspended, under the platform cap), and the site is under its own daily
 * ceiling. This job's vendor_calls rows count toward that ceiling by themselves.
 */
export async function spendRefusal(db: PgDriver, ws: string): Promise<string | null> {
  const block = await spendBlock(db, ws);
  if (block) return block;
  const [row] = await db.query<{ spent: string | null }>('select cvl_site_day_spend($1)::text as spent', [ws]);
  const { capUsd } = await operatorCostCap(db, ws);
  return Number(row?.spent ?? 0) >= capUsd ? 'daily-cap' : null;
}

async function narrationFor(db: PgDriver, ws: string, allowList: Set<string>): Promise<PickDeps['narrate']> {
  if (!process.env.OPENROUTER_API_KEY) return null;
  const plan = await getWorkspacePlan(db, ws);
  const paid = plan.effective !== null && plan.effective !== 'free';
  if (!paid && !allowList.has(ws)) return null;
  const model = resolveRunModel(RUN_CLASS).model;
  return async (payload) => {
    const refused = await spendRefusal(db, ws);
    if (refused) return { refused };
    const out = await narrateRun(RUN_CLASS, payload, SUMMARY_SPINE, {
      onVendorCall: (facts) => recordVendorCall(db, { ...facts, workspaceId: ws, feature: 'replay-summary', actionKind: 'background' }),
    });
    return { text: out.reportMd, model };
  };
}

export async function runReplayPicks(
  db: PgDriver,
  opts: { now?: Date; allowList?: Set<string> } = {},
): Promise<{ sites: number; picks: number; summaries: number; held: number; refused: number; errors: string[] }> {
  const now = opts.now ?? new Date();
  const allowList = opts.allowList ?? new Set((process.env.REPLAY_SUMMARY_WORKSPACES ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  // Each site's own yesterday, in its report zone (K2).
  const sites = await db.query<{ workspace_id: string; day: string }>(SITES_TO_PICK_SQL, [now.toISOString()]);
  const out = { sites: sites.length, picks: 0, summaries: 0, held: 0, refused: 0, errors: [] as string[] };
  for (const { workspace_id: ws, day } of sites) {
    try {
      const t = await pickSite(db, ws, day, { narrate: await narrationFor(db, ws, allowList) });
      out.picks += t.picks;
      out.summaries += t.summaries;
      out.held += t.held;
      out.refused += t.refused;
      if (t.failed > 0) out.errors.push(`${ws}: ${t.failed} narration call(s) failed`);
    } catch (error) {
      out.errors.push(`${ws}: ${(error as Error).message}`);
    }
  }
  await recordJobRun(db, {
    job: JOB,
    outcome: out.errors.length > 0 ? 'failed' : 'ok',
    counts: { sites: out.sites, picks: out.picks, summaries: out.summaries, held: out.held, refused: out.refused },
    detail: out.errors.length > 0 ? out.errors.slice(0, 20).join('; ') : null,
    ranAt: opts.now ? opts.now.toISOString() : undefined,
  });
  return out;
}

async function main(): Promise<void> {
  const db = await openDriver();
  try {
    const out = await runReplayPicks(db);
    console.log(`${JOB}: ${out.picks} pick(s), ${out.summaries} narrated, ${out.held} held, across ${out.sites} site(s), each for its own yesterday`);
    for (const e of out.errors) console.error(`${JOB}: ${e}`);
    if (out.errors.length > 0) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

// THE MODULE IS THE JOB, EXCEPT UNDER THE TEST RUNNER (rank-cron.ts): vite-node
// puts no script path in process.argv, so an argv[1] check never runs the job
// (scripts/tests/cron-entry-points.test.ts).
if (!process.env.VITEST) {
  main().catch((error) => {
    console.error(`${JOB}: ${(error as Error).message}`);
    process.exit(1);
  });
}
