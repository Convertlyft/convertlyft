import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { pgSsl } from './supabase-tls';
import { captureSignalThrottled } from './server-errors';
import { refuseProdDbOutsideProduction } from './prod-db-guard';
import { timeAndWrite } from './pool-wait-flush.mjs';

/**
 * One Postgres dialect, two drivers:
 *   - pglite (embedded real Postgres, WASM) for tests (in-memory) and local
 *     dev (CONVERTLYFT_PG_DATA dir, default ./.pgdata)
 *   - pg (node-postgres) when DATABASE_URL points at the real Supabase
 * Everything above this interface is plain async Postgres SQL.
 */
export interface PgDriver {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
  /** One statement only, sent by the extended protocol, so the server refuses a string that holds two (CVL-583: the
   *  site review's read-only reads). A transaction's driver has it; one without it cannot carry those reads. */
  queryOne?<T>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Runs fn inside BEGIN/COMMIT on ONE connection (ROLLBACK on throw). */
  transaction<T>(fn: (tx: PgDriver) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  /** CVL-1070: the cap this driver's pool puts on one query, in milliseconds (pg's query_timeout: VERCEL_POOL on the
   *  platform). Null or absent: it has none. A read that sets a statement limit of its own keeps it at or under this. */
  readonly queryCapMs?: number | null;
}

// pglite has no Supabase auth schema — migration 0001 references
// auth.users(id) and auth.uid(). Real Supabase provides both natively.
// email/encrypted_password mirror the real auth.users columns the S1 account
// layer reads (owner seeding, local auth provider); the ALTERs upgrade
// pre-existing dev data dirs created before the columns existed.
export const AUTH_SHIM_SQL = `
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text, encrypted_password text);
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
-- email_confirmed_at exists natively on real Supabase. It matters here because
-- open signup (DESIGN.md 7.3) creates the account BEFORE the address is proved,
-- so "unverified" has to be a state the local provider can hold too.
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
-- Native on real Supabase too; the admin Users tab and people mirror read them (0257).
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS last_sign_in_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_app_meta_data jsonb;
-- Native on real Supabase: when GoTrue last sent a reset (or magic) link; reset/confirm reads it (CVL-704).
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS recovery_sent_at timestamptz;
-- Native on real Supabase: a signed-in browser session, refreshed while it is used (account-session.ts
-- reads it; CVL-388 S23's "away 14 days" reads when each person was last active).
CREATE TABLE IF NOT EXISTS auth.sessions (id uuid PRIMARY KEY, user_id uuid, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), refreshed_at timestamp);
-- Native on real Supabase: each sign-in method of a session and when it happened (the token's amr); reset/confirm
-- reads it (CVL-704).
CREATE TABLE IF NOT EXISTS auth.mfa_amr_claims (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), authentication_method text NOT NULL);
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
`;

class PgliteDriver implements PgDriver {
  constructor(private readonly db: PGlite) {}

  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.db.query(sql, params);
    return result.rows as T[];
  }

  /** pglite's query() is already the extended protocol. */
  queryOne<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.query<T>(sql, params);
  }

  async exec(sql: string, params: unknown[] = []): Promise<void> {
    if (params.length === 0) {
      await this.db.exec(sql); // multi-statement DDL path
    } else {
      await this.db.query(sql, params);
    }
  }

  transaction<T>(fn: (tx: PgDriver) => Promise<T>): Promise<T> {
    // Inside a transaction already: refuse, as the pool driver does in production (PgClientDriver), so a
    // nested call fails in tests too instead of passing here and breaking every real request (CVL-462 row 19).
    if (typeof this.db.transaction !== 'function') return Promise.reject(new Error('nested transactions are not supported'));
    return this.db.transaction(async (tx) => fn(new PgliteDriver(tx as unknown as PGlite)));
  }

  async close(): Promise<void> {
    await this.db.close();
  }
}

export class PgNodeDriver implements PgDriver {
  constructor(private readonly pool: pg.Pool) {}

  get queryCapMs(): number | null {
    const ms = Number(this.pool.options.query_timeout);
    return ms > 0 ? ms : null;
  }

  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.pool.query(sql, params);
    return result.rows as T[];
  }

  async exec(sql: string, params: unknown[] = []): Promise<void> {
    await this.pool.query(sql, params);
  }

  async transaction<T>(fn: (tx: PgDriver) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      // CVL-462 (b), CVA-60 (2026-10-23): READ WRITE, so a session default left on a pooled backend by someone else
      // (`SET default_transaction_read_only = on` on the transaction pooler) cannot refuse this transaction's writes.
      // A reader that wants READ ONLY still sets it inside (rollup-read.mjs).
      await client.query('BEGIN READ WRITE');
      const result = await fn(new PgClientDriver(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      // A failed transaction may leave the connection mid-transaction (a client-side
      // query_timeout does not end it): destroy it, never hand it back to the pool.
      // Incident 2026-10-16: a leftover READ ONLY transaction refused ingest INSERTs.
      broken = error as Error;
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

class PgClientDriver implements PgDriver {
  constructor(private readonly client: pg.PoolClient) {}

  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.client.query(sql, params);
    return result.rows as T[];
  }

  async queryOne<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    // node-postgres sends a query without values by the simple protocol, which runs every statement in the string.
    const result = await this.client.query({ text: sql, values: params, queryMode: 'extended' } as pg.QueryConfig);
    return result.rows as T[];
  }

  async exec(sql: string, params: unknown[] = []): Promise<void> {
    await this.client.query(sql, params);
  }

  transaction<T>(): Promise<T> {
    throw new Error('nested transactions are not supported');
  }

  async close(): Promise<void> {
    // Owned by the pool transaction wrapper.
  }
}

/** Locate supabase/migrations from repo root or apps/web cwd. */
export function findMigrationsDir(): string {
  const candidates = [
    resolve(process.cwd(), 'supabase/migrations'),
    resolve(process.cwd(), '../supabase/migrations'),
    resolve(process.cwd(), '../../supabase/migrations'),
  ];
  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  throw new Error(`supabase/migrations not found from ${process.cwd()}`);
}

/**
 * CVL-221. A pool with no `'error'` listener can take the process down.
 *
 * node-postgres emits `'error'` ON THE POOL when a backend error or a network
 * drop reaches an **idle** client — a connection sitting in the pool between
 * requests, owned by nobody, so there is no query promise to reject. `Pool` is
 * an EventEmitter, and an `'error'` event with no listener is the one event
 * Node turns into an uncaught exception. In a serverless request handler that
 * kills the process mid-flight: every in-flight request dies at once, the
 * platform returns a body-less 500, and nothing is logged — because the
 * process is gone before any `catch` in this repo can run.
 *
 * That is the shape CVL-221 measured (partial success, empty 500s, no log
 * line), and it is why the cause was invisible: `enforceQuota` and the audit
 * writer both already catch and log their own failures, so a throw INSIDE a
 * query was never a candidate.
 *
 * The handler only logs. Rethrowing, or exiting, would reintroduce the crash
 * this exists to stop; an idle client that died is not a failed query, and the
 * pool discards it and opens another by itself. `listener.ts` does the same
 * thing for its LISTEN `pg.Client`, which is why SSE drops have always logged
 * cleanly while this pool was silent.
 */
export function attachPoolErrorHandler(pool: pg.Pool): pg.Pool {
  pool.on('error', (error) => {
    console.error('[cvl-db] idle pool client failed — connection dropped, not a query:', error);
    // The spine, PR3: counted too — one capture per process per minute, a warning (the pool heals).
    captureSignalThrottled('db', 'db.pool.idle_client_error', {}, { warning: true });
  });
  return pool;
}

/**
 * CVL-949: a script's own cap on each statement. Supavisor's session mode drops a startup `options`, so each new
 * connection sends SET first: pg-pool emits 'connect' before it hands the client out, and a client runs its queries in
 * order, so the SET goes before the caller's first statement. A failed SET is an unhandled rejection, which stops the
 * process (fail closed). openDriver gives such a pool one connection, so no statement runs on a backend without it.
 */
export function capEachConnection(pool: pg.Pool, ms: number): pg.Pool {
  if (!Number.isInteger(ms) || ms <= 0) throw new Error(`a statement cap is a whole number of ms above 0, not ${ms}`);
  pool.on('connect', (client) => {
    void client.query(`SET statement_timeout = ${ms}`);
  });
  return pool;
}

/** pg's client-side cap on each lock query (BEGIN, the lock, the tick read, COMMIT); past it the job runs unlocked. */
export const LOCK_QUERY_TIMEOUT_MS = 5_000;

/**
 * The lock's own one-connection pool. Its own because pg-pool takes its 'error' listener OFF a client while
 * it is checked out, and the lock's client is checked out for the whole run: a connection that drops then
 * (a pooler restart) would emit 'error' with no listener and kill this process, and the job with it. So
 * every client gets a listener of its own. The drop releases the lock; the job runs on and is logged.
 */
export function lockPool(url: string, who = 'run-job'): pg.Pool {
  refuseProdDbOutsideProduction(url);
  const pool = attachPoolErrorHandler(new pg.Pool({
    connectionString: url, ssl: pgSsl(url), ...poolOptions(), max: 1, query_timeout: LOCK_QUERY_TIMEOUT_MS, keepAlive: true,
  }));
  pool.on('connect', (client) => {
    client.on('error', (error) => console.error(`${who}: the job lock's connection dropped (${error.message}); the lock is released`));
  });
  return pool;
}


/**
 * Open the runtime driver. DATABASE_URL -> production Postgres (migrations
 * are already applied there — never run from app boot). Otherwise pglite:
 * in-memory for tests, CONVERTLYFT_PG_DATA dir (default ./.pgdata) for dev,
 * with the auth shim and the real migration files applied in order.
 *
 * `beforeMigrations` (pglite only) runs between the shim and the migration
 * runner — the seam a test uses, on an in-memory database, to stand up what
 * production already had when the migrations ran there (a role, its default
 * privileges).
 */
/**
 * B2 (SPEED-SCALE-BUILD): the pool on Vercel, where this driver serves ingest and the archived API
 * routes. pg's default was max 10 with no timeouts: a saturated pool queued requests forever.
 *  - max 5, the plan's 3–5; A2 measures the pooler budget before it goes higher.
 *  - connectionTimeoutMillis 3000: no free client in 3 s fails fast (ingest answers 503 with CORS,
 *    isPoolBusy). fra1 sits next to the eu-central-1 pooler.
 *  - query_timeout 10000: a client-side cap, because Supavisor's transaction mode ignores
 *    statement_timeout sent at connect (measured 2026-10-12).
 *  - idleTimeoutMillis 5000: idle clients close rather than ride a suspended instance.
 * Railway crons and scripts keep the 10 s connect timeout and no query cap: their long reads are
 * the job, and they are not on a person's request.
 */
export const VERCEL_POOL = Object.freeze({ max: 5, connectionTimeoutMillis: 3_000, query_timeout: 10_000, idleTimeoutMillis: 5_000 });

/** The pool options for this process: VERCEL_POOL on Vercel, else the 10 s connect timeout only. */
export function poolOptions(env: Record<string, string | undefined> = process.env): pg.PoolConfig {
  return env.VERCEL ? { ...VERCEL_POOL } : { connectionTimeoutMillis: 10_000 };
}

/**
 * B2: whether an error is the pool giving up — no free client inside connectionTimeoutMillis, a
 * connect that timed out, or a query past query_timeout. A caller answers "busy" (503), never 500.
 */
export function isPoolBusy(error: unknown): boolean {
  const message = String((error as { message?: unknown } | null)?.message ?? '');
  return (
    message.includes('timeout exceeded when trying to connect') ||
    message.includes('Connection terminated due to connection timeout') ||
    message.includes('Query read timeout')
  );
}

/**
 * CVL-522: a tool door's answer to a read that ran out of time or found no free client: busy (503), never a 500,
 * with the seconds to wait. A read past the query cap or Postgres's statement timeout (57014) is the database being
 * slow now: a minute, as CVL-524's one-day refusal says. No free client, or a connect that timed out: 5 s. Null for
 * anything else: a real fault stays a 500.
 */
export function busyRetrySeconds(error: unknown): number | null {
  const message = String((error as { message?: unknown } | null)?.message ?? '');
  if ((error as { code?: unknown } | null)?.code === '57014' || /Query read timeout|statement timeout/.test(message)) return 60;
  return isPoolBusy(error) ? 5 : null;
}

const snapshotCache = new Map<string, Blob>();
function snapshotBlob(path: string): Blob {
  let blob = snapshotCache.get(path);
  if (!blob) snapshotCache.set(path, (blob = new Blob([readFileSync(path)])));
  return blob;
}

/**
 * The SQL a `beforeMigrations` callback runs, when all it does is `exec` (the roles a test stands up before the
 * migrations: SUPABASE, cvl_local_ro, pg_cron…). Null when it does anything else: that caller gets the full replay.
 * The hook runs here once against a recorder before any real run, so a hook with JS side effects (a counter, a
 * captured value) sees them twice; the SQL-only hooks this serves have none.
 */
async function execOnly(fn: (driver: PgDriver) => Promise<void>): Promise<string[] | null> {
  const sql: string[] = [];
  let other = false;
  const recorder = new Proxy({} as PgDriver, {
    get: (_t, prop) => (prop === 'exec' ? async (text: string) => void sql.push(text) : (other = true, () => { throw new Error('not exec'); })),
  });
  try {
    await fn(recorder);
  } catch {
    return null;
  }
  // A hook that runs nothing (`async () => {}`) is how a test asks for the full replay itself.
  return other || sql.length === 0 ? null : sql;
}

/**
 * CVL-388 (CI audit item 6): a test whose `beforeMigrations` only runs SQL replayed all ~310 migrations on every
 * open (39 files, ~10% of the suite's CPU). The database after that SQL and every migration is cached beside the
 * migrated snapshot, under the same key (migrations, driver, runner, pglite, day) plus a hash of the SQL. Built
 * once per key; the write is atomic, so concurrent workers that build it at once never read half a file.
 */
async function preMigratedSnapshot(base: string, sql: string[]): Promise<string> {
  const key = createHash('sha256').update(sql.join('\0')).digest('hex').slice(0, 16);
  const path = base.replace(/\.tar$/, `-pre-${key}.tar`);
  if (existsSync(path)) return path;
  const db = new PGlite();
  const driver = new PgliteDriver(db);
  await driver.exec(AUTH_SHIM_SQL);
  for (const text of sql) await driver.exec(text);
  const { applyMigrations, loadMigrationFiles } = await import('./migrate');
  await applyMigrations(driver, loadMigrationFiles(findMigrationsDir()));
  const dump = await db.dumpDataDir('none');
  await db.close();
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, Buffer.from(await dump.arrayBuffer()));
  renameSync(tmp, path);
  return path;
}

/** A fresh in-memory database with the shim and every migration applied, dumped as an
 *  uncompressed tar — what globalSetup writes for CVL_PGLITE_SNAPSHOT. */
export async function dumpMigratedSnapshot(migrationsDir = findMigrationsDir()): Promise<Blob> {
  const db = new PGlite();
  const driver = new PgliteDriver(db);
  await driver.exec(AUTH_SHIM_SQL);
  const { applyMigrations, loadMigrationFiles } = await import('./migrate');
  await applyMigrations(driver, loadMigrationFiles(migrationsDir));
  const dump = await db.dumpDataDir('none');
  await db.close();
  return dump;
}

/**
 * Whether this process runs somewhere real: Railway (either variable it injects), NODE_ENV=production,
 * or Vercel production. Previews and local dev are not.
 */
export function isDeployedEnv(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(
    env.RAILWAY_ENVIRONMENT || env.RAILWAY_SERVICE_NAME || env.NODE_ENV === 'production' || env.VERCEL_ENV === 'production',
  );
}

/** The host of a connection string, for a log line — never the user or password. */
function dbHost(url: string): string {
  try {
    return new URL(url).hostname || 'unknown';
  } catch {
    return 'unparseable URL';
  }
}

export async function openDriver(opts?: {
  memory?: boolean;
  beforeMigrations?: (driver: PgDriver) => Promise<void>;
  /** A database other than DATABASE_URL (lifecycle-email's eraser: CVL_ERASER_DATABASE_URL). */
  url?: string;
  /** CVL-949: one connection, capped per statement at this many ms (capEachConnection). Postgres only. */
  statementTimeoutMs?: number;
}): Promise<PgDriver> {
  const databaseUrl = (opts?.url ?? process.env.DATABASE_URL)?.trim();
  // 2026-10-13: usage-counters lost DATABASE_URL on Railway, fell through to an EMPTY pglite, "ran"
  // against nothing and wrote its job_runs marker there — prod saw silence for 36 h. Deployed, a
  // missing URL is a failed run, never a quiet local database. `memory: true` (tests) and
  // CVL_ALLOW_LOCAL_DB=1 are the explicit opt-ins.
  if (!databaseUrl && !opts?.memory && isDeployedEnv() && process.env.CVL_ALLOW_LOCAL_DB !== '1') {
    throw new Error('DATABASE_URL missing in a deployed environment; refusing to fall back to a local database');
  }
  if (databaseUrl && !opts?.memory) {
    // 2026-10-16: a preview/development deployment never opens the production project (prod-db-guard.ts).
    refuseProdDbOutsideProduction(databaseUrl);
    console.info(`[cvl-db] database: postgres (host ${dbHost(databaseUrl)})`);
    // Pool sizing is deliberately untouched: CVL-221 says not to widen the
    // pool before the cause is known, and this changes no ceiling.
    // `ssl`: this URL carries no sslmode, so without it pg spoke PLAINTEXT to
    // the pooler (supabase-tls.ts). `connectionTimeoutMillis`: the default 0
    // waited forever under saturation; 10 s is ~3x the slowest connect+query
    // measured from outside the EU (3.2 s, n=15, 2026-10-12).
    const cap = opts?.statementTimeoutMs;
    const pool = attachPoolErrorHandler(
      new pg.Pool({ connectionString: databaseUrl, ssl: pgSsl(databaseUrl), ...poolOptions(), ...(cap === undefined ? {} : { max: 1 }) }),
    );
    // CVL-968 (a): a request's wait for a connection, on Vercel only (a Railway job's pool is not a request's).
    if (process.env.VERCEL && cap === undefined) timeAndWrite(pool, 'driver');
    return new PgNodeDriver(cap === undefined ? pool : capEachConnection(pool, cap));
  }
  // Test speed (cleanup plan 0.2): vitest's globalSetup migrates ONE database and points
  // CVL_PGLITE_SNAPSHOT at its dump, keyed on a hash of the migrations. An in-memory open
  // restores that dump instead of replaying ~230 migrations. Never set outside the test
  // runner. A `beforeMigrations` that only runs SQL restores its own cached snapshot (preMigratedSnapshot); any other
  // callback still gets the full replay it needs.
  const snapshot = opts?.memory ? process.env.CVL_PGLITE_SNAPSHOT : undefined;
  if (snapshot && !opts?.beforeMigrations) return new PgliteDriver(new PGlite({ loadDataDir: snapshotBlob(snapshot) }));
  const pre = snapshot && opts?.beforeMigrations ? await execOnly(opts.beforeMigrations) : null;
  if (snapshot && pre) return new PgliteDriver(new PGlite({ loadDataDir: snapshotBlob(await preMigratedSnapshot(snapshot, pre)) }));
  const dataDir = opts?.memory ? undefined : (process.env.CONVERTLYFT_PG_DATA ?? './.pgdata');
  if (dataDir) console.info(`[cvl-db] database: pglite (local, ${dataDir})`);
  const driver = new PgliteDriver(dataDir ? new PGlite(dataDir) : new PGlite());
  await driver.exec(AUTH_SHIM_SQL);
  await opts?.beforeMigrations?.(driver);
  const { applyMigrations, loadMigrationFiles } = await import('./migrate');
  await applyMigrations(driver, loadMigrationFiles(findMigrationsDir()));
  return driver;
}
