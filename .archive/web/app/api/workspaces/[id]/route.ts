import {
  MAX_COUNT_KEYS, canonicalTimezone, countAsResult, getDb, isUuid, readResultCounting, recordApiAudit, setReportTimezone, setWorkspaceSiteUrl,
  stopCountingAsResult,
} from '@convertlyft/db';
import { authErrorResponse, authorizeWorkspace } from '../../../../lib/auth';
import { assertSameOrigin } from '../../../../lib/same-origin';
import { normalizeSiteUrl, SITE_URL_ERROR } from '../../../../lib/site-url';

/**
 * GET /api/workspaces/[id] — workspace with its funnels and stages.
 * Auth (CVL-64 / S1): verified account + membership in this workspace
 * (owner or read-only member). Non-members get 403 — cross-tenant denial.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await ctx.params;
  // CVL-25 / M4: the membership lookup compares this against a `uuid` column,
  // so a malformed id was a driver error and a 500 instead of a 404.
  if (!isUuid(id)) {
    return Response.json({ error: 'workspace not found' }, { status: 404 });
  }
  const authz = await authorizeWorkspace(req, id, 'member');
  if (!authz.ok) {
    return authErrorResponse(authz);
  }
  const bundle = await (await getDb()).getWorkspaceBundle(id);
  if (!bundle) {
    return Response.json({ error: 'workspace not found' }, { status: 404 });
  }
  return Response.json(bundle);
}

/**
 * PATCH /api/workspaces/[id] — the site address (CVL-80 / T5). Owner only.
 *
 * `site_url` was captured at onboarding and nowhere else, so a workspace that
 * skipped it (it is optional) had no way to add one afterwards — and the
 * heatmap's `no_site_url` state named a gate the customer could see and could
 * not close. This is that screen's route.
 *
 * The same normalizer as POST /api/workspaces validates it, so the create
 * path and the edit path cannot disagree about what a site address is. An
 * empty string clears it (a workspace may legitimately stop having one);
 * anything that is not a web address is a 400 and nothing is written.
 */
export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const { id } = await ctx.params;
  if (!isUuid(id)) {
    return Response.json({ error: 'workspace not found' }, { status: 404 });
  }
  let body: { site_url?: unknown; report_timezone?: unknown; results?: unknown } = {};
  try {
    body = ((await req.json()) ?? {}) as typeof body;
  } catch {
    body = {};
  }
  if ('report_timezone' in body) return patchReportTimezone(req, id, body.report_timezone);
  if ('results' in body) return patchResults(req, id, body.results);

  const authz = await authorizeWorkspace(req, id, 'connections');
  if (!authz.ok) {
    return authErrorResponse(authz);
  }

  const raw = body.site_url;
  if (typeof raw !== 'string') {
    return Response.json(
      { errors: [{ field: 'site_url', message: SITE_URL_ERROR }] },
      { status: 400 },
    );
  }

  let siteUrl: string | null = null;
  if (raw.trim().length > 0) {
    siteUrl = normalizeSiteUrl(raw);
    if (siteUrl === null) {
      return Response.json(
        { errors: [{ field: 'site_url', message: SITE_URL_ERROR }] },
        { status: 400 },
      );
    }
  }

  await setWorkspaceSiteUrl((await getDb()).rawDriver(), id, siteUrl);
  return Response.json({ site_url: siteUrl });
}

const REPORT_TIMEZONE_ERROR = 'is not a time zone we know. Pick one from the list';

/**
 * K3 (SPEED-SCALE-BUILD track K) — the zone this site's report days are counted in,
 * `workspaces.report_timezone` (0323). The Owner or an admin: it moves every day boundary
 * for everyone on the site, so it is a seat decision, not a right a member can be ticked.
 * Only a zone the runtime resolves is stored, canonically spelled. The change is written
 * to api_audit with its before and after (zone names; nobody's data). The stats server
 * caches a site's zone for up to a minute.
 */
async function patchReportTimezone(req: Request, id: string, raw: unknown): Promise<Response> {
  const authz = await authorizeWorkspace(req, id, 'member');
  if (!authz.ok) return authErrorResponse(authz);
  if (authz.role !== 'owner' && authz.role !== 'admin') {
    return Response.json({ error: 'Only the owner or an admin can change the report time zone.' }, { status: 403 });
  }
  const zone = canonicalTimezone(raw);
  if (zone === null) {
    return Response.json({ errors: [{ field: 'report_timezone', message: REPORT_TIMEZONE_ERROR }] }, { status: 400 });
  }
  const db = (await getDb()).rawDriver();
  const before = await setReportTimezone(db, id, zone);
  if (before === null) return Response.json({ error: 'workspace not found' }, { status: 404 });
  await recordApiAudit(db, {
    credential: `account:${authz.account.userId}`,
    workspaceId: id,
    surface: 'http',
    operation: `PATCH /api/workspaces report_timezone ${before} -> ${zone}`,
    scope: null,
    argsDigest: null,
    status: 200,
    durationMs: 0,
  });
  return Response.json({ report_timezone: zone });
}

const RESULTS_ERROR = 'must be { count: [keys] } of what the site sent in the last 30 days, or { stop: key }';
const resultsError = () => Response.json({ errors: [{ field: 'results', message: RESULTS_ERROR }] }, { status: 400 });

/**
 * What counts as the site's result (owner rulings 15 Nov; packages/db/src/result-counting.ts). `{ count: [keys] }`
 * counts them from now on (the panel's "Count these from now on"); `{ stop: key }` stops one (Settings' Remove). Both
 * are forward-only: stored events keep their step. The Owner or an admin, as the report time zone: it changes what
 * every room counts for everyone on the site. Only a key the site sent in the last 30 days, or one that counts now,
 * can be counted. Recorded in api_audit.
 */
async function patchResults(req: Request, id: string, raw: unknown): Promise<Response> {
  const authz = await authorizeWorkspace(req, id, 'member');
  if (!authz.ok) return authErrorResponse(authz);
  if (authz.role !== 'owner' && authz.role !== 'admin') {
    return Response.json({ error: 'Only the owner or an admin can change what counts.' }, { status: 403 });
  }
  const body = (raw && typeof raw === 'object' ? raw : {}) as { count?: unknown; stop?: unknown };
  const db = (await getDb()).rawDriver();
  let operation: string;
  if (Array.isArray(body.count)) {
    const keys = body.count;
    if (keys.length === 0 || keys.length > MAX_COUNT_KEYS || !keys.every((k) => typeof k === 'string')) return resultsError();
    const listed = new Set((await readResultCounting(db, id)).choices.map((c) => c.key));
    if (!keys.every((k) => listed.has(k as string))) return resultsError();
    const out = await countAsResult(db, id, keys as string[]);
    if (out === null) return Response.json({ error: 'This site has no result step to count into.' }, { status: 409 });
    operation = `results count ${[...new Set(keys as string[])].sort().join(', ')}`;
  } else if (typeof body.stop === 'string' && body.stop.length > 0) {
    if (!(await stopCountingAsResult(db, id, body.stop))) return Response.json({ error: 'That does not count as a result now.' }, { status: 404 });
    operation = `results stop ${body.stop}`;
  } else {
    return resultsError();
  }
  await recordApiAudit(db, {
    credential: `account:${authz.account.userId}`,
    workspaceId: id,
    surface: 'http',
    operation: `PATCH /api/workspaces ${operation}`.slice(0, 500),
    scope: null,
    argsDigest: null,
    status: 200,
    durationMs: 0,
  });
  return Response.json({ counting: (await readResultCounting(db, id)).counting });
}
