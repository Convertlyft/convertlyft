/**
 * CVL-388 QA-098: sessions.country for the visits stored before the writer set it (S6; every site from
 * [removed when published: a note that named a real site or a private business detail]
 * (~1.3 s of the list read). This copies, once, each such visit's first event country, the value that probe
 * returns (sessions-sql.mjs COUNTRY), so the read stops probing.
 *
 *   npx vite-node scripts/session-country-backfill.ts            dry run (default): counts, writes nothing
 *   npx vite-node scripts/session-country-backfill.ts --apply    writes, in batches
 *
 * [removed when published: a note that named a real site or a private business detail]
 * refuses outside the window or while another run holds its advisory lock, and stops at 04:00. Each batch is one statement keyed on (workspace_id,
 * session_id), with an indexed point lookup per visit (idx_ws_session), walking (workspace_id, session_id) in
 * byte order. A re-run is safe: only visits whose country is still null are touched, and a visit no event names
 * a country for stays null.
 * Not reversible by itself, and nothing needs reversing: the column only ever held null for these rows, and
 * the writer (sessions-issues.ts) already keeps the first country it sees.
 *
 * DATABASE_URL is required and unguessed (as form-kinds-backfill.ts).
 */
import { openDriver } from '../packages/db/src/driver';

const BATCH = 1_000;
const PAUSE_MS = 200;
const apply = process.argv.slice(2).includes('--apply');

/** The 02:00–04:00 UTC backfill window. */
export const inWindow = (d: Date) => d.getUTCHours() >= 2 && d.getUTCHours() < 4;

// The first event of the visit that names a country, as sessions-sql.mjs COUNTRY reads it.
export const FILL_SQL = `
with b as (select workspace_id, session_id from sessions
  where country is null and is_visit and (workspace_id, session_id collate "C") > ($1::uuid, $2::text collate "C")
  order by workspace_id, session_id collate "C" limit ${BATCH})
update sessions s set country = (select e.country from events_v2 e
    where e.workspace_id = s.workspace_id and e.session_id = s.session_id and e.country is not null
      and e.received_at >= s.started_at - interval '1 day' order by e.occurred_at, e.event_id limit 1)
  from b where s.workspace_id = b.workspace_id and s.session_id = b.session_id and s.country is null
  returning s.workspace_id::text ws, s.session_id, (s.country is not null) filled`;

// Run as a script, not under vitest (the test imports FILL_SQL and inWindow).
if (!process.env.VITEST) await main();

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('session-country-backfill: DATABASE_URL is required (service-role Postgres connection)');
    process.exit(1);
  }

  const driver = await openDriver();
  try {
    const [before] = await driver.query<{ n: number }>(`select count(*)::int n from sessions where country is null and is_visit`);
    if (!apply) {
      console.log(JSON.stringify({ dryRun: true, nullVisits: before!.n, batches: Math.ceil(before!.n / BATCH) }));
    } else {
      if (!inWindow(new Date())) throw new Error('session-country-backfill: --apply runs only 02:00–04:00 UTC');
      // One run at a time (the prod backfill rule's lock guard): a retry while one runs would walk the same rows.
      // Session-level, released when the driver closes.
      const [lock] = await driver.query<{ ok: boolean }>(`select pg_try_advisory_lock(hashtext('session-country-backfill')) ok`);
      if (!lock?.ok) throw new Error('session-country-backfill: another run holds the lock');
      let filled = 0;
      let stillNull = 0;
      // Keyset over (workspace_id, session_id): a visit no event names a country for stays null and is passed, not re-read.
      let cursor: [string, string] = ['00000000-0000-0000-0000-000000000000', ''];
      for (;;) {
        if (!inWindow(new Date())) { console.log(JSON.stringify({ stopping: '04:00 UTC', cursor })); break; }
        const rows = await driver.query<{ ws: string; session_id: string; filled: boolean }>(FILL_SQL, cursor);
        const n = rows.filter((r) => r.filled).length;
        filled += n;
        stillNull += rows.length - n;
        console.log(JSON.stringify({ batch: rows.length, filled: n }));
        if (!rows.length) break;
        const last = rows.reduce((m, r) => (r.ws > m.ws || (r.ws === m.ws && r.session_id > m.session_id) ? r : m));
        cursor = [last.ws, last.session_id];
        if (rows.length < BATCH) break;
        await new Promise((r) => setTimeout(r, PAUSE_MS));
      }
      const [after] = await driver.query<{ n: number }>(`select count(*)::int n from sessions where country is null and is_visit`);
      console.log(JSON.stringify({ before: before!.n, filled, stillNull, after: after!.n }));
    }
  } finally {
    await driver.close();
  }
}
