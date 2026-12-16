/**
 * CVL-533 (0491): one run of a long job at a time, by a lease row instead of a session advisory lock (a session
 * lock sticks to a shared backend on the pooler, CVA-60). Every call is one statement, so it holds no transaction
 * and no session state.
 */
import type { PgDriver } from './driver';

/**
 * The lease tables, a fixed two, each with the name of its key column. A statement's table never comes from a
 * caller's text: a name that is not one of these is refused before anything is sent.
 *   job_leases (0491): one run of a long job (gsc-capture).
 *   wb_read_leases (0619, CVL-994 C7): one workbench read for a member on a site (the app's seat route).
 */
const TABLES = {
  job_leases: { key: 'job', stamp: ', claimed_at = now()' },
  wb_read_leases: { key: 'key', stamp: '' },
} as const;
export type LeaseTable = keyof typeof TABLES;
function leases(table: LeaseTable) {
  if (!Object.hasOwn(TABLES, table)) throw new Error('not a lease table');
  return { table, ...TABLES[table] };
}

/** Takes the lease for `ttlSeconds` when nobody holds it or the holder's has expired. True when `holder` has it. */
export async function claimLease(db: PgDriver, job: string, holder: string, ttlSeconds: number, table: LeaseTable = 'job_leases'): Promise<boolean> {
  const t = leases(table);
  const rows = await db.query<{ holder: string }>(
    `insert into ${t.table} (${t.key}, holder, expires_at) values ($1, $2, now() + make_interval(secs => $3::double precision))
     on conflict (${t.key}) do update set holder = excluded.holder, expires_at = excluded.expires_at${t.stamp}
       where ${t.table}.expires_at < now()
     returning holder`,
    [job, holder, ttlSeconds],
  );
  return rows[0]?.holder === holder;
}

/** Pushes the holder's lease out by `ttlSeconds`. False when it is no longer theirs (expired and taken over). */
export async function renewLease(db: PgDriver, job: string, holder: string, ttlSeconds: number, table: LeaseTable = 'job_leases'): Promise<boolean> {
  const t = leases(table);
  const rows = await db.query<{ job: string }>(
    `update ${t.table} set expires_at = now() + make_interval(secs => $3::double precision) where ${t.key} = $1 and holder = $2 returning ${t.key} as job`,
    [job, holder, ttlSeconds],
  );
  return rows.length > 0;
}

/** Gives the lease back; only the holder's own row goes. */
export async function releaseLease(db: PgDriver, job: string, holder: string, table: LeaseTable = 'job_leases'): Promise<void> {
  const t = leases(table);
  await db.query(`delete from ${t.table} where ${t.key} = $1 and holder = $2`, [job, holder]);
}
