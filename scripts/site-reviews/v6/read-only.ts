/**
 * CVL-583 v6 — the review's reads can never write. Every statement runs in its own transaction that is READ ONLY on the
 * server (Postgres refuses a write whatever the code thinks) and capped like capped.ts. Above that, a write statement
 * never reaches the server at all:
 *  - a known piece of housekeeping a read tool does on the side (a usage counter, a receipt, a connection's health and
 *    meter, a brief's "opened", a crawl job's refreshed status) is skipped and logged: it never changes the answer;
 *  - any other write throws, so a tool that would change the site's data fails its read instead, in the open;
 *  - so does anything that is not a read (Orch review #1802 r3: an allow-list, not a list of what is refused): a
 *    statement must start with select, with, values, table or show (read past its leading comments as Postgres reads
 *    them: block comments nest), or be `set local` of a named limit or `set transaction read only | isolation level …`.
 *    That shuts out a session SET, RESET, DISCARD, PREPARE/EXECUTE, LISTEN/NOTIFY, COMMIT/ROLLBACK (which would end
 *    READ ONLY), DECLARE … WITH HOLD, EXPLAIN (EXPLAIN ANALYZE of CREATE TABLE AS commits a table, r4) and the rest;
 *  - and so does a statement that names, anywhere in it, a function that sets something for the session, takes a
 *    lock past the statement, or runs SQL from a string (set_config, advisory locks, query_to_xml, ts_stat, dblink…),
 *    or READ WRITE;
 *  - and every statement goes to the server by the extended protocol (queryOne), so a string that holds two is
 *    refused by the server itself (r4: node-postgres sends a query without values by the simple protocol, which runs
 *    them all; reading SQL as Postgres does to find a second statement was a lexer chase).
 * The job's own writes (claiming, finishing a review) go through its own driver, never this one.
 */
import type { PgDriver } from '../../../packages/db/src/driver';
import { REVIEW_STATEMENT_MS } from '../capped';

export class ReadOnlyRefused extends Error {
  constructor(readonly statement: string) { super(`a review read tried to write: ${statement.replace(/\s+/g, ' ').slice(0, 120)}`); }
}

/** The tables read tools write to on the side, never the answer they give. */
// connection_usage meters a connection's retrievals (connections.ts recordConnectionUsage): the review's own reads are
// not the owner's use, so they are not metered (cvl_seo_sitemaps, 30 Oct).
export const HOUSEKEEPING = new Set(['api_tool_usage', 'api_receipts', 'connections', 'connection_usage', 'seo_briefs', 'crawl_jobs']);

const WRITE_START = /^(?:insert|update|delete|merge|create|alter|drop|truncate|grant|revoke|copy|lock|vacuum|refresh|comment|reindex|cluster|call|do)\b/i;
const strip = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n\r]*/g, ' ').trim();

/** Whether a statement writes: a write keyword first, a write inside a WITH, or a row lock. */
export function writes(sql: string): boolean {
  const s = strip(sql);
  if (WRITE_START.test(lead(sql))) return true;
  if (/^with\b/i.test(s) && /\b(?:insert\s+into|update\s+[\w."]+\s+set|delete\s+from)\b/i.test(s)) return true;
  return /\bfor\s+(?:update|no\s+key\s+update|share)\b/i.test(s);
}

/** The table a write names first (`insert into x`, `update x`, `delete from x`), unquoted and without its schema. */
export function writtenTable(sql: string): string | null {
  const m = strip(sql).match(/\b(?:insert\s+into|update|delete\s+from)\s+((?:"?[\w]+"?\.)?"?[\w]+"?)/i);
  return m ? m[1]!.replace(/"/g, '').split('.').pop()!.toLowerCase() : null;
}

/** The only settings a read may make, by name, ended with its transaction: the limits the read tools set
 *  (statement_timeout, work_mem: errors-snapshot.mjs, rollup-read.mjs) and the transaction's own read only. */
const SETTING = /^(?:set\s+local\s+(?:statement_timeout|lock_timeout|idle_in_transaction_session_timeout|work_mem)\b|set\s+transaction\s+(?:read\s+only|isolation\s+level)\b)/i;
/** The first words a read starts with. */
const READS = new Set(['select', 'with', 'values', 'table', 'show']);
/** Named anywhere in a statement, in a string too: a setting or a lock that outlives it, SQL run from a string, a
 *  reach into another session (ending or cancelling it, a notice to its LISTEN), the session's random seed, a quoted
 *  name spelt by escapes (U&"…"), or a transaction that may write. None is on a read tool's path. */
const ANYWHERE = /\b(?:set_config|setseed|pg_(?:try_)?advisory_\w*|pg_terminate_backend|pg_cancel_backend|pg_notify|query_to_xml\w*|cursor_to_xml\w*|ts_stat|ts_rewrite|dblink\w*|crosstab\w*)\b|U&"|\bread\s+write\b/i;
/** The statement from its first word on, past leading space, brackets and comments as Postgres reads them (a `--`
 *  comment ends at \n or \r; block comments nest). */
function lead(sql: string): string {
  let i = 0;
  for (;;) {
    while (i < sql.length && /[\s(]/.test(sql[i]!)) i += 1;
    if (sql.startsWith('--', i)) { while (i < sql.length && sql[i] !== '\n' && sql[i] !== '\r') i += 1; continue; }
    if (!sql.startsWith('/*', i)) return sql.slice(i);
    for (let depth = 0; i < sql.length;) {
      if (sql.startsWith('/*', i)) { depth += 1; i += 2; } else if (sql.startsWith('*/', i)) { depth -= 1; i += 2; if (!depth) break; } else i += 1;
    }
  }
}

export interface ReadOnlyLog { skipped: Array<{ table: string; statement: string }>; refused: string[] }

export function readOnlyReads(driver: PgDriver, ms: number = REVIEW_STATEMENT_MS): { driver: PgDriver; log: ReadOnlyLog } {
  const log: ReadOnlyLog = { skipped: [], refused: [] };
  const check = (sql: string): 'skip' | 'run' => {
    const s = strip(sql); const head = lead(sql);
    const first = (head.match(/^[a-z]+/i)?.[0] ?? '').toLowerCase();
    // Not a read and not a write a read tool does on the side (below): refused, whatever it is.
    if (ANYWHERE.test(sql) || (!SETTING.test(head) && !READS.has(first) && !writes(sql))) { log.refused.push(s.slice(0, 160)); throw new ReadOnlyRefused(sql); }
    if (SETTING.test(head)) return 'run';
    if (!writes(sql)) return 'run';
    const table = writtenTable(sql);
    if (table && HOUSEKEEPING.has(table)) { log.skipped.push({ table, statement: strip(sql).slice(0, 120) }); return 'skip'; }
    log.refused.push(strip(sql).slice(0, 160));
    throw new ReadOnlyRefused(sql);
  };
  type One = <T>(sql: string, params?: unknown[]) => Promise<T[]>;
  const guard = (one: One): PgDriver => ({
    query: async <T>(sql: string, params?: unknown[]) => (check(sql) === 'run' ? one<T>(sql, params) : ([] as T[])),
    exec: async (sql: string, params?: unknown[]) => { if (check(sql) === 'run') await one(sql, params); },
    transaction: <T>(fn: (inner: PgDriver) => Promise<T>) => fn(guard(one)),
    close: async () => {},
  });
  const boxed = <T>(fn: (tx: PgDriver) => Promise<T>) => driver.transaction(async (tx) => {
    // Every statement, these two included, one a call by the extended protocol: the server refuses a string of two.
    if (!tx.queryOne) throw new Error('the review\'s reads need a driver that sends one statement at a time (queryOne)');
    const one: One = (sql, params) => tx.queryOne!(sql, params);
    await one('set transaction read only');
    await one(`set local statement_timeout = ${Math.trunc(ms)}`);
    return fn(guard(one));
  });
  return {
    driver: {
      query: <T>(sql: string, params?: unknown[]) => boxed((tx) => tx.query<T>(sql, params)),
      exec: (sql: string, params?: unknown[]) => boxed((tx) => tx.exec(sql, params)),
      transaction: boxed,
      close: () => driver.close(),
    },
    log,
  };
}
