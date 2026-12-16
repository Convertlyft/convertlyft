/**
 * CVL-444 S51 (migration 0453): the Convertlyft runtime flags, read at request time.
 *
 * Every Convertlyft behaviour change ships default OFF behind a flag named here at its call site
 * (`seo_*`, `page_types_*`, ...). Its row in `public.runtime_flags` turns it on or off with one SQL
 * update or one admin flip (POST /api/admin/flags), no deploy. Each door (Vercel handlers, the live
 * API door in .archive/web, connect-server, the Railway jobs) reads through `isFlagOn`, which loads
 * every row at most once per FLAG_CACHE_MS per process, so a flip shows everywhere within that window.
 *
 * FAIL SAFE. A missing row, a name nobody wrote, a non-boolean value or a failed or hung read gives
 * the caller's coded default, which is `false` (OFF) unless the caller says otherwise. A flag never
 * turns ON because the database could not be read.
 *
 * A LEAF WITH NO IMPORTS: the staging bundle (scripts/build-staging.mjs dbModules) and every
 * workspace can import it without dragging in a driver.
 */

/** How long one load of the flag rows is trusted. The story allows up to 60 s. */
export const FLAG_CACHE_MS = 30_000;
/** A read slower than this is treated as failed (the request carries on with coded defaults) and is
 *  cancelled on the server too (`set local statement_timeout`), so a hung read never keeps a connection. */
export const FLAG_READ_TIMEOUT_MS = 2_000;
/** The names the table accepts (0453's check constraint says the same). */
export const FLAG_NAME = /^[a-z][a-z0-9_]{1,62}$/;
export const RUNTIME_FLAGS_SQL = 'select name, enabled from public.runtime_flags';

type FlagRow = { name: string; enabled: unknown };
/** Runs the flag read; rows array (PgDriver) or { rows } (pg). `signal` aborts when the read times out. */
export type FlagQuery = (
  sql: string,
  opts?: { timeoutMs: number; signal: AbortSignal },
) => Promise<FlagRow[] | { rows: FlagRow[] }>;

export interface FlagReaderOptions {
  ttlMs?: number;
  timeoutMs?: number;
  now?: () => number;
  onError?: (error: unknown) => void;
}

export interface FlagReader {
  /** The flag's state now, or `fallback` (default OFF) when its row is absent or unreadable. */
  isOn(name: string, fallback?: boolean): Promise<boolean>;
}

const logError = (error: unknown) =>
  console.error('[cvl-flags] flag rows unreadable; every flag reads its coded default:', (error as Error)?.message ?? error);

export function createFlagReader(query: FlagQuery, opts: FlagReaderOptions = {}): FlagReader {
  const ttl = opts.ttlMs ?? FLAG_CACHE_MS;
  const timeout = opts.timeoutMs ?? FLAG_READ_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  const onError = opts.onError ?? logError;
  let cached: { at: number; flags: Map<string, boolean> } | null = null;
  let loading: Promise<Map<string, boolean>> | null = null;

  async function load(): Promise<Map<string, boolean>> {
    const flags = new Map<string, boolean>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    try {
      const out = await Promise.race([
        query(RUNTIME_FLAGS_SQL, { timeoutMs: timeout, signal: abort.signal }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            abort.abort();
            reject(new Error(`flag read over ${timeout} ms`));
          }, timeout);
        }),
      ]);
      for (const r of Array.isArray(out) ? out : out.rows) {
        if (typeof r.enabled === 'boolean') flags.set(r.name, r.enabled);
      }
    } catch (error) {
      onError(error); // the failure is cached for the window too: an outage is not a query per request
    } finally {
      clearTimeout(timer);
    }
    cached = { at: now(), flags };
    return flags;
  }

  return {
    async isOn(name, fallback = false) {
      let flags = cached && now() - cached.at < ttl ? cached.flags : null;
      if (!flags) {
        loading ??= load().finally(() => { loading = null; });
        flags = await loading;
      }
      return flags.get(name) ?? fallback;
    },
  };
}

type QueryResult = Promise<FlagRow[] | { rows: FlagRow[] }>;
type PoolClientLike = { query: (sql: string) => Promise<unknown>; release: (err?: unknown) => void };
/** A door's long-lived handle: a PgDriver (`transaction`), a pg Pool (`connect`), or anything with `query`. */
export type FlagDb = {
  query: (sql: string) => Promise<unknown>;
  connect?: () => Promise<PoolClientLike>;
  transaction?: <T>(fn: (tx: { query: (sql: string) => Promise<unknown>; exec: (sql: string) => Promise<void> }) => Promise<T>) => Promise<T>;
};

/**
 * The flag read for `db`, bounded on the server: one transaction under `set local statement_timeout`
 * (Supavisor's transaction mode ignores a connect-time statement_timeout, not a `set local`), so a read
 * the reader gave up on is cancelled by Postgres instead of holding its connection. A pg client that
 * failed is destroyed (release(err)), never handed back mid-transaction; one that arrives after the
 * reader gave up goes straight back unused. A handle with neither shape gets a plain query.
 */
export function flagQueryFor(db: FlagDb): FlagQuery {
  return async (sql, opts) => {
    const ms = Math.max(1, Math.floor(opts?.timeoutMs ?? FLAG_READ_TIMEOUT_MS));
    const cap = `set local statement_timeout = ${ms}`;
    if (typeof db.connect === 'function') {
      const client = await db.connect();
      if (opts?.signal.aborted) {
        client.release();
        throw new Error('flag read abandoned before it ran');
      }
      let broken: unknown;
      try {
        await client.query('begin');
        await client.query(cap);
        const out = await client.query(sql);
        await client.query('commit');
        return out as Awaited<QueryResult>;
      } catch (error) {
        broken = error;
        await Promise.resolve(client.query('rollback')).catch(() => {});
        throw error;
      } finally {
        client.release(broken);
      }
    }
    if (typeof db.transaction === 'function') {
      return db.transaction(async (tx) => {
        await tx.exec(cap);
        return tx.query(sql) as QueryResult;
      });
    }
    return db.query(sql) as QueryResult;
  };
}

// One reader per database handle, process-wide: pass the door's long-lived handle (getDb().rawDriver(),
// its module pool), never one made per request, or every request reads the rows again.
let readers = new WeakMap<object, FlagReader>();

/** Is flag `name` on? Reads through `db`'s per-process reader; `fallback` is the coded default (OFF). */
export function isFlagOn(db: FlagDb, name: string, fallback = false): Promise<boolean> {
  let r = readers.get(db);
  if (!r) {
    r = createFlagReader(flagQueryFor(db));
    readers.set(db, r);
  }
  return r.isOn(name, fallback);
}

export function resetFlagReadersForTesting(): void {
  readers = new WeakMap();
}
