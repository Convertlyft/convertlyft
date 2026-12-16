import type { PgDriver } from './driver';

/**
 * CVL-96 S8b seam 4 — the off-site profile's store (migration 0065).
 *
 * A LOG, NOT A CURRENT STATE. `seo_backlink_snapshots` is keyed on
 * (workspace, taken_on) and rows accumulate, because the only thing worth the
 * $0.024 a pull costs is the comparison: the ticket buys this MONTHLY
 * precisely so that "34 sites link to you, 4 more than a month ago" is a fact
 * and not the index's own weekly noise.
 *
 * THERE IS NO CEILING AND NO LEDGER HERE, exactly as in `seo-rank.ts` and
 * `seo-competitors.ts`: the per-tenant ceiling is
 * `workspaces.operator_daily_cost_cap_usd` and the ledger is
 * `operator_runs.cost_usd`, metered through `addRunCostWithinBudget`.
 *
 * NOTHING HERE COMPOSES A SENTENCE, and nothing here decides whether a change
 * may be stated. That decision is the cadence rule and it lives with the
 * runner: this module's whole job is that a figure an owner reads came out of
 * a SELECT rather than out of a value a function returned.
 */

export interface BacklinkSnapshotInput {
  /** As the vendor echoed it, normalised by the caller. */
  target: string;
  /** Counted by the provider's crawler. Never null on a stored row: the
   *  adapter fails closed rather than call a missing count zero. */
  referringDomains: number;
  backlinks: number;
  /** Nullable, and null means "the reply did not say" — never zero. */
  referringMainDomains: number | null;
  brokenBacklinks: number | null;
  referringPages: number | null;
  /** `YYYY-MM-DD`, or null when the vendor's timestamp did not parse. */
  firstSeen: string | null;
}

export interface BacklinkSnapshotRow extends BacklinkSnapshotInput {
  /** The day WE asked. The reply carries no date of its own — MEASURED
   *  2026-08-18 — so this is the only date a claim built on it may print. */
  takenOn: string;
  readAt: string;
}

interface RawSnapshot {
  target: string;
  taken_on: string;
  referring_domains: number | null;
  referring_main_domains: number | null;
  backlinks: number | null;
  broken_backlinks: number | null;
  referring_pages: number | null;
  first_seen: string | null;
  read_at: string;
}

const COLUMNS =
  `target, taken_on::text AS taken_on, referring_domains, referring_main_domains, ` +
  `backlinks, broken_backlinks, referring_pages, first_seen::text AS first_seen, ` +
  `read_at::text AS read_at`;

/**
 * A row whose headline counts are NULL cannot be read back as a profile — the
 * writer refuses to create one, so this is a corrupt-row guard rather than a
 * live path. It returns null instead of coercing, for the same reason the
 * column has no default: a zero here would tell an owner nobody links to them.
 */
const shape = (row: RawSnapshot): BacklinkSnapshotRow | null => {
  if (typeof row.referring_domains !== 'number' || typeof row.backlinks !== 'number') return null;
  return {
    target: row.target,
    takenOn: row.taken_on,
    referringDomains: row.referring_domains,
    backlinks: row.backlinks,
    referringMainDomains: row.referring_main_domains,
    brokenBacklinks: row.broken_backlinks,
    referringPages: row.referring_pages,
    firstSeen: row.first_seen,
    readAt: row.read_at,
  };
};

/**
 * One pull, one row. Idempotent on (workspace, run date) so a re-attempt of the
 * same run overwrites rather than duplicating — the pull is priced per request,
 * so a second attempt that reaches here has already paid for a fresher answer
 * than the one it is replacing.
 */
export async function recordBacklinkSnapshot(
  db: PgDriver,
  workspaceId: string,
  takenOn: string,
  input: BacklinkSnapshotInput,
): Promise<void> {
  await db.exec(
    `INSERT INTO seo_backlink_snapshots
       (workspace_id, taken_on, target, referring_domains, referring_main_domains,
        backlinks, broken_backlinks, referring_pages, first_seen)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (workspace_id, taken_on) DO UPDATE SET
       target = EXCLUDED.target,
       referring_domains = EXCLUDED.referring_domains,
       referring_main_domains = EXCLUDED.referring_main_domains,
       backlinks = EXCLUDED.backlinks,
       broken_backlinks = EXCLUDED.broken_backlinks,
       referring_pages = EXCLUDED.referring_pages,
       first_seen = EXCLUDED.first_seen,
       read_at = now()`,
    [
      workspaceId,
      takenOn,
      input.target,
      input.referringDomains,
      input.referringMainDomains,
      input.backlinks,
      input.brokenBacklinks,
      input.referringPages,
      input.firstSeen,
    ],
  );
}

/** The newest pull, or null when this site has never been looked at. */
export async function latestBacklinkSnapshot(
  db: PgDriver,
  workspaceId: string,
): Promise<BacklinkSnapshotRow | null> {
  const rows = await db.query<RawSnapshot>(
    `SELECT ${COLUMNS} FROM seo_backlink_snapshots
      WHERE workspace_id = $1 ORDER BY taken_on DESC LIMIT 1`,
    [workspaceId],
  );
  return rows[0] ? shape(rows[0]) : null;
}

/**
 * The newest pull STRICTLY BEFORE a given day — what a fresh pull is compared
 * against. Separate from `latestBacklinkSnapshot` because after today's row is
 * written that function returns today's, and comparing a row with itself is
 * how a seam reports "no change" about a measurement it never made.
 */
export async function previousBacklinkSnapshot(
  db: PgDriver,
  workspaceId: string,
  before: string,
): Promise<BacklinkSnapshotRow | null> {
  const rows = await db.query<RawSnapshot>(
    `SELECT ${COLUMNS} FROM seo_backlink_snapshots
      WHERE workspace_id = $1 AND taken_on < $2 ORDER BY taken_on DESC LIMIT 1`,
    [workspaceId, before],
  );
  return rows[0] ? shape(rows[0]) : null;
}
