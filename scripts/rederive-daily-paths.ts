/**
 * CVL-484: after the off-peak flip of CVL_CHANNEL_THIS_VISIT, re-derive rollup_daily_paths (the SEO room's per-page
 * channel rows) so the days before the flip count by the new channel rule too. Only that table: the other daily tables
 * (rollup_daily_events, rollup_daily_stage_visitors) are untouched. One site-day per transaction
 * (apps/web/rollup-mv-sql.mjs rederivePathsDays, under the daily refresh's own lock; a busy day is retried once later).
 *
 *   CVL_CHANNEL_THIS_VISIT=1 npx vite-node scripts/rederive-daily-paths.ts             dry run: sites and days, writes nothing
 *   CVL_CHANNEL_THIS_VISIT=1 npx vite-node scripts/rederive-daily-paths.ts --apply     writes
 *   ... --apply --from <ws> <YYYY-MM-DD>                                                resumes at that site and day
 *   npx vite-node scripts/rederive-daily-paths.ts --rollback --apply                   ROLLBACK, flag unset: the old rule
 *
 * [removed when published: a note that named a real site or a private business detail]
 * stops at 04:00 and prints its cursor. Each site-day takes the daily refresh's own transaction lock (MV_LOCK), so two
 * runs, or a run and the refresh, never write the same day at once; no session-level lock (it would stick to a pooled
 * backend, CVA-60). The rule written is the environment's: --apply refuses without CVL_CHANNEL_THIS_VISIT=1, and
 * --rollback refuses WITH it (the flag unset is the old rule). DATABASE_URL is required and unguessed.
 */
import { openDriver } from '../packages/db/src/driver';
import { rederivePathsDays } from '../apps/web/rollup-mv-sql.mjs';

const PAUSE_MS = 200;
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const rollback = args.includes('--rollback');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** `--from <ws> <YYYY-MM-DD>`: null when absent; throws on a malformed or impossible value. */
export function parseFrom(argv: string[]): { ws: string; day: string } | null {
  const i = argv.indexOf('--from');
  if (i < 0) return null;
  const [ws, day] = [argv[i + 1] ?? '', argv[i + 2] ?? ''];
  const at = Date.parse(`${day}T00:00:00Z`);
  const ok = UUID.test(ws) && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === day;
  if (!ok) throw new Error(`rederive-daily-paths: --from needs <workspace uuid> <YYYY-MM-DD>, got ${JSON.stringify([ws, day])}`);
  return { ws, day };
}
/** Whether the environment holds the rule this run writes: the new one for a re-derive, the old one for --rollback. */
export const ruleMatches = (isRollback: boolean, flag: string | undefined) => (isRollback ? flag !== '1' : flag === '1');

/** The 02:00–04:00 UTC backfill window. */
export const inWindow = (d: Date) => d.getUTCHours() >= 2 && d.getUTCHours() < 4;
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Each site with path rows, and its first and last day: the days the table holds. */
export const SITES_SQL = `select workspace_id::text ws, to_char(min(day), 'YYYY-MM-DD') lo, to_char(max(day), 'YYYY-MM-DD') hi
  from rollup_daily_paths group by 1 order by 1`;

if (!process.env.VITEST) await main();

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('rederive-daily-paths: DATABASE_URL is required (service-role Postgres connection)');
    process.exit(1);
  }
  if (!ruleMatches(rollback, process.env.CVL_CHANNEL_THIS_VISIT)) {
    console.error(rollback
      ? 'rederive-daily-paths: --rollback writes the old rule, so CVL_CHANNEL_THIS_VISIT must be unset'
      : 'rederive-daily-paths: run with CVL_CHANNEL_THIS_VISIT=1 (the rule the rows are re-derived to), or --rollback without it');
    process.exit(1);
  }
  const start = parseFrom(args);
  const driver = await openDriver();
  try {
    const sites = await driver.query<{ ws: string; lo: string; hi: string }>(SITES_SQL);
    const days = sites.reduce((n, s) => n + Math.round((Date.parse(s.hi) - Date.parse(s.lo)) / 86_400_000) + 1, 0);
    if (!apply) { console.log(JSON.stringify({ dryRun: true, rollback, sites: sites.length, days })); return; }
    if (!inWindow(new Date())) throw new Error('rederive-daily-paths: --apply runs only 02:00–04:00 UTC');
    let done = 0;
    for (const s of sites) {
      if (start && s.ws < start.ws) continue;
      for (let d = start && s.ws === start.ws ? start.day : s.lo; d <= s.hi; d = nextDay(d)) {
        if (!inWindow(new Date())) { console.log(JSON.stringify({ stopping: '04:00 UTC', cursor: [s.ws, d], done })); return; }
        let r = await rederivePathsDays(driver, s.ws, d, nextDay(d));
        if (r === 'busy') { await new Promise((x) => setTimeout(x, 5_000)); r = await rederivePathsDays(driver, s.ws, d, nextDay(d)); }
        if (r === 'busy') { console.log(JSON.stringify({ busy: [s.ws, d], cursor: [s.ws, d], done })); return; }
        done++;
        await new Promise((x) => setTimeout(x, PAUSE_MS));
      }
      console.log(JSON.stringify({ site: s.ws, through: s.hi }));
    }
    console.log(JSON.stringify({ done }));
  } finally {
    await driver.close();
  }
}
