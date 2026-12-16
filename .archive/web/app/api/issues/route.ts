import { getDb, isNotYoursToFix, NOT_YOURS_NOTE } from '@convertlyft/db';
import { authErrorResponse, authenticateReader } from '../../../lib/auth';
import { countSetAsideIssues, listIssues } from '../../../../../packages/db/src/sessions-issues';

/**
 * GET /api/issues — the workspace's error issues, most-recent first
 * (docs/STORAGE.md slice 4). Curated read RPC; auth via the workspace secret
 * key (query) or the signed session cookie, same as the funnel report.
 *
 * THE SITE'S PROBLEMS, NOT EVERY STORED GROUP (Errors room, Ruling R9; Task 15
 * fix round 1). A set-aside group — Convertlyft's own code, a browser or its
 * extensions, the network, or status `ignored` — and a group merged into
 * another are left out, exactly as `cvl_issues_list` leaves them out, and
 * `set_aside` says how many were set aside so the list is never mistaken for
 * the whole. Own visits never reach `issue_groups` (Ruling R1). Each issue
 * carries the stored `kind`, `owner` and lifecycle `status`.
 *
 * Q6-A (backlog 56), as `cvl_issues_list`: the platform's and apps' groups are
 * listed after the site's own, in `not_yours_to_fix` with `not_yours_note`.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, 'issues:read');
  if (!auth.ok) return authErrorResponse(auth);
  const driver = (await getDb()).rawDriver();
  const [issues, setAside] = await Promise.all([
    listIssues(driver, auth.workspaceId, 50, { sitesProblemsOnly: true, notYoursLast: true }),
    countSetAsideIssues(driver, auth.workspaceId),
  ]);
  return Response.json({
    issues: issues.filter((i) => !isNotYoursToFix(i.owner)),
    set_aside: setAside,
    not_yours_to_fix: issues.filter((i) => isNotYoursToFix(i.owner)),
    not_yours_note: NOT_YOURS_NOTE,
  });
}
