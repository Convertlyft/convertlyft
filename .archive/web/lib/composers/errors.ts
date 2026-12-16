import { getDb, NEW_ISSUE_WINDOW_MS, type IssueGroupSummary, type KpiTotals } from '@convertlyft/db';
import { issueFixInstruction } from '../fix-instructions';
import { round4 } from '../funnel-core';
import type { ReportScope } from '../report-scope';
import { asComparisonRefusal } from '../../../../apps/web/kpi-sql.mjs';
import {
  markUnsymbolicated,
  noMapReason,
  symbolicateException,
  NO_RELEASE_REASON,
  type MinFrame,
  type SymFrame,
} from '@convertlyft/db';

/**
 * CVL-182 — the Errors report, composed once for both doors.
 *
 * WHY THIS MOVED. The shaping below was inline in `GET /api/reports/errors`
 * while that route was the only caller. `cvl_issue_detail` is the second, and
 * CVL-181's law is that the two doors read one implementation — a tool that
 * repeated the crash-free arithmetic, the `site_wide` rule, the status
 * derivation and the symbolication would make parity a coincidence rather than
 * a structure, and the two would agree until somebody edited one of them.
 *
 * Nothing here changed on the way across. This is a move, and the route's own
 * suites (`47`, `56`, `31`, `201`) are what say so.
 *
 * NO `Request`, NO `Response`, NO AUTHORIZATION — same rule as the KPI and
 * funnels composers. The scope arrives already resolved from whichever
 * credential the caller authenticated, which is what makes it safe that this
 * takes no `workspace_id` argument: there is nothing here to point at another
 * tenant with.
 */

export type IssueStatus = 'new' | 'open' | 'resolved';
export type CrashFreeState = 'ok' | 'unmeasurable' | 'no_sessions';

/**
 * Crash-free% is `kpiTotals`, the SAME function and therefore the same
 * population as the KPI tile: 100% - (sessions with >=1 error / sessions). Two
 * implementations of one rate is how the Overview and this section end up
 * disagreeing about whether the site is healthy.
 */
function crashFreeRate(totals: KpiTotals): number | null {
  if (totals.sessions === 0) return null;
  return round4(1 - totals.errored_sessions / totals.sessions);
}

function issueStatus(issue: IssueGroupSummary, nowMs: number): IssueStatus {
  if (issue.resolved) return 'resolved';
  return nowMs - Date.parse(issue.first_seen) <= NEW_ISSUE_WINDOW_MS ? 'new' : 'open';
}

/**
 * Resolve the issue's newest stack against the source map uploaded for its
 * release. Frames with no map, and every frame of a release that never
 * uploaded one, pass through unchanged.
 *
 * CVL-156 S6: a frame that stays minified names its own cause. No release
 * means no map can even be looked up, which is a different thing to tell a
 * developer than "we looked and your release has no map".
 */
async function symbolicate(workspaceId: string, issue: IssueGroupSummary): Promise<SymFrame[]> {
  const frames = issue.frames as MinFrame[];
  if (frames.length === 0) return frames;
  if (!issue.release) return markUnsymbolicated(frames, NO_RELEASE_REASON);
  const db = await getDb();
  return symbolicateException(
    frames,
    // Task 17's cross-request map cache is keyed by this, not just the file
    // [removed when published: a note that named a real site or a private business detail]
    // releases of the same workspace) must never read each other's map.
    `${workspaceId}:${issue.release}`,
    (file) => db.getSourceMap(workspaceId, issue.release!, file),
    noMapReason(issue.release),
  );
}

export interface ComposedIssue {
  fingerprint: string;
  title: string;
  culprit: string | null;
  level: string;
  path: string;
  site_wide: boolean;
  people: number;
  events: number;
  first_seen: string;
  last_seen: string;
  resolved: boolean;
  status: IssueStatus;
  release: string | null;
  frames: SymFrame[];
  fix_instruction: string;
}

export interface ErrorsReport {
  window: ReportScope['window'];
  filters: ReportScope['filters'];
  crash_free: {
    state: CrashFreeState;
    rate: number | null;
    previous_rate: number | null;
    sessions: number;
    errored_sessions: number;
    sessionless_error_events: number;
  };
  totals: Awaited<ReturnType<Awaited<ReturnType<typeof getDb>>['issueTallies']>>;
  issues: ComposedIssue[];
}

type Db = Awaited<ReturnType<typeof getDb>>;

export async function composeErrors(db: Db, scope: ReportScope): Promise<ErrorsReport> {
  const nowMs = Date.parse(scope.window.to);
  const [totals, sessionlessErrors, groups, tallies] = await Promise.all([
    db.kpiTotals(scope.workspaceId, scope.purchaseStageId, scope.opts),
    db.sessionlessErrorCount(scope.workspaceId, scope.opts),
    db.issueGroups(scope.workspaceId, scope.opts),
    // Over the FULL grouped set — `groups` is capped for rendering, so tiles
    // derived from it freeze at the cap on a workspace with more issues.
    db.issueTallies(scope.workspaceId, scope.opts, nowMs),
  ]);
  const previousTotals = scope.previousOpts
    // CVL-582 S17c GATE 8: a comparison window over an archived month says so (ARCHIVE.comparison).
    ? await db.kpiTotals(scope.workspaceId, scope.purchaseStageId, scope.previousOpts).catch(asComparisonRefusal)
    : null;

  const rate = crashFreeRate(totals);
  const state: CrashFreeState =
    totals.sessions === 0 ? 'no_sessions' : rate === 1 && sessionlessErrors > 0 ? 'unmeasurable' : 'ok';

  const issues = await Promise.all(
    groups.map(async (issue) => {
      const row = {
        fingerprint: issue.fingerprint,
        title: issue.title,
        culprit: issue.culprit,
        level: issue.level,
        // >1 path in range is the draft's "site-wide"; the view decides the word.
        path: issue.path,
        site_wide: issue.path_count > 1,
        people: issue.people,
        events: issue.events,
        first_seen: issue.first_seen,
        last_seen: issue.last_seen,
        resolved: issue.resolved,
        status: issueStatus(issue, nowMs),
        release: issue.release,
        // SYMBOLICATED frames, deliberately: the instruction hands a builder
        // the original file and line where a map resolved one, and says the
        // file is a build artefact where none did. Pointing somebody at
        // `app.js:1` as if it were their source is worse than saying nothing.
        frames: await symbolicate(scope.workspaceId, issue),
      };
      // No template variant: a stack trace reads the same on a shop and on a
      // service site, and forking the wording to look thorough would be
      // decoration (see lib/fix-instructions).
      return { ...row, fix_instruction: issueFixInstruction(row) };
    }),
  );

  return {
    window: scope.window,
    filters: scope.filters,
    crash_free: {
      state,
      rate,
      previous_rate: previousTotals ? crashFreeRate(previousTotals) : null,
      sessions: totals.sessions,
      errored_sessions: totals.errored_sessions,
      sessionless_error_events: sessionlessErrors,
    },
    totals: tallies,
    issues,
  } as ErrorsReport;
}
