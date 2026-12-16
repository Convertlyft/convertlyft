// CVL-626 (owner 2026-10-30) — re-make every SEO content brief, free of charge, replacing the old ones.
//
//   DATABASE_URL=… node scripts/rebuild-briefs.mjs --canary <ws>                        dry run (default): counts per
//                                                                                       workspace and the estimated cost
//   DATABASE_URL=… node scripts/rebuild-briefs.mjs --apply --phase canary --canary <ws>     our workspace first; read back
//   DATABASE_URL=… node scripts/rebuild-briefs.mjs --apply --phase customers --canary <ws> [--workspace <ws>] [--limit N]
//   --redo: also re-make briefs whose free rebuild already ended Ready (left out by default, so a re-run resumes).
//   --only <file>: these briefs and no other; the file holds one brief id a line (a file, so no id is on the command
//   line). A brief the run cannot take (unknown, another workspace's) stops it before anything is made.
//
// The logic is apps/web/seo-brief-rebuild.mjs (tested on pglite in seo-brief-rebuild-cvl626.test.ts): each brief's old
// content kept privately (seo_brief_versions, 0516), cleared, made again through the normal pipeline on the same row,
// free (free_build; vendor_calls feature brief-rebuild, billed to Convertlyft). One brief at a time with a pause; it stops
// after 3 briefs in a row that did not end Ready, and while the crawler is busy with free scans.
// DEPLOY GATE: 0516 applied, and #1794 (CVL-544) and CVL-621 #1 live, before --apply. Prod runs follow the usual rules:
// off-peak, the Orchestrator's go, a dry run first.
import fs from 'node:fs';
import pg from 'pg';
import { resolveEnv } from '../apps/web/seo-guards.mjs';
import { DFS_BASE } from '../apps/web/seo-client.mjs';
import { createBriefMaker } from '../apps/web/seo-flow-briefs.mjs';
import { flagRow } from '../apps/web/seo-recheck-first.mjs';
import { FREE_SCAN_BURST, FREE_SCAN_BURST_SQL, freeSpend, rebuildBriefs } from '../apps/web/seo-brief-rebuild.mjs';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] ?? null : null; };
const apply = args.includes('--apply');
const phase = opt('phase');
const canary = opt('canary');
const fail = (why) => { console.error(`rebuild-briefs: ${why}`); process.exit(1); };
if (!process.env.DATABASE_URL) fail('DATABASE_URL is required');
if (!canary || !/^[0-9a-f-]{36}$/i.test(canary)) fail('--canary <our workspace id> is required');
if (apply && phase !== 'canary' && phase !== 'customers') fail('--apply needs --phase canary or --phase customers');
if (args.includes('--workspace') && !/^[0-9a-f-]{36}$/i.test(opt('workspace') ?? '')) fail('--workspace needs a workspace id');
if (args.includes('--limit') && !/^[1-9]\d*$/.test(opt('limit') ?? '')) fail('--limit needs a whole number above 0');
let only = null;
if (args.includes('--only')) {
  let text = '';
  try { text = fs.readFileSync(opt('only') ?? '', 'utf8'); } catch { /* refused below */ }
  only = [...new Set(text.split(/\r?\n/).map((line) => line.trim().toLowerCase()).filter(Boolean))];
  if (!only.length || only.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))) fail('--only needs a file of brief ids, one a line');
}
const env = resolveEnv();
if (apply && !env.OPENROUTER_API_KEY) fail('--apply needs OPENROUTER_API_KEY (the writer)');

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10_000 });
const q = async (sql, params) => (await pool.query(sql, params)).rows;
try {
  // pool + the flag reader as the flow cron has them (seo_read_crawls: rivals' pages read, not audited).
  const maker = createBriefMaker({ env, pool, isFlagOn: flagRow, dfsCtx: { env, baseUrl: env.DATAFORSEO_BASE_URL ?? DFS_BASE }, q, spend: freeSpend(q), now: () => new Date() });
  const busy = async () => Number((await q(FREE_SCAN_BURST_SQL))[0]?.n ?? 0) >= FREE_SCAN_BURST;
  const out = await rebuildBriefs({
    q, maker, apply, canary, phase, workspace: opt('workspace'), limit: opt('limit') ? Number(opt('limit')) : null, redo: args.includes('--redo'), only, busy, env,
    log: (line) => console.log(JSON.stringify(line)),
  });
  if (out.mode === 'apply') {
    // The per-workspace table the card asks for: blanks before → after, ready, needs facts, failed and why.
    const per = {};
    for (const r of out.results) {
      const w = per[r.workspace_id] ??= { briefs: 0, blanks_before: 0, blanks_after: 0, ready: 0, needs_facts: 0, failed: 0, other: 0, reasons: {} };
      w.briefs += 1; w.blanks_before += r.before.fill_ins; w.blanks_after += r.fill_ins ?? 0;
      if (r.outcome in w) w[r.outcome] += 1; else w.other += 1;
      if (r.outcome === 'failed' || r.outcome === 'timeout') w.reasons[r.reason ?? r.outcome] = (w.reasons[r.reason ?? r.outcome] ?? 0) + 1;
    }
    console.log(JSON.stringify({ mode: 'apply', phase, briefs: out.briefs, done: out.done, stopped: out.stopped, outcomes: out.outcomes, workspaces: per }));
    if (out.stopped) process.exitCode = 2;
  } else {
    console.log(JSON.stringify(out));
  }
} finally {
  await pool.end();
}
