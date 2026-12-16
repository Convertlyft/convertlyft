#!/usr/bin/env node
/**
 * The dogfood funnel's mappings, set to the owner's decision of 2026-10-11
 * [removed when published: a note that named a real site or a private business detail]
 *
 *   DATABASE_URL=... node scripts/dogfood-funnel-remap.mjs           # dry run: prints the plan
 *   DATABASE_URL=... node scripts/dogfood-funnel-remap.mjs --apply   # writes it, in one transaction
 *
 *   interest       pageview on /product, /how-it-works, /agent-readiness,
 *                  /cro-consultant-alternative, /developers
 *   consideration  pageview on /start, plus crawl_requested (a free scan run)
 *   loyalty        tag_installed, secret key only (referral/review removed)
 *   awareness, intent, purchase: untouched.
 *
 * IDEMPOTENT: only rows that differ are written, so a second run plans
 * nothing. Every statement names the workspace id; nothing else is touched.
 * Forward-only like every mapping change — stored events are not re-staged.
 * `event_mappings` is unique on (workspace_id, event_key, stage_id) (0023);
 * `rule` is jsonb in the shapes `packages/db/src/stage-rules.ts` validates.
 */
import pg from 'pg';
import { SUPABASE_SSL } from '../apps/web/supabase-ca.mjs';
import { pathToFileURL } from 'node:url';

export const DOGFOOD_WORKSPACE_ID = '8ee6cffd-019d-4f6d-b397-3d71163eceec';
export const DOGFOOD_FUNNEL_ID = 'a04ab99a-5a6a-44a1-9c8f-d562056443ce';

/** The stages this script owns, and exactly the mappings each should hold. */
export const TARGET = {
  interest: [
    {
      event_key: 'pageview',
      rule: {
        type: 'path_pattern',
        patterns: ['/product', '/how-it-works', '/agent-readiness', '/cro-consultant-alternative', '/developers'],
      },
    },
  ],
  consideration: [
    { event_key: 'pageview', rule: { type: 'path_pattern', patterns: ['/start'] } },
    { event_key: 'crawl_requested', rule: null },
  ],
  loyalty: [{ event_key: 'tag_installed', rule: { type: 'secret_key' } }],
};

const ruleText = (rule) => (rule == null ? 'null' : JSON.stringify(typeof rule === 'string' ? JSON.parse(rule) : rule));

/** Every mapping of the workspace, in funnel order — the before/after print. */
export async function readMappings(db, workspaceId) {
  const rows = await db.query(
    `SELECT s.key AS stage_key, m.event_key, m.rule
       FROM event_mappings m JOIN stages s ON s.id = m.stage_id
      WHERE m.workspace_id = $1
      ORDER BY s.position, m.event_key`,
    [workspaceId],
  );
  return rows.map((r) => ({ stage_key: r.stage_key, event_key: r.event_key, rule: ruleText(r.rule) }));
}

/** The plan: rows to delete and rows to insert/replace, for the owned stages only. */
export async function planRemap(db, { workspaceId, funnelId }) {
  const funnel = await db.query(
    `SELECT id FROM funnels WHERE id = $1 AND workspace_id = $2 AND kind = 'stage_model'`,
    [funnelId, workspaceId],
  );
  if (funnel.length !== 1) throw new Error(`funnel ${funnelId} is not the stage model of workspace ${workspaceId}`);
  const stages = await db.query('SELECT id, key FROM stages WHERE funnel_id = $1', [funnelId]);
  const stageId = new Map(stages.map((s) => [s.key, s.id]));
  const deletes = [];
  const upserts = [];
  for (const [stageKey, wanted] of Object.entries(TARGET)) {
    const id = stageId.get(stageKey);
    if (!id) throw new Error(`funnel ${funnelId} has no ${stageKey} stage`);
    const current = await db.query(
      'SELECT event_key, rule FROM event_mappings WHERE workspace_id = $1 AND stage_id = $2',
      [workspaceId, id],
    );
    const have = new Map(current.map((r) => [r.event_key, ruleText(r.rule)]));
    for (const row of current) {
      if (!wanted.some((w) => w.event_key === row.event_key)) {
        deletes.push({ stage_key: stageKey, stage_id: id, event_key: row.event_key });
      }
    }
    for (const w of wanted) {
      if (have.get(w.event_key) !== ruleText(w.rule)) {
        upserts.push({ stage_key: stageKey, stage_id: id, event_key: w.event_key, rule: w.rule });
      }
    }
  }
  return { deletes, upserts };
}

/** Plan, and with `apply` write it. The caller owns the transaction. */
export async function remapDogfoodFunnel(
  db,
  { apply = false, workspaceId = DOGFOOD_WORKSPACE_ID, funnelId = DOGFOOD_FUNNEL_ID } = {},
) {
  const before = await readMappings(db, workspaceId);
  const plan = await planRemap(db, { workspaceId, funnelId });
  if (apply) {
    for (const d of plan.deletes) {
      await db.query(
        'DELETE FROM event_mappings WHERE workspace_id = $1 AND stage_id = $2 AND event_key = $3',
        [workspaceId, d.stage_id, d.event_key],
      );
    }
    for (const u of plan.upserts) {
      await db.query(
        `INSERT INTO event_mappings (workspace_id, event_key, stage_id, rule) VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (workspace_id, event_key, stage_id) DO UPDATE SET rule = excluded.rule`,
        [workspaceId, u.event_key, u.stage_id, u.rule === null ? null : JSON.stringify(u.rule)],
      );
    }
  }
  const after = apply ? await readMappings(db, workspaceId) : null;
  return { before, plan, applied: apply, after };
}

function print(result) {
  const table = (rows) => rows.map((r) => `  ${r.stage_key.padEnd(14)} ${r.event_key.padEnd(16)} ${r.rule}`).join('\n') || '  (none)';
  console.log(`BEFORE (workspace ${DOGFOOD_WORKSPACE_ID}):\n${table(result.before)}\n`);
  console.log('PLAN:');
  for (const d of result.plan.deletes) console.log(`  delete  ${d.stage_key.padEnd(14)} ${d.event_key}`);
  for (const u of result.plan.upserts) console.log(`  set     ${u.stage_key.padEnd(14)} ${u.event_key.padEnd(16)} ${ruleText(u.rule)}`);
  if (result.plan.deletes.length + result.plan.upserts.length === 0) console.log('  nothing to change');
  if (result.applied) console.log(`\nAFTER:\n${table(result.after)}`);
  else console.log('\nDry run: nothing written. Re-run with --apply to write.');
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set. This writes production with --apply; set it deliberately.');
    process.exit(2);
  }
  const apply = process.argv.includes('--apply');
  const client = new pg.Client({ connectionString: url, ssl: /\.supabase\.(com|co)$/.test(new URL(url).hostname) ? SUPABASE_SSL : undefined });
  await client.connect();
  const db = { query: async (sql, params) => (await client.query(sql, params)).rows };
  try {
    await client.query('BEGIN');
    const result = await remapDogfoodFunnel(db, { apply });
    await client.query(apply ? 'COMMIT' : 'ROLLBACK');
    print(result);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(`dogfood-funnel-remap failed, nothing written: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
