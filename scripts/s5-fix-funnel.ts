/**
 * CVL-461 S5 — the fix funnel per site and UTC day (packages/db/src/fix-funnel.ts), printed as a table. Read only:
 * every query runs inside one READ ONLY transaction, which can write nothing.
 *
 * Usage: FUNNEL_DATABASE_URL=<postgres url> npx tsx scripts/s5-fix-funnel.ts [--days 14] [--app <workspace id>] [--ws <id,id>]
 *   --app  the workspace the app's own tag sends to (scripts/dogfood-tag.mjs: "Convertlyft App")
 *   --ws   only these sites (the reference sites, say); all sites with any step otherwise
 */
import pg from 'pg';
import { PgNodeDriver } from '../packages/db/src/driver';
import { fixFunnel } from '../packages/db/src/fix-funnel';
import { pgSsl } from '../packages/db/src/supabase-tls';

const APP_WORKSPACE = '4713054d-6c05-4a9c-9cea-934475c54809';
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const days = Number(arg('days') ?? 14);
const app = arg('app') ?? APP_WORKSPACE;
const only = arg('ws')?.split(',').filter(Boolean) ?? null;
const url = process.env.FUNNEL_DATABASE_URL;
if (!url) throw new Error('FUNNEL_DATABASE_URL is not set');

async function main(): Promise<void> {
  const pool = new pg.Pool({ connectionString: url, ssl: pgSsl(url!), max: 1 });
  try {
    const rows = await new PgNodeDriver(pool).transaction(async (tx) => {
      await tx.exec('set transaction read only');
      return fixFunnel(tx, { days, appWorkspaceId: app });
    });
    const shown = only ? rows.filter((r) => only.includes(r.workspace_id)) : rows;
    console.table(shown);
    console.log(`${shown.length} site-day row(s), last ${days} UTC day(s), app tag workspace ${app}`);
  } finally {
    await pool.end();
  }
}
main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
