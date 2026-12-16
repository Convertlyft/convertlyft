/**
 * CVL-620 (2026-10-30) — the backfill step that hands the failed loads Jev placed back to the file check
 * (`scripts/errors-backfill.ts --files`). Measured 2026-10-30: 225 of 251 failed loads Jev placed on their host
 * answered 200 when fetched again; rule `otherHostFile` (error-owner.ts) keeps new ones from reaching Jev, and this
 * returns the ones it already placed.
 *
 * Which: an OPEN (`new`/`ongoing`/`escalating`/`regressed`), unmerged `resource` group that Jev placed
 * (`owner_source = 'jev'`) or no rule placed (`rule`/`no_match`), whose URL the check may fetch (`fileCheckable`:
 * http(s), no credentials, a host the guard does not refuse; review of #1814, finding 5 — any other would only wait).
 * Never one a person placed (`owner_source = 'owner'`) and never one the file check already decided. Each becomes
 * `unknown`/`resource_unconfirmed`, `owner_source = 'rule'`, at this rules version, with an `issue_activity` owner row
 * that keeps the placement it had (`from_source`, `from_reason`): the check gives Jev's owner back when it says missing
 * or never answers, since Jev never asks about it again (error-lifecycle-store.ts). The sweep's file check then
 * fetches it, a few a minute per host. Nothing is fetched here. `BATCH` groups per transaction, so live ingest never
 * waits on a whole workspace. A dry run only counts.
 */
import type { PgDriver } from './driver';
import { fileCheckable, OWNER_RULES_VERSION } from './error-owner';

const BATCH = 500;
const WHICH = `workspace_id = $1 AND kind = 'resource' AND merged_into IS NULL AND title ~* '^https?://'
  AND status IN ('new', 'ongoing', 'escalating', 'regressed')
  AND (owner_source = 'jev' OR (owner_source = 'rule' AND owner_reason = 'no_match'))`;

export interface RequeueOutcome {
  workspace_id: string;
  candidates: number;
  requeued: number;
}

export async function requeueFileLoads(driver: PgDriver, workspaceId: string, at: string, apply: boolean, batch = BATCH): Promise<RequeueOutcome> {
  const listed = await driver.query<{ fingerprint: string; title: string }>(
    `SELECT fingerprint, title FROM issue_groups WHERE ${WHICH} ORDER BY fingerprint`, [workspaceId]);
  const which = listed.filter((r) => fileCheckable(r.title)).map((r) => r.fingerprint);
  if (!apply) return { workspace_id: workspaceId, candidates: which.length, requeued: 0 };
  let requeued = 0;
  for (let i = 0; i < which.length; i += batch) {
    requeued += await driver.transaction(async (tx) => {
      const rows = await tx.query<{ fingerprint: string; was: string; was_source: string; was_reason: string | null }>(
        `UPDATE issue_groups g
            SET owner = 'unknown', owner_reason = 'resource_unconfirmed', owner_source = 'rule', rules_version = $2
           FROM (SELECT fingerprint, owner AS was, owner_source AS was_source, owner_reason AS was_reason FROM issue_groups
                  WHERE ${WHICH} AND fingerprint = ANY($3::text[]) FOR UPDATE) old
          WHERE g.workspace_id = $1 AND g.fingerprint = old.fingerprint
          RETURNING g.fingerprint, old.was, old.was_source, old.was_reason`,
        [workspaceId, OWNER_RULES_VERSION, which.slice(i, i + batch)],
      );
      for (const r of rows) {
        await tx.exec(
          `INSERT INTO issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
           VALUES ($1, $2, $3, 'system', 'owner', $4, 'unknown', $5)`,
          [workspaceId, r.fingerprint, at, r.was, JSON.stringify({ reason: 'resource_unconfirmed', requeued: 'files', from_source: r.was_source, from_reason: r.was_reason })],
        );
      }
      return rows.length;
    });
  }
  return { workspace_id: workspaceId, candidates: which.length, requeued };
}
