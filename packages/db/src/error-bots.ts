/**
 * CVL-516 (owner 2026-10-31, decision B; CVL_ERRORS_HOME_VISIT, apps/web/rollup-flag.mjs): an error count that leaves
 * likely-bot visits out, as the Errors room does — for the counts outside apps/web (an error's page, cvl_issues_list,
 * the Monday report, the digest). Read per call, so each service's own env decides, flipped with the room. Off, both
 * strings are empty and every statement is the old one. An error with no visit row is kept, as in the room.
 * `startedFrom` bounds the visit join (the room bounds it a day before its window too).
 */
export function notBotVisit(e: string, opts: { startedFrom?: string } = {}): { join: string; where: string } {
  if (process.env.CVL_ERRORS_HOME_VISIT !== '1') return { join: '', where: '' };
  const bound = opts.startedFrom ? ` AND bs.started_at >= ${opts.startedFrom}` : '';
  return {
    join: ` LEFT JOIN sessions bs ON bs.workspace_id = ${e}.workspace_id AND bs.session_id = ${e}.session_id${bound}`,
    where: ' AND NOT coalesce(bs.likely_bot, false)',
  };
}

/**
 * Review of #1864 r2 and r3: a group EVERY one of whose stored occurrences (its merged-away groups' included) came from
 * likely-bot visits is not one the room lists, so a list of the site's errors leaves it out too. A group with no stored
 * occurrence at all stays. Off, three empty strings: the old statement. `$1` is the statement's workspace.
 * Linear in the site's groups (r3): each group's fingerprints are read ONCE per call (`fam`, joined by hash), and each
 * group's events are probed through the issue index, a person's first occurrence ending the probe.
 */
export function notBotOnlyGroups(g: string): { with: string; join: string; where: string } {
  if (process.env.CVL_ERRORS_HOME_VISIT !== '1') return { with: '', join: '', where: '' };
  const ofGroup = 'e.workspace_id = $1 AND e.issue_fingerprint = ANY (fam.fps) AND NOT e.is_internal';
  return {
    with: `WITH fam AS MATERIALIZED (SELECT coalesce(merged_into, fingerprint) AS parent, array_agg(fingerprint) AS fps
     FROM issue_groups WHERE workspace_id = $1 GROUP BY 1)
    `,
    join: ` LEFT JOIN fam ON fam.parent = ${g}.fingerprint`,
    where: ` AND (EXISTS (SELECT 1 FROM events_v2 e LEFT JOIN sessions bs ON bs.workspace_id = e.workspace_id AND bs.session_id = e.session_id
        WHERE ${ofGroup} AND NOT coalesce(bs.likely_bot, false))
      OR NOT EXISTS (SELECT 1 FROM events_v2 e WHERE ${ofGroup}))`,
  };
}

/**
 * The same rule as one group's boolean, for a handful of groups (error-notify.ts reads it for the rows a sweep claimed):
 * true when the group has stored occurrences and every one came from a likely-bot visit. Off, empty. With `since` (an SQL
 * time), only occurrences at or after it count: one change's episode, not the group's whole past (Orch ruling of #1897
 * review, 1 Nov), which also bounds the read to the (workspace_id, issue_fingerprint, occurred_at) cover.
 * ponytail: each call finds the group's merged-away groups by scan (no merged_into index); fine for a sweep's few
 * groups, use notBotOnlyGroups for a whole site's list.
 */
export function botOnlyGroupSql(g: string, since?: string): string {
  if (process.env.CVL_ERRORS_HOME_VISIT !== '1') return '';
  const ofGroup = `e.workspace_id = ${g}.workspace_id AND NOT e.is_internal AND e.issue_fingerprint IN (SELECT s.fingerprint FROM issue_groups s
        WHERE s.workspace_id = ${g}.workspace_id AND (s.fingerprint = ${g}.fingerprint OR s.merged_into = ${g}.fingerprint))${since ? ` AND e.occurred_at >= ${since}` : ''}`;
  return `(EXISTS (SELECT 1 FROM events_v2 e WHERE ${ofGroup})
      AND NOT EXISTS (SELECT 1 FROM events_v2 e LEFT JOIN sessions bs ON bs.workspace_id = e.workspace_id AND bs.session_id = e.session_id
        WHERE ${ofGroup} AND NOT coalesce(bs.likely_bot, false)))`;
}
