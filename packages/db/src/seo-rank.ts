import { SeoCapError, capRefusal } from './seo-cycle';
import type { PgDriver } from './driver';

/**
 * CVL-96 S8b — the rank batch's store (migration 0044).
 *
 * THERE IS NO CEILING AND NO LEDGER IN THIS FILE. Both already exist:
 * CVL-86 S3's `workspaces.operator_daily_cost_cap_usd` is the per-tenant
 * ceiling and `operator_runs.cost_usd` is the ledger, metered through
 * `addRunCostWithinBudget` (packages/db/src/operator-budget.ts). The rank
 * batch runs as an operator run and meters through that one call, so its
 * spend is visible to the budget stop this ticket depends on. A second cap
 * column and a second spend table would have given the tenant two ceilings
 * and no bound.
 *
 * What IS here is WHAT A TENANT TRACKS — the domain, the depth they were quoted
 * for, the locale tuple, the keyword list. The day's intent rows, which are the
 * manual §4 crash-recovery pattern and a different job entirely, live in
 * `seo-rank-intents.ts`.
 *
 * THE NIGHTLY WINDOW USED TO LIVE HERE TOO, AND NO LONGER DOES.
 * `RANK_BATCH_HOUR`, `RANK_BATCH_SLOTS` and `rankBatchWindow` gave every
 * workspace a hashed minute-slot inside hour 02:00 so that tenants would not
 * all fire at once. They are deleted, on 2026-08-25, for four reasons:
 *
 *  1. The owner overruled the design in these words — everyone may pick the
 *     same time, throttle in the backend instead. He is the one paying for it.
 *  2. His reasons hold. We do not know the vendor's session-pool behaviour, and
 *     more API keys can be obtained for the same vendor, so spreading start
 *     times is neither necessary nor sufficient.
 *  3. The stagger's own docstring already carried the arithmetic that killed
 *     it: a run outlives the hour its start is spread across, so sixty slots
 *     stop helping the moment two runs are long. The binding call is
 *     `tasks_ready`, capped at 20 a minute ACCOUNT-WIDE, which no amount of
 *     start-time spreading buys out.
 *  4. The replacement exists: the throttle in `apps/web/seo-client.mjs` bounds
 *     concurrency and rate at the transport, whatever fires when. Keeping both
 *     would leave two schedulers, and whichever a reader opened would be the
 *     one they believed.
 *
 * `setRankTargets` lost its schedule half with them — it wrote
 * `tenant_schedules` through `upsertTenantSchedule`, and it had no live caller
 * to write them for: the web write is a raw upsert in
 * `apps/web/seo-actions.mjs`. `upsertTenantSchedule` is left where it is, in
 * the shared operator-run spine, and is now orphaned. Deleting it is not this
 * change's call to make, and WIRING it would be worse: it feeds
 * `markMissedRuns`, whose terminal `missed` rows are not in `CLAIMABLE`, so a
 * schedule row would let the dead-man strand a tenant's whole rank day with no
 * hand-run able to recover it.
 */

/** The operator run class the daily rank batch runs as. */
export const SEO_RANK_BATCH_RUN_TYPE = 'seo_rank_batch';

/**
 * ONE MARKET a site is tracked in — a country, a language, a device, the depth
 * that market was quoted for, and the keywords tracked THERE.
 *
 * Since migration 0114 a workspace holds one of these per market rather than
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * keywords they asked to see in each country and not for the cross product.
 * They are also two rank series and must never be merged into one — a position
 * [removed when published: a note that named a real site or a private business detail]
 */
export interface RankMarket {
  targetDomain: string;
  depth: number;
  locationCode: number;
  languageCode: string;
  device: string;
  keywords: string[];
}

/** The three columns that name a market, and the whole of what identifies one. */
export interface RankMarketKey {
  locationCode: number;
  languageCode: string;
  device: string;
}

/**
 * What this tenant tracks IN ONE MARKET. One write, and only one — the nightly
 * window that used to travel with it is gone (see the file header).
 *
 * STILL A FULL OVERWRITE, AND NOW CONFINED TO THE MARKET IT NAMES. The upsert
 * replaces every field of the row for (workspace, location, language, device),
 * so a caller that posts a partial keyword list still deletes the rest of THAT
 * market's list — which is what `apps/web/src/dashboard/seo/rank-merge.js`
 * builds the union for, and multi-market does not soften. What the conflict
 * target guarantees is the other half: saving one market cannot touch another
 * market's keywords, which before 0114 was not a distinction the table could
 * make.
 */
export async function setRankTargets(
  db: PgDriver,
  workspaceId: string,
  targets: RankMarket,
  caps?: { keywords: number | null; markets: number | null },
): Promise<void> {
  // S20 / S33 — THE CAP IS CHECKED HERE, BEFORE THE WRITE, and not on the
  // screen that collects the keywords. A check that lives only in the form is
  // not a cap; it is a suggestion that every other caller of this function
  // ignores.
  //
  // `caps` IS OPTIONAL AND ITS ABSENCE MEANS "NOT CHECKED", never "unlimited".
  // Every cap in `PLANS` is null today (nobody has written the numbers down),
  // so a caller that passes them still gets no refusal — which is why this
  // costs nothing to add now and starts working the day the numbers land,
  // rather than being a migration nobody remembers to do.
  if (caps) {
    const refusal =
      capRefusal('keywords', targets.keywords.length, caps.keywords) ??
      (caps.markets == null
        ? null
        : capRefusal('markets', await marketCount(db, workspaceId, targets), caps.markets));
    if (refusal) throw new SeoCapError(refusal);
  }
  await db.exec(
    `INSERT INTO seo_rank_targets
       (workspace_id, target_domain, depth, location_code, language_code, device, keywords)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (workspace_id, location_code, language_code, device) DO UPDATE SET
       target_domain = excluded.target_domain,
       depth = excluded.depth,
       keywords = excluded.keywords,
       updated_at = now()`,
    [
      workspaceId,
      targets.targetDomain,
      targets.depth,
      targets.locationCode,
      targets.languageCode,
      targets.device,
      targets.keywords,
    ],
  );
}

/**
 * How many markets this workspace would hold once `targets` is written.
 *
 * COUNTED, NOT INCREMENTED. The write is an upsert on
 * (workspace, location, language, device), so setting a market that already
 * exists adds nothing — and a cap that counted every save as a new market
 * would refuse an owner editing the keywords of a market he already has.
 */
async function marketCount(db: PgDriver, workspaceId: string, targets: RankMarket): Promise<number> {
  const rows = await db.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM seo_rank_targets
      WHERE workspace_id = $1
        AND NOT (location_code = $2 AND language_code = $3 AND device = $4)`,
    [workspaceId, targets.locationCode, targets.languageCode, targets.device],
  );
  return Number(rows[0]?.n ?? 0) + 1;
}

/**
 * The one column the owner sets themselves (CVL-96 seam 3), and it is a
 * NARROW update rather than a call to `setRankTargets` above.
 *
 * The depth screen knows the depth and nothing else — not the keyword list,
 * not the locale tuple, not the tenant's timezone. Routing it through the
 * full upsert would mean reading all four back and writing them again to
 * change one integer, and a read-modify-write of a list the screen never
 * showed is how a settings page silently reverts something another surface
 * just changed.
 *
 * Returns false when the workspace does not track that market: there is no row
 * to change, and inventing one would give a site a depth it never asked for and
 * no keywords to spend it on. The depth is NOT snapped here — the caller offers
 * page boundaries only (`DEPTH_CHOICES`) and validates against that list.
 *
 * IT NAMES A MARKET SINCE 0114. Depth is the priced lever and it is priced per
 * market, so an update scoped to the workspace would have repriced every
 * country the owner tracks from a screen showing one of them — and silently
 * changed what the other markets' next nightly batch costs.
 */
export async function setRankDepth(
  db: PgDriver,
  workspaceId: string,
  market: RankMarketKey & { depth: number },
): Promise<boolean> {
  const rows = await db.query<{ workspace_id: string }>(
    `UPDATE seo_rank_targets SET depth = $5, updated_at = now()
      WHERE workspace_id = $1 AND location_code = $2 AND language_code = $3 AND device = $4
      RETURNING workspace_id`,
    [workspaceId, market.locationCode, market.languageCode, market.device, market.depth],
  );
  return rows.length > 0;
}

interface RawTargets {
  target_domain: string;
  depth: number;
  location_code: number;
  language_code: string;
  device: string;
  keywords: string[];
}

/**
 * EVERY market this workspace tracks, in a stable order.
 *
 * There is deliberately no singular accessor any more. One existed before 0114
 * and returned "the" target; with several markets in the table the same call
 * would have returned whichever row Postgres handed back first, and a caller
 * that grades a SERP against it would attribute one market's position to
 * another. A market has to be chosen on purpose, so the choice is made where it
 * can be explained rather than here.
 *
 * The order is the key's own — location, then language, then device. It does
 * not rank the markets by importance and nothing should read it that way; it is
 * stable so that a caller which must pick one picks the same one every night.
 *
 * An empty list, never a null: a workspace that tracks nothing is a real state
 * and it costs nothing to run.
 */
export async function rankMarkets(
  db: PgDriver,
  workspaceId: string,
): Promise<RankMarket[]> {
  const rows = await db.query<RawTargets>(
    `SELECT target_domain, depth, location_code, language_code, device, keywords
       FROM seo_rank_targets WHERE workspace_id = $1
      -- The Market the owner CONFIRMED leads (S30, 0171), so the nightly
      -- workspace-level halves -- primaryMarket() in rank-market-plan.ts -- ride
      -- the country he named rather than the one that sorted first. The rest of
      -- the order is the key's own and stays stable. (No backticks: the SQL
      -- lives in a template literal and one would end the string.)
      ORDER BY is_primary DESC, location_code, language_code, device`,
    [workspaceId],
  );
  return rows.map((row) => ({
    targetDomain: row.target_domain,
    depth: row.depth,
    locationCode: row.location_code,
    languageCode: row.language_code,
    device: row.device,
    keywords: row.keywords ?? [],
  }));
}
