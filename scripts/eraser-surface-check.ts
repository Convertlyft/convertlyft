/**
 * CVL-388 (0397, 10-19): what the quiet-account eraser (cvl_eraser) lacks on the PRODUCTION database, asked as
 * postgres through the Supabase Management API: every privilege gdpr-eraser.ts derives it needs (eraserMissing).
 * Prints one JSON array (empty = complete). record-applied-migration.mjs runs it after an apply and refuses to record
 * a migration that left the eraser short, the gap that kept it OFF for 1.5 h behind an 'ok' run.
 *
 *   SUPABASE_ACCESS_TOKEN=… npx vite-node scripts/eraser-surface-check.ts
 */
import { eraserMissing } from '../packages/db/src/gdpr-eraser';
import type { PgDriver } from '../packages/db/src/driver';

const REF = process.env.SUPABASE_PROJECT_REF?.trim() || 'xxxxxxxxxxxxxxxxxxxx';
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN?.trim();

/** A literal for the Management API, which takes no bind parameters: text, name and text[] only, quotes doubled. */
export function literal(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return `array[${v.map(literal).join(', ')}]::text[]`;
  return `'${String(v).replace(/'/g, "''")}'`;
}

/** $n → its literal, highest first so $1 never eats $10. */
export function inline(sql: string, params: unknown[] = []): string {
  let out = sql;
  for (let i = params.length; i >= 1; i--) out = out.replaceAll(`$${i}`, literal(params[i - 1]));
  return out;
}

if (!process.env.VITEST) {
  if (!TOKEN) {
    console.error('eraser-surface-check: SUPABASE_ACCESS_TOKEN is required');
    process.exit(2);
  }
  const db = {
    query: async (sql: string, params?: unknown[]) => {
      const res = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
        method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: inline(sql, params) }),
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
      return res.json();
    },
  } as unknown as PgDriver;
  console.log(JSON.stringify(await eraserMissing(db, 'cvl_eraser')));
}
