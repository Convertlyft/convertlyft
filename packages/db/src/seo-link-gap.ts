import type { PgDriver } from './driver';

/**
 * CVL-264 / CVL-96 S8b seam 2's store (migration 0066).
 *
 * `apps/web/lib/dataforseo-link-gap.ts` has answered "which sites link to my
 * competitors and not to me" since S8b and could not be called, and its own
 * header says why: "a figure an owner reads has to come out of a SELECT — not
 * out of a value a function returned."
 *
 * TWO TABLES, AND THE PULL ROW IS THE ONE THAT EARNS ITS KEEP. A gap table
 * alone cannot tell "we asked, and nobody links to a rival without linking to
 * you" apart from "we never asked", and those are opposite sentences. So
 * `recordLinkGapPull` writes a pull row even when there are no gaps, and
 * `latestLinkGapPull` returns `null` only for a workspace that has genuinely
 * never been asked about.
 *
 * THERE IS NO CEILING AND NO LEDGER HERE, exactly as in `seo-backlinks.ts`,
 * `seo-rank.ts` and `seo-competitors.ts`: the per-tenant ceiling is
 * `workspaces.operator_daily_cost_cap_usd` and the ledger is
 * `operator_runs.cost_usd`, metered through `addRunCostWithinBudget`. No
 * second meter.
 *
 * NOTHING HERE COMPOSES A SENTENCE. `dropped` is stored and returned because a
 * caller has to be able to say "we could not fit these rivals in"; deciding
 * whether to say it, and in what words, belongs with the runner.
 */

export interface LinkGapEntry {
  /** The site doing the linking. */
  referringDomain: string;
  /** Which of our targets it links to. */
  linksTo: readonly string[];
  /** The gap itself — rivals it links to that we are missing. */
  missingFrom: readonly string[];
  /** Wave 4 (0227): the data source's spam score for the site, 0–100. Null
   *  (or absent) when the reply carried none — never read as clean. */
  spam?: number | null;
  /** Its rank, 0–100; null when the reply carried none. */
  rank?: number | null;
}

export interface LinkGapPullInput {
  /** The tenant's own domain, as sent in target slot 1. */
  tenantDomain: string;
  /** Competitor domains actually sent, in the order given. */
  competitors: readonly string[];
  /**
   * Competitors the twenty-target cap excluded. Stored even when empty: an
   * owner shown a link gap that omits the rival they care about, with nothing
   * saying so, is what this column exists to prevent.
   */
  dropped: readonly string[];
  /** The gaps found. May be empty, and an empty list is a real answer. */
  entries: readonly LinkGapEntry[];
  /** How the request was asked (U6, migration 0217). Null for a pull stored
   *  before it, which put our site among the targets. */
  askedAs?: string | null;
}

export interface LinkGapPull {
  /** The day WE asked. `/backlinks/domain_intersection/live` states no index
   *  date of its own, so this is the only date a claim built on it may print. */
  takenOn: string;
  tenantDomain: string;
  competitors: string[];
  dropped: string[];
  readAt: string;
  entries: LinkGapEntry[];
  /** Null: stored before U6, asked the wrong way, never an answer. */
  askedAs: string | null;
  /** Wave 4 (0227): true when the rows kept a spam score and rank. Null for a
   *  pull stored before, whose rows have none. */
  scoresKept: boolean | null;
}

interface RawPull {
  taken_on: string;
  tenant_domain: string;
  competitors: string[] | null;
  dropped: string[] | null;
  read_at: string;
  asked_as: string | null;
  scores_kept: boolean | null;
}

interface RawGap {
  referring_domain: string;
  links_to: string[] | null;
  missing_from: string[] | null;
  spam_score: string | number | null;
  site_rank: string | number | null;
}

/** numeric comes back from pg as a string; null stays null. */
const score = (v: string | number | null): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * One pull, one row, plus its gaps.
 *
 * Idempotent on (workspace, day). The gap rows are DELETED before the new ones
 * are written rather than upserted one by one: a re-attempt that finds fewer
 * gaps than the first attempt must not leave the first attempt's extras behind,
 * and an upsert keyed on the referring domain would do exactly that. A gap that
 * is no longer there is a gap the owner must stop being shown.
 */
export async function recordLinkGapPull(
  db: PgDriver,
  workspaceId: string,
  takenOn: string,
  input: LinkGapPullInput,
): Promise<void> {
  await db.exec(
    `INSERT INTO seo_link_gap_pulls (workspace_id, taken_on, tenant_domain, competitors, dropped, asked_as, scores_kept)
     VALUES ($1, $2, $3, $4, $5, $6, true)
     ON CONFLICT (workspace_id, taken_on) DO UPDATE SET
       tenant_domain = EXCLUDED.tenant_domain,
       competitors = EXCLUDED.competitors,
       dropped = EXCLUDED.dropped,
       asked_as = EXCLUDED.asked_as,
       scores_kept = true,
       read_at = now()`,
    [workspaceId, takenOn, input.tenantDomain, [...input.competitors], [...input.dropped], input.askedAs ?? null],
  );
  await db.exec(`DELETE FROM seo_link_gaps WHERE workspace_id = $1 AND taken_on = $2`, [
    workspaceId,
    takenOn,
  ]);
  for (const entry of input.entries) {
    await db.exec(
      `INSERT INTO seo_link_gaps (workspace_id, taken_on, referring_domain, links_to, missing_from, spam_score, site_rank)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (workspace_id, taken_on, referring_domain) DO UPDATE SET
         links_to = EXCLUDED.links_to,
         missing_from = EXCLUDED.missing_from,
         spam_score = EXCLUDED.spam_score,
         site_rank = EXCLUDED.site_rank`,
      [workspaceId, takenOn, entry.referringDomain, [...entry.linksTo], [...entry.missingFrom], entry.spam ?? null, entry.rank ?? null],
    );
  }
}

/**
 * The newest pull and its gaps, or null when this workspace has never been
 * asked. Null and `entries: []` are different answers and the caller has to be
 * able to tell them apart — that is the whole reason the pull row exists.
 */
export async function latestLinkGapPull(
  db: PgDriver,
  workspaceId: string,
): Promise<LinkGapPull | null> {
  const pulls = await db.query<RawPull>(
    `SELECT taken_on::text AS taken_on, tenant_domain, competitors, dropped, read_at::text AS read_at, asked_as, scores_kept
       FROM seo_link_gap_pulls WHERE workspace_id = $1 ORDER BY taken_on DESC LIMIT 1`,
    [workspaceId],
  );
  const pull = pulls[0];
  if (!pull) return null;
  const gaps = await db.query<RawGap>(
    `SELECT referring_domain, links_to, missing_from, spam_score, site_rank FROM seo_link_gaps
      WHERE workspace_id = $1 AND taken_on = $2 ORDER BY referring_domain`,
    [workspaceId, pull.taken_on],
  );
  return {
    takenOn: pull.taken_on,
    tenantDomain: pull.tenant_domain,
    competitors: pull.competitors ?? [],
    dropped: pull.dropped ?? [],
    readAt: pull.read_at,
    askedAs: pull.asked_as ?? null,
    scoresKept: pull.scores_kept ?? null,
    entries: gaps.map((g) => ({
      referringDomain: g.referring_domain,
      linksTo: g.links_to ?? [],
      missingFrom: g.missing_from ?? [],
      spam: score(g.spam_score),
      rank: score(g.site_rank),
    })),
  };
}
