import { computeDigest } from './digest-detectors';
import type { PgDriver } from './driver';

/**
 * The handle `storeDigest` and `digestsInRange` need — a query and an exec, and
 * nothing else.
 *
 * Narrowed for the same reason `AlertStore` is (see alerts.ts): the alerts
 * feature reaches these two from `apps/connect-server`, whose driver has no
 * `close()` because it does not own the pool. A full `PgDriver` still satisfies
 * this, so the cron and every other caller are unaffected.
 */
export interface DigestRowStore {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
}
import type { DigestFinding, DigestJobOptions, DigestResult, DigestWatched } from './digest';

/**
 * CVL-74 / S11 — the `digests` table and the daily job that fills it.
 *
 * The write is an UPSERT on (workspace_id, digest_date) and never an insert:
 * a retry after a half-finished night, or an intra-day recompute, REPLACES the
 * morning's row (panel M6). One workspace can never hold two briefings for one
 * day, so the panel never has to choose between them.
 */

/** A stored digest, as the read API and the panel consume it. */
export interface StoredDigest {
  digest_date: string;
  /** The job's own "as of" — the freshness stamp under the briefing header. */
  computed_at: string;
  findings: DigestFinding[];
  watched: DigestWatched;
}

const AS_OF = `to_char(computed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export async function storeDigest(db: DigestRowStore, result: DigestResult): Promise<void> {
  await db.exec(
    `INSERT INTO digests (workspace_id, digest_date, computed_at, findings, watched)
     VALUES ($1, $2::date, $3::timestamptz, $4::jsonb, $5::jsonb)
     ON CONFLICT (workspace_id, digest_date) DO UPDATE SET
       computed_at = EXCLUDED.computed_at,
       findings    = EXCLUDED.findings,
       watched     = EXCLUDED.watched`,
    [
      result.workspace_id,
      result.digest_date,
      result.computed_at,
      JSON.stringify(result.findings),
      JSON.stringify(result.watched),
    ],
  );
}

export async function computeAndStoreDigest(
  db: PgDriver,
  workspaceId: string,
  opts: DigestJobOptions,
): Promise<DigestResult> {
  const result = await computeDigest(db, workspaceId, opts);
  await storeDigest(db, result);
  return result;
}

/** The newest digest a workspace has, or null before its first job run. */
export async function latestDigest(
  db: PgDriver,
  workspaceId: string,
): Promise<StoredDigest | null> {
  const rows = await db.query<StoredDigest>(
    `SELECT to_char(digest_date, 'YYYY-MM-DD') AS digest_date,
            ${AS_OF} AS computed_at,
            findings, watched
     FROM digests
     WHERE workspace_id = $1
     ORDER BY digest_date DESC
     LIMIT 1`,
    [workspaceId],
  );
  return rows[0] ?? null;
}

/**
 * Every stored digest whose day falls in [from, to], oldest first — the weekly
 * rollup edition's whole input (CVL-76 / T1).
 *
 * DAYS THAT WERE ACTUALLY READ, not a seven-slot array: a workspace created on
 * Thursday has four rows, and the rollup says "we read 4 days" rather than
 * padding three empty ones into the week and implying we watched them.
 */
export async function digestsInRange(
  db: DigestRowStore,
  workspaceId: string,
  from: string,
  to: string,
): Promise<StoredDigest[]> {
  return db.query<StoredDigest>(
    `SELECT to_char(digest_date, 'YYYY-MM-DD') AS digest_date,
            ${AS_OF} AS computed_at,
            findings, watched
     FROM digests
     WHERE workspace_id = $1 AND digest_date >= $2::date AND digest_date <= $3::date
     ORDER BY digest_date ASC`,
    [workspaceId, from, to],
  );
}

/**
 * CVL-863: whether a run may store a digest without a check that failed. A run by hand (no CVL_JOB_ATTEMPT) or
 * run-job's second attempt may; attempt 1 fails the site as before, so the retry computes again.
 */
export const allowPartialFor = (attempt: string | undefined): boolean => !attempt || Number(attempt) >= 2;

/**
 * CVL-863: the sites the mail step leaves alone on a run that will be retried. On attempt 1 a failed site has no
 * digest row yet. Checking its alerts then would record every rule as "no briefing for this day", and the retry could
 * judge none of them, because a rule is checked once per day. So attempt 1 holds that site's alerts and mail for the
 * retry. The last attempt and a run by hand hold nothing, as before.
 */
export const mailHeldForRetry = (failed: readonly string[], allowPartial: boolean): string[] =>
  allowPartial ? [] : [...failed];

export interface DigestJobSummary {
  digest_date: string;
  workspaces: number;
  findings: number;
  /** Workspaces whose digest threw, by id — one bad tenant never costs the
   *  rest of the estate its morning. */
  failed: string[];
}

/**
 * The daily job: every workspace, one digest, one row each — or ONE workspace,
 * when `workspaceId` names it.
 *
 * It reads the 0016 rollup MV, which pg_cron refreshes hourly in production —
 * at the 06:00 UTC appointment the reported day has been complete for six
 * hours and refreshed five times, so the job never has to refresh anything
 * itself (and never blocks on a REFRESH holding the write path).
 *
 * THE SCOPE IS WHY `workspaceId` EXISTS (CVL-25 / M6). The selection was
 * unconditional, so repairing one customer's Tuesday recomputed EVERY
 * customer's Tuesday against today's data — a support action on one tenant
 * silently rewrote fifteen tenants' stored history. The mailing half was
 * already guarded against exactly this; the compute half was not. `--date=`
 * now requires `--workspace=` at the cron's boundary.
 */
export async function runDigestJob(
  db: PgDriver,
  opts: DigestJobOptions & { workspaceId?: string },
): Promise<DigestJobSummary> {
  // A non-uuid is compared as text and simply matches nothing (the rule
  // board.ts documents), rather than aborting the run with a cast error.
  const workspaces = await db.query<{ id: string }>(
    `SELECT id FROM workspaces
     WHERE $1::text IS NULL OR id::text = $1
     ORDER BY created_at ASC, ctid ASC`,
    [opts.workspaceId ?? null],
  );
  const summary: DigestJobSummary = {
    digest_date: '',
    workspaces: 0,
    findings: 0,
    failed: [],
  };
  for (const { id } of workspaces) {
    try {
      const result = await computeAndStoreDigest(db, id, opts);
      summary.digest_date = result.digest_date;
      summary.workspaces += 1;
      summary.findings += result.findings.length;
      // CVL-863: stored without some checks. The digest still goes out and says so, but the run is not a clean one:
      // the site stays in `failed`, so the job exits 1, and the log names what was left out and why.
      const missing = result.watched.not_checked ?? [];
      if (missing.length) {
        const why = missing.map((c) => `${c}: ${result.causes?.[c] ?? 'failed'}`).join('; ');
        console.error(`digest-cron: workspace ${id} stored without ${missing.join(', ')}: ${why}`);
        summary.failed.push(id);
      }
    } catch (cause) {
      // CVA-59: the run log must name why a workspace failed, not just which.
      console.error(`digest-cron: workspace ${id} failed: ${String(cause).slice(0, 300)}`);
      summary.failed.push(id);
    }
  }
  return summary;
}
