/**
 * CVL-388 QA-098 (0397): sessions.had_exception for the visits stored before ingest set it (#1038). Recordings'
 * "had an error" facet reads the flag only after this has run and been read back; until then it reads the events.
 * A visit is marked when it has any non-internal `exception` event (handled or not), the facet's own rule
 * (sessions-sql.mjs fx_err), looked up per visit through idx_ws_session.
 *
 *   npx vite-node scripts/had-exception-backfill.ts            dry run (default): counts, writes nothing
 *   npx vite-node scripts/had-exception-backfill.ts --apply    writes, in batches
 *
 * [removed when published: a note that named a real site or a private business detail]
 * (advisory lock); it stops at 04:00. EVERY retained session (visit or not) is read (Pane 5, #1130 PRE-PASS 10-20: the first run's
 * 35-day scope left 35–61-day visits unlatched while the picker offers 60 days, so Page errors and the Errors room
 * disagreed). A visit whose events_v2 partition is gone has no events, stays unmarked, as the semi-join it replaces read it.
 * It only ever sets false → true, so a re-run
 * is safe and a visit the writer already marked is untouched.
 *
 * DATABASE_URL is required and unguessed (as form-kinds-backfill.ts).
 */
import { openDriver } from '../packages/db/src/driver';

const BATCH = 1_000;
const PAUSE_MS = 200;
const apply = process.argv.slice(2).includes('--apply');

/** The 02:00–04:00 UTC backfill window. */
export const inWindow = (d: Date) => d.getUTCHours() >= 2 && d.getUTCHours() < 4;

// Pane 5 (#1131 PRE-PASS): the reader's scope, every session Recordings lists (its WINDOW has no is_visit filter), so a
// non-visit session with an exception is marked as the semi-join counted it.
const SCOPE = `not had_exception`;

// One batch of visits in (workspace_id, session_id) byte order after the cursor; each is marked when one of its own
// events is a non-internal exception. RETURNING every visit read, so the cursor passes the unmarked ones.
export const MARK_SQL = `
with b as (select workspace_id, session_id, started_at from sessions
  where ${SCOPE} and (workspace_id, session_id collate "C") > ($1::uuid, $2::text collate "C")
  order by workspace_id, session_id collate "C" limit ${BATCH}),
m as (update sessions s set had_exception = true from b
  where s.workspace_id = b.workspace_id and s.session_id = b.session_id and not s.had_exception
    and exists (select 1 from events_v2 e where e.workspace_id = b.workspace_id and e.session_id = b.session_id
      and e.event_key = 'exception' and not e.is_internal and e.received_at >= b.started_at - interval '1 day')
  returning s.session_id)
select b.workspace_id::text ws, b.session_id, (b.session_id in (select session_id from m)) marked from b`;

// Run as a script, not under vitest (the test imports MARK_SQL and inWindow).
if (!process.env.VITEST) await main();

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('had-exception-backfill: DATABASE_URL is required (service-role Postgres connection)');
    process.exit(1);
  }

  const driver = await openDriver();
  try {
    const [before] = await driver.query<{ n: number }>(`select count(*)::int n from sessions where ${SCOPE}`);
    if (!apply) {
      console.log(JSON.stringify({ dryRun: true, unmarkedVisits: before!.n, batches: Math.ceil(before!.n / BATCH) }));
    } else {
      if (!inWindow(new Date())) throw new Error('had-exception-backfill: --apply runs only 02:00–04:00 UTC');
      // One run at a time; session-level, released when the driver closes.
      const [lock] = await driver.query<{ ok: boolean }>(`select pg_try_advisory_lock(hashtext('had-exception-backfill')) ok`);
      if (!lock?.ok) throw new Error('had-exception-backfill: another run holds the lock');
      let marked = 0;
      let read = 0;
      let cursor: [string, string] = ['00000000-0000-0000-0000-000000000000', ''];
      for (;;) {
        if (!inWindow(new Date())) { console.log(JSON.stringify({ stopping: '04:00 UTC', cursor })); break; }
        const rows = await driver.query<{ ws: string; session_id: string; marked: boolean }>(MARK_SQL, cursor);
        const n = rows.filter((r) => r.marked).length;
        marked += n;
        read += rows.length;
        console.log(JSON.stringify({ batch: rows.length, marked: n }));
        if (!rows.length) break;
        const last = rows.reduce((m, r) => (r.ws > m.ws || (r.ws === m.ws && r.session_id > m.session_id) ? r : m));
        cursor = [last.ws, last.session_id];
        if (rows.length < BATCH) break;
        await new Promise((r) => setTimeout(r, PAUSE_MS));
      }
      console.log(JSON.stringify({ read, marked }));
    }
  } finally {
    await driver.close();
  }
}
