import { ensureScheduledRun, getDb, runDateFor } from '@convertlyft/db';
import {
  authErrorResponse,
  authorizeSessionWorkspace,
  bearerFromRequest,
} from '../../../../lib/auth';
import { resolvePrincipal } from '../../../../lib/principal';
import { assertSameOrigin } from '../../../../lib/same-origin';
import { pipedreamEnvironment } from '../../../../lib/pipedream';
import { scrubCredits } from '../../../../../../packages/db/src/pricing-v2-scrub';

/**
 * CVL-86 — POST /api/operator/run: the owner forces (or the scheduler
 * fires) a run. This route ONLY creates or attaches the operator_runs row
 * [removed when published: a note that named a real site or a private business detail]
 * NEVER executes request-scoped (panel v2, binding). A duplicate press or
 * duplicate cron fire attaches to the existing row by the substrate's
 * uniqueness — never a second row, never a second execution.
 *
 * EXACTLY TWO PRINCIPALS (PRD CVL-109):
 *   (a) the platform-owner session — a manual trigger, owner-only because a
 *       forced run spends the workspace's budget;
 *   (b) the SCHEDULER's credential — a PAT holding `operator:run`, bound to
 *       ONE workspace by its own row. It may only POST triggers for a tenant
 *       that already has an active schedule, cannot read status, and never
 *       falls back to the session path.
 *
 * THE WORKSPACE IS NOT A CALLER-SUPPLIED FIELD (owner decision, 2026-08-27).
 *
 * Principal (b) used to be one GLOBAL env bearer, `OPERATOR_SCHEDULER_TOKEN`,
 * followed by `workspace_id` read out of the request BODY. Authentication and
 * tenancy were decided by two different things and only one of them was a
 * secret: whatever held that env var could trigger a run for any tenant it
 * could name, and the only thing narrowing it was `tenant_schedules` — whose
 * contents grow with the estate rather than with anyone's intent. The
 * credential is now workspace-bound, so the tenancy comes off the token's own
 * row and a request that names a different workspace is REFUSED rather than
 * quietly served from the token's own. Silently ignoring an explicit
 * cross-tenant request is the failure mode where a scheduler fires B's run
 * every time it was asked for A's and nobody can tell.
 *
 * `OPERATOR_SCHEDULER_TOKEN` IS RETIRED rather than kept as a second accepted
 * principal, because a global credential has no workspace of its own — the
 * only way to keep it working is to let it name one, which is the defect being
 * removed. Measured before removing it: zero callers (`scripts/`, `.github/`)
 * and zero scheduled tenants, so this migrates a path with no live traffic.
 * `resolvePrincipal` supplies what an env var could not: per-tenant binding,
 * scope, expiry, individual revocation, timing-safe comparison, and an audit
 * identity that names the credential without holding it.
 *
 * CVL-257 — NO PRODUCTION CALLER for principal (a), and CVL-262 is the ticket
 * that answers it. Principal (a) — "a manual trigger" — has no control
 * anywhere: no file under `apps/web/app` fetches this path, so the owner who is
 * supposed to be able to force a run cannot.
 */

const RUN_TYPE_SHAPE = /^[a-z][a-z0-9_]{0,49}$/;

/** The scheduler may only fire a run the tenant's own schedule sanctions. */
async function scheduledWorkspace(
  db: Awaited<ReturnType<typeof getDb>> extends { rawDriver(): infer D } ? D : never,
  workspaceId: string,
  runType: string,
): Promise<{ timezone: string } | null> {
  const rows = await (db as { query: <T>(sql: string, params: unknown[]) => Promise<T[]> }).query<{
    iana_timezone: string;
  }>(`SELECT iana_timezone FROM tenant_schedules WHERE workspace_id = $1 AND run_type = $2`, [
    workspaceId,
    runType,
  ]);
  return rows[0] ? { timezone: rows[0].iana_timezone } : null;
}

export async function POST(req: Request): Promise<Response> {
  // CSRF FIRST, on every path. The machine branch below returns early, so
  // a guard placed after it would leave the state-changing path uncovered
  // — and the repo's CSRF walk (a substring check) could not see the gap.
  // It is a no-op for the cron, which sends neither Origin nor
  // Sec-Fetch-Site, and the line that actually holds for browsers.
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const body = (await req.json().catch(() => null)) as
    | { run_type?: unknown; workspace_id?: unknown }
    | null;
  const runType = body?.run_type;
  if (typeof runType !== 'string' || !RUN_TYPE_SHAPE.test(runType)) {
    return Response.json({ error: 'invalid_run_type' }, { status: 400 });
  }

  const db = (await getDb()).rawDriver();

  // (b) The scheduler principal. Checked FIRST and answered on its own
  // terms: a presented bearer never falls through to the session path,
  // so a stale token can never be silently upgraded by a cookie.
  if (bearerFromRequest(req) !== null) {
    const url = new URL(req.url);
    // One resolver, one refusal vocabulary. It checks the token, the
    // `operator:run` scope, that the creator is still an owner of the
    // workspace (a write scope demands it), and — because the caller may name
    // a workspace in the URL — that the named one is the token's.
    const principal = await resolvePrincipal(req, url, ['operator:run']);
    if (!principal.ok) {
      return Response.json(
        { error: principal.error, code: principal.code },
        { status: principal.status },
      );
    }
    // THE WORKSPACE COMES FROM THE CREDENTIAL. The body field survives only as
    // something to disagree with: a caller that still sends it and names
    // another tenant is refused with the same code `resolvePrincipal` uses for
    // the URL, so both doors answer alike. A caller that names its own
    // workspace, or names none, is served.
    const workspaceId = principal.workspaceId;
    const named = body?.workspace_id;
    if (typeof named === 'string' && named !== '' && named !== workspaceId) {
      return Response.json(
        {
          error: 'this credential cannot run the requested workspace',
          code: 'workspace_mismatch',
        },
        { status: 403 },
      );
    }
    const schedule = await scheduledWorkspace(db, workspaceId, runType);
    if (!schedule) {
      // No schedule = no sanction. The scheduler may not invent work.
      return Response.json({ error: 'no_active_schedule' }, { status: 403 });
    }
    const run = await ensureScheduledRun(
      db,
      workspaceId,
      runType,
      runDateFor(new Date().toISOString(), schedule.timezone),
    );
    return Response.json(
      { run_id: run.id, status: run.status, attached: run.attached },
      { status: 202 },
    );
  }

  // (a) The platform-owner session — owner-only because a forced run
  // spends the workspace's budget.
  const authz = await authorizeSessionWorkspace(req, 'ai_spend');
  if (!authz.ok) return authErrorResponse(authz);

  // The run belongs to the TENANT's calendar day: the schedule's declared
  // timezone when one exists, UTC (the platform calendar) until then.
  const schedule = await scheduledWorkspace(db, authz.workspaceId, runType);
  const runDate = runDateFor(new Date().toISOString(), schedule?.timezone ?? 'UTC');
  const run = await ensureScheduledRun(db, authz.workspaceId, runType, runDate);
  return Response.json(
    { run_id: run.id, status: run.status, attached: run.attached, environment: pipedreamEnvironment() },
    { status: 202 },
  );
}

/**
 * GET /api/operator/run?run_id= — run status, owner session ONLY. The
 * scheduler's token is a trigger credential, not a read credential: it
 * answers 403 here even when valid (PRD: "403 on status reads and every
 * other endpoint").
 */
export async function GET(req: Request): Promise<Response> {
  if (bearerFromRequest(req) !== null) {
    return Response.json({ error: 'forbidden' }, { status: 403 });
  }
  const authz = await authorizeSessionWorkspace(req, 'ai_spend');
  if (!authz.ok) return authErrorResponse(authz);

  const runId = new URL(req.url).searchParams.get('run_id');
  if (!runId) return Response.json({ error: 'run_id required' }, { status: 400 });

  const db = (await getDb()).rawDriver();
  const rows = await db.query<{
    id: string;
    run_type: string;
    run_date: string;
    status: string;
    attempt: number;
    cost_usd: string;
  }>(
    `SELECT id, run_type, to_char(run_date, 'YYYY-MM-DD') AS run_date, status, attempt,
            cost_usd::text AS cost_usd
       FROM operator_runs
      WHERE id = $1 AND workspace_id = $2`,
    [runId, authz.workspaceId],
  );
  const run = rows[0];
  // Scoped by workspace in the query itself: another tenant's run is not
  // "forbidden", it simply does not exist for this session.
  if (!run) return Response.json({ error: 'not_found' }, { status: 404 });
  // CVL-446 #7b (limits-display-plan line 111): under Pricing v2 the run's dollar cost is null for this seat.
  return Response.json(scrubCredits({
    run_id: run.id,
    run_type: run.run_type,
    run_date: run.run_date,
    status: run.status,
    attempt: run.attempt,
    cost: { usd: Number(run.cost_usd) },
  }));
}
