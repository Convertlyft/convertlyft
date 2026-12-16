import type { PgDriver } from './driver';
import type { SiteType } from './page-types/site-type';
import { knownSitePaths } from './onboarding';
import { STAGE_STEPS } from './owner-words';
import { DEFAULT_MAPPINGS } from './schema';
import { TEMPLATE_MAPPINGS, fitTemplateToSite, type FunnelTemplate, type StageRule } from './stage-rules';

/**
 * CVL-532 — A SITE'S STAGE STEPS FOLLOW ITS TYPE (owner decision 2026-11-01).
 *
 * Every workspace is created on the shop's steps (seed.ts DEFAULT_MAPPINGS: add to cart and checkout are Intent),
 * and nothing in the app picks another set any more (the template picker left with .archive/web). When a site's
 * type is CONFIRMED as service or lead-gen and its steps are still that untouched default, they become the lead-gen
 * template fitted to the site's own pages (contact taps and forms are Intent; Purchase only by the secret key).
 * Our own guess (status 'estimated') moves nothing (CVL-921 S8, owner ruling 2026-11-15; it did until then, and a
 * site switched on a guess before that keeps its steps). Forward-only: stored events keep their stamps. Never over steps someone set: a key
 * outside the default, a rule, or another stage. SaaS and content stay on the default, since no template fits
 * them yet and lead-gen would stop counting their browser purchases, and the stage report says so
 * (shopStepsNote). Back to the shop steps only when the owner CONFIRMS shop, while the lead-gen steps are untouched.
 * "Untouched" is exactly one of the shop defaults seed.ts ever wrote (#1946 review), and a switch either happens whole
 * or not at all.
 */
const LEAD_TYPES: ReadonlySet<SiteType | null> = new Set<SiteType>(['service', 'lead_gen']);

const sig = (stage: string, key: string, rule: Pick<StageRule, 'type'> | null) => `${stage}:${key}:${rule?.type ?? ''}`;
const shapeOf = (steps: readonly { stage_key: string; event_key: string; rule: Pick<StageRule, 'type'> | null }[]) =>
  steps.map((m) => sig(m.stage_key, m.event_key, m.rule)).sort().join('|');
/** The shop default as seed.ts wrote it over time: today's, and before `checkout` (CVL-66) and the loyalty keys (S7). A
 *  default with any other step missing had it removed by someone, so it is theirs. */
const SHOP_SHAPES = new Set([
  DEFAULT_MAPPINGS,
  DEFAULT_MAPPINGS.filter((m) => m.event_key !== 'checkout'),
  DEFAULT_MAPPINGS.filter((m) => m.stage_key !== 'loyalty'),
  DEFAULT_MAPPINGS.filter((m) => m.event_key !== 'checkout' && m.stage_key !== 'loyalty'),
].map((d) => shapeOf(d.map((m) => ({ ...m, rule: null })))));
const LOYALTY = DEFAULT_MAPPINGS.filter((m) => m.stage_key === 'loyalty');
const LEAD_GEN = new Set([
  ...TEMPLATE_MAPPINGS.lead_gen.map((m) => sig(m.stage_key, m.event_key, m.rule)),
  ...LOYALTY.map((m) => sig(m.stage_key, m.event_key, null)),
]);
/** The default's Intent keys the lead-gen template does not name: they leave with the switch. */
const SHOP_ONLY = DEFAULT_MAPPINGS
  .filter((m) => m.stage_key === 'intent' && !TEMPLATE_MAPPINGS.lead_gen.some((t) => t.event_key === m.event_key))
  .map((m) => m.event_key);

interface Standing {
  type: SiteType | null;
  status: string | null;
  template: string | null;
  /** The steps are exactly one of the shop defaults (SHOP_SHAPES). */
  shopDefault: boolean;
  /** Every step is one of `allowed` (a fitted template drops the page rules the site has no pages for). */
  within: (allowed: ReadonlySet<string>) => boolean;
}

async function standing(db: PgDriver, ws: string): Promise<Standing | null> {
  const [row] = await db.query<{ type: SiteType | null; status: string | null; template: string | null }>(
    `SELECT s.type, s.status, w.funnel_template AS template
       FROM workspaces w LEFT JOIN site_types s ON s.workspace_id = w.id AND s.status IN ('confirmed', 'estimated')
      WHERE w.id = $1`,
    [ws],
  );
  if (!row) return null;
  const steps = await db.query<{ event_key: string; stage_key: string; rule: StageRule | null }>(
    `SELECT m.event_key, s.key AS stage_key, m.rule FROM event_mappings m JOIN stages s ON s.id = m.stage_id
      WHERE m.workspace_id = $1`,
    [ws],
  );
  return {
    ...row,
    shopDefault: SHOP_SHAPES.has(shapeOf(steps)),
    within: (allowed) => steps.length > 0 && steps.every((m) => allowed.has(sig(m.stage_key, m.event_key, m.rule))),
  };
}

/**
 * Replaces the site's steps for the keys in `drop` (every key: 'all') with `put`, and sets its template, in ONE
 * transaction: a switch that fails anywhere leaves the steps it found (#1946 review). False, writing nothing, when the
 * site has no stage model. A step whose stage the stage model lacks is left out, as applyTemplateMappings does.
 */
async function rewrite(
  db: PgDriver,
  ws: string,
  drop: 'all' | readonly string[],
  put: readonly { event_key: string; stage_key: string; rule: StageRule | null }[],
  template: FunnelTemplate | null,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const stages = await tx.query<{ id: string; key: string }>(
      `SELECT s.id, s.key FROM stages s WHERE s.funnel_id = (SELECT f.id FROM funnels f
         WHERE f.workspace_id = $1 AND f.kind = 'stage_model' ORDER BY f.created_at ASC, f.ctid ASC LIMIT 1)`,
      [ws],
    );
    if (stages.length === 0) return false;
    const stageId = new Map(stages.map((s) => [s.key, s.id]));
    if (drop === 'all') await tx.exec('DELETE FROM event_mappings WHERE workspace_id = $1', [ws]);
    else for (const key of drop) await tx.exec('DELETE FROM event_mappings WHERE workspace_id = $1 AND event_key = $2', [ws, key]);
    for (const m of put) {
      const id = stageId.get(m.stage_key);
      if (!id) continue;
      await tx.exec('INSERT INTO event_mappings (workspace_id, event_key, stage_id, rule) VALUES ($1, $2, $3, $4)',
        [ws, m.event_key, id, m.rule === null ? null : JSON.stringify(m.rule)]);
    }
    await tx.exec('UPDATE workspaces SET funnel_template = $2 WHERE id = $1', [ws, template]);
    return true;
  });
}

/**
 * Called where the site type is WRITTEN (page-types/site-type.ts, beside the main funnel), never on a read.
 * Returns which steps it moved the site to, or null when it left them as they are.
 */
export async function fitStageStepsToSiteType(db: PgDriver, ws: string): Promise<'lead_gen' | 'shop' | null> {
  const now = await standing(db, ws);
  if (!now?.type || now.status !== 'confirmed') return null;
  if (LEAD_TYPES.has(now.type) && now.template === null && now.shopDefault) {
    // The lead-gen template fitted to the site's own pages (read before the write), as applyFunnelTemplate fits it.
    const put = fitTemplateToSite(TEMPLATE_MAPPINGS.lead_gen, await knownSitePaths(db, ws));
    return (await rewrite(db, ws, [...SHOP_ONLY, ...new Set(put.map((m) => m.event_key))], put, 'lead_gen')) ? 'lead_gen' : null;
  }
  if (now.type === 'shop' && now.template === 'lead_gen' && now.within(LEAD_GEN)) {
    return (await rewrite(db, ws, 'all', DEFAULT_MAPPINGS.map((m) => ({ ...m, rule: null })), null)) ? 'shop' : null;
  }
  return null;
}

/** Why a SaaS or content site's stages are still the shop steps; null for any other site. */
export async function shopStepsNote(db: PgDriver, ws: string): Promise<string | null> {
  const now = await standing(db, ws);
  if (!now || now.template !== null || (now.type !== 'saas' && now.type !== 'content') || !now.shopDefault) return null;
  return STAGE_STEPS[now.type];
}
