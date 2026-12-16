/**
 * CVL-388 S16 — SET UP EVERY SITE'S MAIN FUNNEL, ONCE, AFTER THE DEPLOY (Orchestrator 10-18).
 *
 *   npx vite-node scripts/seed-main-funnels.ts            # dry run: counts what it would do, writes nothing
 *   npx vite-node scripts/seed-main-funnels.ts --apply    # writes, then reads every site back
 *
 * A guarded, logged prod step instead of whichever read opens Funnels first (ensureMainFunnel stays the safety
 * net for sites that get a type later). Per site with a site type: up to date, would be created/updated, or no
 * plan (no result the site sends). The output is the log line for CVL-388; it names sites by id prefix only.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { ensureMainFunnel, mainFunnelPlan } from '../packages/db/src/funnel-main';
import { listFunnels, sentEventKeys } from '../packages/db/src/funnels';
import type { SiteType } from '../packages/db/src/page-types/site-type';

export interface SeedResult {
  applied: boolean;
  wouldCreate: number;
  upToDate: number;
  noPlan: number;
  created: number;
  readBack: number;
  sites: Array<{ workspace_id: string; type: string; outcome: 'up_to_date' | 'create' | 'no_plan' }>;
}

export async function seedMainFunnels(db: PgDriver, { apply }: { apply: boolean }): Promise<SeedResult> {
  const out: SeedResult = { applied: apply, wouldCreate: 0, upToDate: 0, noPlan: 0, created: 0, readBack: 0, sites: [] };
  const typed = await db.query<{ workspace_id: string; type: SiteType }>(
    `select workspace_id, type from site_types where status in ('confirmed', 'estimated') and type is not null order by workspace_id`,
  );
  for (const { workspace_id: ws, type } of typed) {
    const main = (await listFunnels(db, ws)).find((f) => f.defaultFor !== null);
    if (main && main.defaultFor === type && main.steps.length > 0) {
      out.upToDate += 1;
      continue;
    }
    const pages = await db.query<{ type: string }>(
      `select distinct type from page_types where workspace_id = $1 and status in ('confirmed', 'estimated') and type is not null`, [ws]);
    const plan = mainFunnelPlan(type, new Set(await sentEventKeys(db, ws)), new Set(pages.map((p) => p.type)));
    if (!plan) {
      out.noPlan += 1;
      out.sites.push({ workspace_id: ws, type, outcome: 'no_plan' });
      continue;
    }
    out.wouldCreate += 1;
    out.sites.push({ workspace_id: ws, type, outcome: 'create' });
    if (!apply) continue;
    await ensureMainFunnel(db, ws);
    out.created += 1;
    const back = (await listFunnels(db, ws)).find((f) => f.defaultFor === type && f.steps.length > 0);
    if (back) out.readBack += 1;
  }
  out.sites = out.sites.filter((s) => s.outcome === 'create');
  return out;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const db = await openDriver();
  try {
    const out = await seedMainFunnels(db, { apply });
    console.log(JSON.stringify({ ...out, sites: out.sites.map((s) => ({ ...s, workspace_id: s.workspace_id.slice(0, 8) })) }));
    if (apply && out.readBack !== out.created) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

if (!process.env.VITEST) main().catch((error) => { console.error((error as Error).message); process.exit(1); });
