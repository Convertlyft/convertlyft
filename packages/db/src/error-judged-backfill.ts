/**
 * CVL-779 item 2 (owner decision 30 Oct, CVL-620): the grades our team gave Jev before 0562 also set their issues'
 * labels, as a grade does from 0562 on (staging/api/_lib/admin-judgements-store.mjs setTruth): owner = the truth,
 * owner_source and owner_reason 'judged'. The latest Jev grade of an issue wins. A site owner's own answer
 * (owner_source 'owner') is never overwritten. Run per workspace by scripts/errors-backfill.ts --judged: a dry run by
 * default; --apply is a prod write, only with the owner's OK and only 02:00–04:00 UTC.
 */
import type { PgDriver } from './driver';

export interface JudgedOutcome {
  /** Issues with at least one graded Jev prediction. */
  graded: number;
  /** Labels this run sets (or would set, in a dry run). */
  change: number;
  /** Already judged with that owner. */
  same: number;
  /** The site owner answered: left as they said. */
  kept_owner_answer: number;
  /** Graded, but the issue no longer exists. */
  gone: number;
}

const LATEST = `latest as (select distinct on (fingerprint) fingerprint, truth
    from error_owner_predictions
   where workspace_id = $1 and source = 'jev' and truth is not null
   order by fingerprint, truth_at desc nulls last, predicted_at desc)`;

export async function applyJudgedGrades(driver: PgDriver, workspaceId: string, apply: boolean): Promise<JudgedOutcome> {
  return driver.transaction(async (tx) => {
    const [c] = await tx.query<JudgedOutcome>(
      `with ${LATEST}
       select count(*)::int as graded,
              count(*) filter (where g.fingerprint is not null and g.owner_source <> 'owner'
                                 and not (g.owner_source = 'judged' and g.owner = l.truth))::int as change,
              count(*) filter (where g.owner_source = 'judged' and g.owner = l.truth)::int as same,
              count(*) filter (where g.owner_source = 'owner')::int as kept_owner_answer,
              count(*) filter (where g.fingerprint is null)::int as gone
         from latest l left join issue_groups g on g.workspace_id = $1 and g.fingerprint = l.fingerprint`,
      [workspaceId],
    );
    if (apply) {
      // Review of #2198 (LOW): each label changed leaves its exact before in an issue_activity owner row (the system's),
      // in this same transaction, so undoJudgedGrades can put it back and the issue's timeline says why it moved.
      await tx.exec(
        `with ${LATEST},
         was as (select g.fingerprint, g.owner, g.owner_source, g.owner_reason, l.truth
                   from issue_groups g join latest l on g.workspace_id = $1 and g.fingerprint = l.fingerprint
                  where g.owner_source <> 'owner' and not (g.owner_source = 'judged' and g.owner = l.truth)
                  for update of g),
         moved as (update issue_groups g set owner = w.truth, owner_source = 'judged', owner_reason = 'judged'
                     from was w where g.workspace_id = $1 and g.fingerprint = w.fingerprint
                   returning w.fingerprint, w.owner, w.owner_source, w.owner_reason, w.truth)
         insert into issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
         select $1, m.fingerprint, now(), 'system', 'owner', m.owner, m.truth,
                jsonb_build_object('judged', true, 'from_source', m.owner_source, 'from_reason', m.owner_reason)
           from moved m`,
        [workspaceId],
      );
    }
    return c!;
  });
}

/**
 * The exact undo of applyJudgedGrades (review of #2198; scripts/errors-backfill.ts --judged --undo): every label the
 * backfill set that still stands (still 'judged', and its latest owner activity is the backfill's own row, to that owner)
 * gets its old owner, source and reason back, with an owner activity row saying so. A label a person changed since, or
 * one a grade set (setTruth, audited in admin_audit) — before the backfill or after it, even to the same owner — is
 * left alone. A dry run (`apply` false) counts and writes nothing.
 */
export async function undoJudgedGrades(driver: PgDriver, workspaceId: string, apply: boolean): Promise<{ backfilled: number; undone: number }> {
  return driver.transaction(async (tx) => {
    const standing = `select g.fingerprint, a.from_value, a.detail->>'from_source' as from_source, a.detail->>'from_reason' as from_reason, g.owner
        from issue_groups g join issue_activity a on a.workspace_id = g.workspace_id and a.fingerprint = g.fingerprint
       where g.workspace_id = $1 and g.owner_source = 'judged' and a.kind = 'owner' and a.actor = 'system'
         and (a.detail->>'judged')::boolean is true and a.to_value = g.owner
         and not exists (select 1 from issue_activity b where b.workspace_id = a.workspace_id and b.fingerprint = a.fingerprint
                           and b.kind = 'owner' and b.at > a.at)
         -- Review of #2198 (Bugs Lead): a grade given after the backfill is the admin's own label now, even to the same
         -- owner (setTruth writes no activity row, only admin_audit), so the undo leaves it.
         and not exists (select 1 from error_owner_predictions p where p.workspace_id = g.workspace_id
                           and p.fingerprint = g.fingerprint and p.source = 'jev' and p.truth_at > a.at)`;
    const [c] = await tx.query<{ n: number }>(`select count(*)::int as n from (${standing}) s`, [workspaceId]);
    let undone = 0;
    if (apply) {
      const rows = await tx.query<{ fingerprint: string }>(
        `with s as (${standing}),
         back as (update issue_groups g set owner = s.from_value, owner_source = s.from_source, owner_reason = s.from_reason
                    from s where g.workspace_id = $1 and g.fingerprint = s.fingerprint
                  returning s.fingerprint, s.owner, s.from_value)
         insert into issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
         select $1, b.fingerprint, now(), 'system', 'owner', b.owner, b.from_value, jsonb_build_object('judged_undone', true)
           from back b
         returning fingerprint`,
        [workspaceId],
      );
      undone = rows.length;
    }
    return { backfilled: c!.n, undone };
  });
}
