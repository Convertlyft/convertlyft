/**
 * THE POST-DEPLOY RE-RENDER (CVL-388 What to do rework, owner-decided 2026-10-19). Run by deploy-prod.yml once
 * production answers: every open to-do's title re-rendered from its finding's stored facts, and every open to-do placed
 * in its group — so new words show at once, not after the next weekly run. No analysis; idempotent; prints how many
 * rows changed. The planning is packages/db/src/todo-rerender.ts (tested on pglite).
 *
 *   SUPABASE_ACCESS_TOKEN=… npx vite-node scripts/todos/rerender-titles.ts [--dry-run]
 *
 * Exits 1 when it could not read or write (the workflow step is continue-on-error and tells the ops bot): a failed
 * re-render never fails a deploy, and the next producer run writes the same words anyway.
 */
import { RERENDER_READ_SQL, planRerender, rerenderWriteSql } from '../../packages/db/src/todo-rerender';

/** The copy table (apps/web seo/copy-table.js, plain JS): a crawl problem's words as the room and the digest have them now. */
const COPY_TABLE = '../../apps/web/src/dashboard/seo/copy-table.js';
const { copyFor } = (await import(/* @vite-ignore */ new URL(COPY_TABLE, import.meta.url).href)) as { copyFor: (id: string) => { title?: string } | undefined };
const crawlTitle = (id: string): string | null => copyFor(id)?.title ?? null;

const REF = process.env.SUPABASE_PROJECT_REF ?? 'xxxxxxxxxxxxxxxxxxxx';
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN;
const dry = process.argv.includes('--dry-run');

async function query(sql: string): Promise<unknown> {
  const res = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 400)}`);
  return res.json();
}

async function main(): Promise<number> {
  if (!TOKEN) {
    console.error('rerender-titles: SUPABASE_ACCESS_TOKEN is not set; nothing read, nothing written.');
    return 1;
  }
  const rows = (await query(RERENDER_READ_SQL)) as Array<{ blob: Parameters<typeof planRerender>[0] }>;
  const plan = planRerender(rows[0]!.blob, { crawlTitle });
  const sql = rerenderWriteSql(plan);
  console.log(`rerender-titles: ${plan.insights.length} finding titles, ${plan.todos.length} to-dos to change, ${plan.gone.length} to-dos leave the list${dry ? ' (dry run: nothing written)' : ''}`);
  if (sql && !dry) await query(sql);
  // Idempotence, checked on the real database: a second plan after the write is empty.
  if (sql && !dry) {
    const again = planRerender(((await query(RERENDER_READ_SQL)) as Array<{ blob: Parameters<typeof planRerender>[0] }>)[0]!.blob, { crawlTitle });
    console.log(`rerender-titles: written; a second pass would change ${again.insights.length + again.todos.length + again.gone.length} rows`);
  }
  return 0;
}

main().then((code) => { process.exitCode = code; }, (error) => {
  console.error(`rerender-titles: ${(error as Error).message}`);
  process.exitCode = 1;
});
