/**
 * L2 (SPEED-SCALE-BUILD) — THE THROWAWAY DATABASE the CI timing harness runs against.
 *
 * A real Postgres 17 (embedded-postgres, a devDependency: no root, no docker), on 127.0.0.1, in a temp
 * directory that is deleted when the stack stops. Every migration is applied with the runner the tests
 * use (packages/db/src/migrate.ts), so the schema is the one the code expects; the Supabase-only
 * extensions and roles the migrations guard for are simply absent. Nothing here can reach production:
 * `assertLocalOnly` refuses any database URL in the environment whose host is not loopback, before
 * anything starts (preflight.ts).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { applyMigrations, loadMigrationFiles } from '../../packages/db/src/migrate';
import { AUTH_SHIM_SQL, attachPoolErrorHandler, findMigrationsDir, type PgDriver } from '../../packages/db/src/driver';

const dbUrl = (port: number) => `postgresql://postgres:local-throwaway@127.0.0.1:${port}/postgres`;

/** A PgDriver over one pg.Pool, enough for the migration runner. */
export function poolDriver(pool: pg.Pool): PgDriver {
  return {
    query: async (sql: string, params?: unknown[]) => (await pool.query(sql, params as unknown[])).rows,
    exec: async (sql: string, params?: unknown[]) => { await pool.query(sql, params as unknown[]); },
    transaction: async (fn: (tx: PgDriver) => Promise<unknown>) => {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const tx: PgDriver = {
          query: async (s: string, p?: unknown[]) => (await client.query(s, p as unknown[])).rows,
          exec: async (s: string, p?: unknown[]) => { await client.query(s, p as unknown[]); },
        } as PgDriver;
        const out = await fn(tx);
        await client.query('commit');
        return out;
      } catch (error) {
        await client.query('rollback').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    close: async () => { await pool.end(); },
  } as unknown as PgDriver;
}

/**
 * CVL-868: a pool that lives in local-stack's own process while the stack serves (the SEO service's). At
 * teardown the throwaway Postgres stops with this pool's clients idle, and Postgres ends them (FATAL 57P01). With
 * no 'error' listener node threw that and the perf nightly exited 1 every night; the listener logs it instead.
 */
export function stackPool(url: string, max: number): pg.Pool {
  return attachPoolErrorHandler(new pg.Pool({ connectionString: url, max }));
}

/** Start Postgres in a temp dir and migrate it. `stop()` shuts it down and deletes the directory. */
export async function startLocalDb(port = 54329): Promise<{ url: string; stop: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), 'cvl-perf-pg-'));
  const server = new EmbeddedPostgres({ databaseDir: dir, port, user: 'postgres', password: 'local-throwaway', persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
  await server.initialise();
  await server.start();
  const pool = new pg.Pool({ connectionString: dbUrl(port), max: 2 });
  try {
    // Supabase's auth schema, as the in-memory database stubs it (driver.ts): the migrations reference it.
    await pool.query(AUTH_SHIM_SQL);
    const applied = await applyMigrations(poolDriver(pool), loadMigrationFiles(findMigrationsDir()));
    console.log(`local-db: Postgres 17 on 127.0.0.1:${port}, ${applied.length} migrations applied`);
  } finally {
    await pool.end();
  }
  return {
    url: dbUrl(port),
    stop: async () => {
      await server.stop().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
