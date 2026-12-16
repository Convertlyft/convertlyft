import { windowArgs, windowFilters, type AnalyticsWindow } from './analytics';
import type { PgDriver } from './driver';
import { SET_ASIDE_OWNERS, type ErrorOwner } from './error-owner';

/**
 * CVL-69 / S6 — the Errors section's read queries, on the STORED columns
 * (Errors room Task 7: plan correction C11, Ruling R9).
 *
 * Why this still reads events_v2 and not only `issue_groups`: issue_groups is a
 * running all-time tally keyed by (workspace, fingerprint). It carries no
 * occurred_at, no utm_source and no utm_campaign, so a section built on it
 * would accept the shipped filter bar's date / source / campaign params and
 * silently ignore all three — precisely the no-op PRD A1 / panel-v2 H4 forbid.
 * The EVENTS carry every dimension, so every figure is counted from them.
 *
 * What is gone is the REGROUP. Ingest stamps every error event with its
 * group's fingerprint (`events_v2.issue_fingerprint`), so an event joins its
 * group on that column and nothing is re-derived here. The SQL transliteration
 * of the v1 fingerprint this file used to carry stopped agreeing with ingest
 * the day ingest v2 landed — every regrouped issue matched no stored row.
 *
 * "Issues" mean the site's problems, the same way for every caller:
 *  - a set-aside group — owner ours / browser / network, or status `ignored`
 *    (the classifier's or an owner's rule) — is not an issue;
 *  - an own visit is stamped 'own:' || fingerprint (Ruling R1), joins no
 *    group, and never counts;
 *  - a merged group counts into the group it was merged into, one hop, as
 *    ingest counts it (error-ingest.ts `upsertErrorIssue`), and is not listed;
 *  - all three kinds count — exception, resource, request (one room, Q13).
 * Resolved-ness is the lifecycle `status`, not the legacy `resolved` flag.
 */

/** How recent an issue must be to wear the drawn "New" chip. */
export const NEW_ISSUE_WINDOW_MS = 7 * 86_400_000;

/**
 * Owner decision Q6-A (MCP/API backlog 56): the owners whose errors still break the site but whose
 * fix is not in the site's own code — the platform it runs on, or an app the owner added. Readers
 * list them in their own section after the site's own errors. `unknown` is not here: nobody has
 * placed it, so it stays with the site's own. Grouping only — the classifier decides the owner.
 */
export const NOT_YOURS_OWNERS: readonly ErrorOwner[] = ['platform', 'apps'];
export const isNotYoursToFix = (owner: string): boolean => (NOT_YOURS_OWNERS as readonly string[]).includes(owner);

/** The one sentence every reader puts beside that section. */
export const NOT_YOURS_NOTE =
  'These errors come from the platform the site runs on or an app added to it. They still break pages for ' +
  'people, but the fix is not in your own code: report them to the platform or to the app’s maker.';

/** Frames kept per issue for the stack detail — a runaway recursion can ship
 *  hundreds and nobody reads past the top of the stack. */
const MAX_FRAMES = 30;

export interface IssueGroupSummary {
  fingerprint: string;
  /** As stored by the ingest; no humanizer this epic (PRD "Errors (A5)"). */
  title: string;
  culprit: string | null;
  level: string | null;
  /** The path the issue fires on most; null when no event carried one. */
  path: string | null;
  /** Distinct paths in range — >1 is the drawn "site-wide". */
  path_count: number;
  /** Distinct visitors who hit it in range. */
  people: number;
  events: number;
  /** The group's all-time first sighting. */
  first_seen: string;
  last_seen: string;
  /** The lifecycle status is `resolved`. */
  resolved: boolean;
  /** The stored owner (`error-owner.ts`), read as stored. */
  owner: ErrorOwner;
  /** Minified frames of the most recent occurrence, for symbolication. */
  frames: Array<Record<string, unknown>>;
  /** Release tag of that occurrence — the source-map lookup key. */
  release: string | null;
}

const OCC = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

const SET_ASIDE = SET_ASIDE_OWNERS.map((owner) => `'${owner}'`).join(', ');

/** The in-scope events of the workspace's issues, each carrying the issue it
 *  counts into (`i` — the merge target when there is one). $1 = workspace,
 *  $2..$6 = the window/filter args. */
const SCOPED_CTE = `scoped AS (
       SELECT i.fingerprint, i.kind, i.status, i.first_seen,
              e.visitor_id, e.session_id, e.path, e.occurred_at, e.event_id, e.properties
       FROM events_v2 e
       JOIN issue_groups g ON g.workspace_id = e.workspace_id AND g.fingerprint = e.issue_fingerprint
       LEFT JOIN issue_groups t ON t.workspace_id = g.workspace_id AND t.fingerprint = g.merged_into
       JOIN issue_groups i ON i.workspace_id = g.workspace_id
                          AND i.fingerprint = coalesce(t.fingerprint, g.fingerprint)
       WHERE e.workspace_id = $1
         AND i.owner NOT IN (${SET_ASIDE})
         AND i.status <> 'ignored'
         ${windowFilters('e', 2)}
     )`;

type RawIssueRow = Omit<IssueGroupSummary, 'frames'> & { frames: unknown };

/**
 * Grouped issues for the range, worst first.
 *
 * Every figure — people, events, paths, last seen — is drawn from the scoped
 * events, so narrowing the date range or a campaign narrows the list. The
 * title, culprit, all-time first sighting and status come from the issue's
 * own row.
 */
export async function issueGroups(
  db: PgDriver,
  workspaceId: string,
  opts: AnalyticsWindow,
  limit = 50,
): Promise<IssueGroupSummary[]> {
  const rows = await db.query<RawIssueRow>(
    `WITH ${SCOPED_CTE}
     SELECT i.fingerprint, i.title, i.culprit,
            (array_agg(s.properties->>'level' ORDER BY s.occurred_at DESC, s.event_id DESC))[1] AS level,
            mode() WITHIN GROUP (ORDER BY s.path) AS path,
            COUNT(DISTINCT s.path)::int AS path_count,
            COUNT(DISTINCT s.visitor_id)::int AS people,
            COUNT(*)::int AS events,
            ${OCC('i.first_seen')} AS first_seen,
            ${OCC('MAX(s.occurred_at)')} AS last_seen,
            i.status = 'resolved' AS resolved,
            i.owner,
            (array_agg(s.properties->'exception'->'frames' ORDER BY s.occurred_at DESC, s.event_id DESC))[1] AS frames,
            (array_agg(s.properties->>'release' ORDER BY s.occurred_at DESC, s.event_id DESC))[1] AS release
     FROM scoped s
     JOIN issue_groups i ON i.workspace_id = $1 AND i.fingerprint = s.fingerprint
     GROUP BY i.workspace_id, i.fingerprint
     ORDER BY people DESC, events DESC, last_seen DESC, i.fingerprint
     LIMIT ${limit}`,
    [workspaceId, ...windowArgs(opts)],
  );
  return rows.map((row) => ({
    ...row,
    frames: Array.isArray(row.frames) ? (row.frames as Array<Record<string, unknown>>).slice(0, MAX_FRAMES) : [],
  }));
}

export interface IssueTallies {
  /** Unresolved issues in range. */
  open_issues: number;
  /** Of those, the ones first seen inside NEW_ISSUE_WINDOW_MS. */
  new_issues: number;
  /** DISTINCT people who hit at least one unresolved issue. */
  people_affected: number;
  /** The biggest single unresolved issue's people — always <= people_affected,
   *  so the drawn "N of M from one issue" states a real subset. */
  top_issue_people: number;
}

/**
 * The Errors section's four tiles.
 *
 * They are computed over the FULL issue set, never over `issueGroups`'
 * returned array: that array is capped for RENDERING, so a workspace with more
 * issues than the cap would freeze "Open issues" at the cap and understate
 * "People affected" — and resolved rows holding cap slots would deflate both
 * further.
 *
 * "People affected" is a COUNT of PEOPLE, not a sum of per-issue people: one
 * person hitting three issues is one person. A sum can exceed the Overview's
 * Visitors tile for the same range, which is a number the product cannot
 * defend, and it makes the drawn "N of M from one issue" sub-line assert a
 * subset relation a sum does not support.
 *
 * "New" is the same test the composer draws the chip with — now minus the
 * first sighting (to the second it is printed at) within NEW_ISSUE_WINDOW_MS.
 */
export async function issueTallies(
  db: PgDriver,
  workspaceId: string,
  opts: AnalyticsWindow,
  nowMs: number,
): Promise<IssueTallies> {
  const rows = await db.query<IssueTallies>(
    `WITH ${SCOPED_CTE},
     unresolved AS (SELECT * FROM scoped WHERE status <> 'resolved'),
     per AS (SELECT fingerprint, first_seen, COUNT(DISTINCT visitor_id)::int AS people
             FROM unresolved GROUP BY fingerprint, first_seen)
     SELECT (SELECT COUNT(*)::int FROM per) AS open_issues,
            (SELECT COUNT(*)::int FROM per
              WHERE date_trunc('second', first_seen) >= $7::timestamptz) AS new_issues,
            (SELECT COUNT(DISTINCT visitor_id)::int FROM unresolved) AS people_affected,
            (SELECT COALESCE(MAX(people), 0)::int FROM per) AS top_issue_people`,
    [workspaceId, ...windowArgs(opts), new Date(nowMs - NEW_ISSUE_WINDOW_MS).toISOString()],
  );
  return rows[0]!;
}

/**
 * In-scope exception events of an issue that carry NO session (the
 * secret-key server path). They are real errors, but crash-free% is drawn from
 * ERRORED SESSIONS and can never see them — so a range holding only these
 * would rate 100% crash-free while the issues table below it lists the error.
 * S4 fixed exactly this fabrication on the KPI header by choosing the tile from
 * the population the rate is drawn from; the Errors section's fixed tile has to
 * name the gap instead, and this count is what lets it. Only events of issues
 * the table can list count: a set-aside error or an own visit is not one.
 */
export async function sessionlessErrorCount(
  db: PgDriver,
  workspaceId: string,
  opts: AnalyticsWindow,
): Promise<number> {
  const rows = await db.query<{ n: number }>(
    `WITH ${SCOPED_CTE}
     SELECT COUNT(*)::int AS n FROM scoped s
     WHERE s.kind = 'exception' AND s.session_id IS NULL`,
    [workspaceId, ...windowArgs(opts)],
  );
  return rows[0]!.n;
}

/**
 * Does THIS workspace have an issue with this fingerprint?
 *
 * The action board's status write needs it (CVL-79 / T4): a board row for an
 * error is addressed by fingerprint, and without this check a fingerprint
 * copied from another tenant would mint a board row about an issue the
 * workspace does not have. Scoped by workspace, so the answer for a
 * neighbour's fingerprint is a plain no.
 */
export async function issueExists(
  db: PgDriver,
  workspaceId: string,
  fingerprint: string,
): Promise<boolean> {
  const rows = await db.query<{ one: number }>(
    'SELECT 1 AS one FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2',
    [workspaceId, fingerprint],
  );
  return rows.length === 1;
}

/**
 * Resolve or reopen an issue (PRD story 25) through the lifecycle `status`
 * every reader reads (Ruling R9), with the legacy `resolved` flag kept in step
 * for the readers not yet moved off it. Only a real change moves the status:
 * resolving a resolved issue keeps its `resolved_at`, and reopening touches
 * only an issue that IS resolved — the action board calls this with `false` on
 * every rung change, and that must never knock an escalating or set-aside
 * issue back to open. A reopened issue is `new` within NEW_ISSUE_WINDOW_MS of
 * its first sighting, `ongoing` after.
 *
 * A set-aside issue (status `ignored`) is never resolved: that would clear the
 * set-aside, and its next event would bring it back as "came back" — straight
 * into needsYou. Asked to, this writes nothing and returns false, as it does
 * when the workspace has no such issue — a fingerprint from another tenant is
 * a miss, never a cross-tenant write.
 */
export async function setIssueResolved(
  db: PgDriver,
  workspaceId: string,
  fingerprint: string,
  resolved: boolean,
): Promise<boolean> {
  const rows = await db.query<{ fingerprint: string }>(
    `UPDATE issue_groups SET
       resolved    = $3::boolean,
       status      = CASE WHEN $3::boolean = (status = 'resolved') THEN status
                          WHEN $3::boolean THEN 'resolved'
                          WHEN first_seen >= now() - $4::interval THEN 'new'
                          ELSE 'ongoing' END,
       substatus   = CASE WHEN $3::boolean = (status = 'resolved') THEN substatus ELSE NULL END,
       resolved_at = CASE WHEN $3::boolean = (status = 'resolved') THEN resolved_at
                          WHEN $3::boolean THEN now()
                          ELSE NULL END
     WHERE workspace_id = $1 AND fingerprint = $2
       AND NOT ($3::boolean AND status = 'ignored')
     RETURNING fingerprint`,
    [workspaceId, fingerprint, resolved, `${NEW_ISSUE_WINDOW_MS} milliseconds`],
  );
  return rows.length === 1;
}
