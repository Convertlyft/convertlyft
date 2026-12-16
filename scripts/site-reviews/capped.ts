/**
 * CVL-519 — the review job's reads, each statement capped on the server. Railway jobs open their pool with no query
 * cap (driver.ts poolOptions), and Supavisor's transaction mode ignores a statement_timeout sent at connect, so the cap
 * is a SET LOCAL inside each statement's own transaction: it ends with that transaction and never touches the session
 * (a session SET through the pooler sticks to a shared backend: the CVA-60 ingest outage, 23 Oct). A read that needs
 * a tighter box sets its own SET LOCAL inside, which wins (composeKpi's 5 s revenue read).
 */
import type { PgDriver } from '../../packages/db/src/driver';

/** A statement the review waits for at most; past it the item, or the review, fails and says so. */
export const REVIEW_STATEMENT_MS = 60_000;

export function capped(driver: PgDriver, ms: number = REVIEW_STATEMENT_MS): PgDriver {
  const cap = `set local statement_timeout = ${Math.trunc(ms)}`;
  const boxed = <T>(fn: (tx: PgDriver) => Promise<T>) => driver.transaction(async (tx) => {
    await tx.exec(cap);
    return fn(tx);
  });
  return {
    query: <T>(sql: string, params?: unknown[]) => boxed((tx) => tx.query<T>(sql, params)),
    exec: (sql: string, params?: unknown[]) => boxed((tx) => tx.exec(sql, params)),
    transaction: boxed,
    close: () => driver.close(),
  };
}
