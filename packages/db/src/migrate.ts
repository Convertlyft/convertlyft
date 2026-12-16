import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PgDriver } from './driver';

/**
 * Versioned migration runner: applies the REAL files from
 * supabase/migrations in filename order, tracking applied versions in a
 * schema_migrations table (same concept as Supabase's own). Replaces the
 * old SQLite guarded-migration machinery entirely.
 */

export interface MigrationFile {
  version: string;
  sql: string;
}

/** The migration that turned on session-level UTM attribution (S1) — the
 *  epoch reported as `attribution_since`. Owned here so a squash/rename of
 *  migration files updates one constant, not a stringly query elsewhere. */
export const ATTRIBUTION_MIGRATION_VERSION = '0019_session_entry_utm';

export function loadMigrationFiles(dir: string): MigrationFile[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => ({
      version: f.replace(/\.sql$/, ''),
      // pglite has no pgcrypto extension; gen_random_uuid() is core PG13+,
      // so the extension line is inert everywhere and safe to strip.
      sql: readFileSync(resolve(dir, f), 'utf8').replace(/^create extension if not exists pgcrypto;\s*$/gim, ''),
    }));
}

/** Returns the versions applied during THIS call (already-applied skipped). */
export async function applyMigrations(
  db: PgDriver,
  files: MigrationFile[],
): Promise<string[]> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  const applied = new Set(
    (await db.query<{ version: string }>('SELECT version FROM schema_migrations')).map(
      (r) => r.version,
    ),
  );
  const done: string[] = [];
  for (const file of files) {
    if (applied.has(file.version)) continue;
    await db.exec(file.sql);
    await db.exec('INSERT INTO schema_migrations (version) VALUES ($1)', [file.version]);
    done.push(file.version);
  }
  return done;
}
