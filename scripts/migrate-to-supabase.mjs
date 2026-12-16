/**
 * One-off data migration: local SQLite (apps/web/convertlyft.db) + local
 * pglite (apps/web/.pgdata) -> Supabase Postgres (DATABASE_URL from env).
 * Idempotent: every insert uses ON CONFLICT DO NOTHING.
 * Usage: DATABASE_URL=... node scripts/migrate-to-supabase.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { SUPABASE_SSL } from '../apps/web/supabase-ca.mjs'; // pinned Supabase CA (CVL-SEC-01)

const WEB = path.resolve(process.cwd(), 'apps/web');
const SQLITE_PATH = path.join(WEB, 'convertlyft.db');
const PGDATA_PATH = path.join(WEB, '.pgdata');
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

// ---- table copy order (parents before children) ----
const TABLES = [
  'workspaces',
  'funnels',
  'stages',
  'event_mappings',
  'visitors',
  'events',
  'invites',
  'workspace_members',
  'funnel_public_tokens',
];

async function readSqlite() {
  if (!existsSync(SQLITE_PATH)) return null;
  const db = new DatabaseSync(SQLITE_PATH, { readOnly: true });
  const out = {};
  for (const t of TABLES) {
    try {
      out[t] = db.prepare(`SELECT * FROM ${t}`).all();
    } catch {
      out[t] = [];
    }
  }
  db.close();
  return out;
}

async function readPglite() {
  if (!existsSync(PGDATA_PATH)) return null;
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(PGDATA_PATH);
  const out = {};
  for (const t of TABLES) {
    try {
      const r = await db.query(`SELECT * FROM ${t}`);
      out[t] = r.rows;
    } catch {
      out[t] = [];
    }
  }
  await db.close();
  return out;
}

function toJsonText(v) {
  if (v == null) return '{}';
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}

async function insertRows(client, table, rows) {
  if (!rows || rows.length === 0) return 0;
  const cols = Object.keys(rows[0]);
  const colList = cols.map((c) => `"${c}"`).join(', ');
  let inserted = 0;
  const CHUNK = 200;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const values = [];
    const params = [];
    chunk.forEach((row, ri) => {
      const ph = cols.map((c, ci) => {
        const idx = ri * cols.length + ci + 1;
        let v = row[c];
        if (c === 'properties') v = toJsonText(v);
        if (c === 'is_internal') v = v === 1 || v === true || v === '1' || v === 'true';
        params.push(v);
        return c === 'properties' ? `$${idx}::jsonb` : `$${idx}`;
      });
      values.push(`(${ph.join(', ')})`);
    });
    const res = await client.query(
      `INSERT INTO ${table} (${colList}) VALUES ${values.join(', ')} ON CONFLICT DO NOTHING`,
      params,
    );
    inserted += res.rowCount ?? 0;
  }
  return inserted;
}

const sqlite = await readSqlite();
const pglite = await readPglite();

const client = new pg.Client({ connectionString: DATABASE_URL, ssl: SUPABASE_SSL, connectionTimeoutMillis: 10_000 });
await client.connect();

let total = 0;
for (const t of TABLES) {
  const fromSqlite = sqlite?.[t] ?? [];
  const fromPglite = pglite?.[t] ?? [];
  const rows = [...fromSqlite, ...fromPglite];
  if (rows.length === 0) continue;
  const n = await insertRows(client, t, rows);
  total += n;
  console.log(`${t}: ${n} inserted (of ${rows.length} candidates)`);
}
await client.end();
console.log(`DONE — ${total} rows migrated`);
