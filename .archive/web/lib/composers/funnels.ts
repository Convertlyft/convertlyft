import { listFunnelsWithHealth, type getDb } from '@convertlyft/db';

/** The database handle both doors already hold. Same reason `composers/kpi.ts`
 *  spells it this way: `ConvertlyftDb` is not on the package's barrel, and
 *  widening that export to type one parameter buys nothing. */
type Db = Awaited<ReturnType<typeof getDb>>;

/**
 * CVL-182 — the funnel list, composed once for both doors.
 *
 * WHY THIS EXISTS BEFORE THE TOOL THAT NEEDS IT. `GET /api/funnels` shipped in
 * seam 1 with this shaping inline, because it was the only caller. The MCP
 * tool `cvl_funnels_list` is the second, and CVL-181's law is that the two
 * doors read one implementation — a tool that repeats `slice`, `stage_count`
 * and the `truncated` arithmetic makes parity a coincidence rather than a
 * structure, and `361-composer-parity` would then be comparing two things that
 * agree until someone edits one of them.
 *
 * The registry entry itself is queued behind the merge order the desk
 * arbitrated on 2026-08-19 (`#117 → #128 → #129 → this`), so this lands first
 * and alone. It is not preparation for a maybe: the route below imports it
 * today, and the tool is four lines on top of it.
 *
 * NO `Request`, NO `Response`, NO AUTHORIZATION — same rule as the KPI
 * composer. The workspace arrives already resolved from whichever credential
 * the caller authenticated, which is what makes it safe that this function
 * takes no `workspace_id` argument: there is nothing here to point at someone
 * else's tenant with.
 */

/**
 * A cap, not a page. The rest of this API caps and says so rather than
 * paginating, and a workspace with more than this many funnels is a product
 * conversation, not a cursor. `total` is the true count, so a caller can always
 * tell it was cut.
 */
export const MAX_FUNNELS = 100;

export interface FunnelSummary {
  id: string;
  name: string;
  created_at: string;
  /**
   * The stage COUNT, not the stages. A caller choosing which funnel to report
   * on needs to tell them apart; the stages themselves are what
   * `/api/funnel-report` returns, and duplicating them here would make two
   * shapes of one thing that can disagree.
   */
  stage_count: number;
  /** CVL-388 S16: 'stage_model' (the stages ingest files events against) or 'steps'. */
  kind: string;
  /** CVL-388 S16: the site's main funnel, set up for its site type. */
  main_funnel: boolean;
  /** CVL-388 S16: null when every step names an event the site has sent; otherwise the never-sent
   *  events and the reason, because such a funnel can never count anyone. */
  needs_fixing: { events: string[]; reason: string } | null;
}

export interface FunnelsReport {
  /** CVL-388 S16: the funnel the Funnels page opens on; null until the site has a type and a result. */
  default_funnel: { id: string; name: string; site_type: string } | null;
  funnels: FunnelSummary[];
  total: number;
  truncated: boolean;
}

export async function composeFunnels(db: Db, workspaceId: string): Promise<FunnelsReport> {
  // CVL-388 S16: the same main funnel the Funnels page opens on. S16-2: a read never writes; it is set up
  // when the site type is set (site-type.ts).
  const driver = db.rawDriver();
  const bundle = await db.getWorkspaceBundle(workspaceId);
  const health = new Map((await listFunnelsWithHealth(driver, workspaceId)).map((f) => [f.id, f]));
  const main = [...health.values()].find((f) => f.defaultFor !== null) ?? null;
  // A credential resolved to a workspace that no longer exists is not a caller
  // error and not a crash: an empty list with the same shape says so without
  // inventing a 404 for a workspace the caller never named.
  const funnels = bundle?.funnels ?? [];

  return {
    default_funnel: main ? { id: main.id, name: main.name, site_type: main.defaultFor! } : null,
    funnels: funnels.slice(0, MAX_FUNNELS).map((funnel) => {
      const read = health.get(funnel.id);
      return {
        id: funnel.id,
        name: funnel.name,
        created_at: funnel.created_at,
        stage_count: funnel.stages.length,
        kind: read?.kind ?? 'stage_model',
        main_funnel: read?.defaultFor != null,
        needs_fixing: read?.needsFixing ? { events: read.needsFixing.keys, reason: read.needsFixing.reason } : null,
      };
    }),
    total: funnels.length,
    truncated: funnels.length > MAX_FUNNELS,
  };
}
