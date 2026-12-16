/**
 * CVL-388 QA-122 (0407): session_paths and sessions.had_pageview for the visits stored before ingest wrote them.
 * Recordings' "visited a page" filter reads them only after this has run and been read back; until then it reads the
 * page views. A visit gets one row per distinct non-empty path of its non-internal page views (the rows ingest writes,
 * events-store.ts insertEventV2), and had_pageview when one of them has a "/". Page views are looked up per visit
 * through idx_ws_session.
 *
 *   npx vite-node scripts/session-paths-backfill.ts            dry run (default): counts, writes nothing
 *   npx vite-node scripts/session-paths-backfill.ts --apply    writes, in batches
 *
 * [removed when published: a note that named a real site or a private business detail]
 * transaction-level advisory lock, so two runs never write a batch at once (inserts are idempotent, so interleaved runs
 * are safe); no session-level lock, which would stick to a pooled backend. It stops at 04:00 and prints its cursor.
 * Every retained visit is read (the #1131 lesson: a scope
 * shorter than the reader's longest window leaves visits out). Inserts skip existing rows and the flag only goes
 * false → true, so a re-run is safe and what ingest already wrote is untouched. `--from <ws> <session>` resumes.
 *
 * DATABASE_URL is required and unguessed (as had-exception-backfill.ts).
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';

const BATCH = 1_000;
const PAUSE_MS = 200;
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const from = args.indexOf('--from');

/** The 02:00–04:00 UTC backfill window. */
export const inWindow = (d: Date) => d.getUTCHours() >= 2 && d.getUTCHours() < 4;

// One batch of visits in (workspace_id, session_id) byte order after the cursor. RETURNING every visit read, so the
// cursor passes visits with no page view. The flag reads the rows this statement inserts (p) and the ones already there.
export const FILL_SQL = `
with b as (select workspace_id, session_id, started_at from sessions
  where (workspace_id, session_id collate "C") > ($1::uuid, $2::text collate "C")
  order by workspace_id, session_id collate "C" limit ${BATCH}),
p as (insert into session_paths (workspace_id, session_id, path)
  select distinct e.workspace_id, e.session_id, e.path from b join events_v2 e
    on e.workspace_id = b.workspace_id and e.session_id = b.session_id
  where e.event_key = 'pageview' and not e.is_internal and e.path <> '' and e.received_at >= b.started_at - interval '1 day'
  on conflict do nothing
  returning workspace_id, session_id, path),
m as (update sessions s set had_pageview = true from b
  where s.workspace_id = b.workspace_id and s.session_id = b.session_id and not s.had_pageview
    and (exists (select 1 from p where p.workspace_id = b.workspace_id and p.session_id = b.session_id and strpos(p.path, '/') > 0)
      or exists (select 1 from session_paths sp where sp.workspace_id = b.workspace_id and sp.session_id = b.session_id
        and strpos(sp.path, '/') > 0))
  returning s.session_id)
select b.workspace_id::text ws, b.session_id,
  (select count(*) from p where p.workspace_id = b.workspace_id and p.session_id = b.session_id)::int paths,
  (b.session_id in (select session_id from m)) marked
from b`;

type Row = { ws: string; session_id: string; paths: number; marked: boolean };

/**
 * One batch in one transaction under a transaction-level lock, released at commit (CVL-485: a session-level lock through
 * Supavisor 6543 can stick to a shared backend, the CVA-60 trap). 'busy' when another run holds it.
 */
export async function fillBatch(driver: PgDriver, cursor: string[]): Promise<Row[] | 'busy'> {
  return driver.transaction(async (tx) => {
    const [lock] = await tx.query<{ ok: boolean }>(`select pg_try_advisory_xact_lock(hashtext('session-paths-backfill')) ok`);
    if (!lock?.ok) return 'busy';
    return tx.query<Row>(FILL_SQL, cursor);
  });
}

// Run as a script, not under vitest (the test imports FILL_SQL, fillBatch and inWindow).
if (!process.env.VITEST) await main();

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('session-paths-backfill: DATABASE_URL is required (service-role Postgres connection)');
    process.exit(1);
  }

  const driver = await openDriver();
  try {
    const [before] = await driver.query<{ n: number }>('select count(*)::int n from sessions');
    if (!apply) {
      console.log(JSON.stringify({ dryRun: true, visits: before!.n, batches: Math.ceil(before!.n / BATCH) }));
    } else {
      if (!inWindow(new Date())) throw new Error('session-paths-backfill: --apply runs only 02:00–04:00 UTC');
      let paths = 0;
      let marked = 0;
      let read = 0;
      let cursor: [string, string] = from >= 0 ? [args[from + 1]!, args[from + 2]!] : ['00000000-0000-0000-0000-000000000000', ''];
      for (;;) {
        if (!inWindow(new Date())) { console.log(JSON.stringify({ stopping: '04:00 UTC', cursor })); break; }
        const rows = await fillBatch(driver, cursor);
        if (rows === 'busy') throw new Error('session-paths-backfill: another run holds the lock');
        const p = rows.reduce((n, r) => n + r.paths, 0);
        const m = rows.filter((r) => r.marked).length;
        paths += p;
        marked += m;
        read += rows.length;
        console.log(JSON.stringify({ batch: rows.length, paths: p, marked: m }));
        if (!rows.length) break;
        const last = rows.reduce((x, r) => (r.ws > x.ws || (r.ws === x.ws && r.session_id > x.session_id) ? r : x));
        cursor = [last.ws, last.session_id];
        if (rows.length < BATCH) break;
        await new Promise((r) => setTimeout(r, PAUSE_MS));
      }
      console.log(JSON.stringify({ read, paths, marked, cursor }));
    }
  } finally {
    await driver.close();
  }
}
