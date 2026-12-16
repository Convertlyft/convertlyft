/**
 * THE DOORS OVER HTTP (docs/design/errors-room-2026-09-25.md §9.2, §10, §11, Q3, Q15; Task 15).
 *
 *   GET  /connect/errors/issue      ?ws&fingerprint   (fingerprint, or its CVL-E ref; &from&to: the list's days)
 *                                                     the issue, its timeline, latest event, counts, the
 *                                                     brief and its four renderings, change markers in
 *                                                     range, the doors this kind gets, and the
 *                                                     verdict line of a fix on the clock (Task 19) (tasks)
 *   POST /connect/errors/brief-link {ws, fingerprint}  410: no link is minted any more (CVL-388 S21)  (tasks)
 *   GET  /connect/errors/brief      ?t                 410 to everyone (CVL-388 S28)               (none)
 *
 * NO LINK OPENS WITHOUT SIGNING IN (owner grill Q26b; errors-seer.md item 12, "agentjacking"). The brief used to
 * be served to whoever held a 7-day signed link; the AI hand-off now goes through the owner's connected AI app
 * (MCP cvl_error_brief, signed in) and the copy door carries the write-up itself. The GET stays mounted above the
 * session-gated routes and exempted in `staging/api/connect/[provider].mjs`, so an old link hears 410 and why,
 * not a bare 401.
 *
 * Every path here is TWO SEGMENTS DEEP, like the rest of `/connect/errors/*`, and each is matched exactly
 * before a body is read, so a sibling under the same prefix is never consumed here.
 */
import { GITHUB_CONNECTOR } from '../../../packages/db/src/features.ts';
import type http from 'node:http';
import type { PgDriver, ConnectEnvironment } from './connections-store.ts';
import { listConnections } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { asDbDriver } from './ask-tools.ts';
import { draftableFiles, type RepoFor } from './error-fix-draft.ts';
import { can } from '../../../packages/db/src/members.ts';
import { composeIssueDetail, resolveIssueRef } from '../../../packages/db/src/error-detail.ts';
import { doorsAction, doorsFor, type DoorIssue } from '../../../packages/db/src/error-doors.ts';
import { fixVerdictFor } from '../../../packages/db/src/error-verdict-store.ts';
import { issueExists } from '../../../packages/db/src/errors.ts';
import type { SourceMapFetchDeps } from '../../../packages/db/src/source-map-fetch.ts';
import { refuseArchived } from '../../web/kpi-sql.mjs';

export interface ErrorBriefRouteDeps {
  store: PgDriver;
  /** `CVL_BRIEF_LINK_SECRET` / `CONNECT_STATE_SECRET` for the signature, `CONVERTLYFT_APP_URL` for the link's origin,
   *  `OPENROUTER_API_KEY` for whether the draft door can be offered — read per request. */
  env: Record<string, string | undefined>;
  environment: ConnectEnvironment;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
  /* [removed when published: a note that named a real site or a private business detail] */
  scrape: SourceMapFetchDeps;
  /** Task 16 — the connected repository, to resolve the draft door. Absent: the door is never offered. */
  repoFor?: RepoFor;
  /** How long the draft door may wait on GitHub. `DRAFT_CHECK_BUDGET_MS` unless a test shortens it. */
  draftCheckBudgetMs?: number;
}

/**
 * Task 16 fix round 1 — the draft door's whole GitHub check, every lookup together. It sits on the
 * detail page's critical path, so a GitHub that hangs costs the page this much and then no door, never
 * the page itself.
 */
export const DRAFT_CHECK_BUDGET_MS = 2_000;

/** `work`, or `fallback` once `ms` have passed or it fails — the timer never outlives the answer. */
async function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  try {
    return await Promise.race([work.catch(() => fallback), late]);
  } finally {
    clearTimeout(timer);
  }
}

const ISSUE_PATH = '/connect/errors/issue';
const LINK_PATH = '/connect/errors/brief-link';
const BRIEF_PATH = '/connect/errors/brief';
const MAX_FINGERPRINT = 200;
const NO_SUCH_ISSUE = 'No issue like that here. It may have moved — reload and try again.';

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const fingerprintOf = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s !== '' && s.length <= MAX_FINGERPRINT ? s : null;
};

/** The short ref every surface prints (Ruling R3). What to do opens an error by it (fix batch m3–4, #5). */
const REF_RE = /^CVL-E[0-9a-f]{8}$/i;
/** A real calendar day, `YYYY-MM-DD` — `2026-13-01` and `2026-02-30` are not. */
const isDay = (s: string): boolean => {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00.000Z`) : NaN;
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(s);
};

/**
 * The days the page counts (fix batch m3–4, #3): the Errors list's own range, sent as `from`/`to` in the
 * workspace's days, so one error reads one number on the list and on its page. Neither: the last 30 days.
 * One end, a malformed day or a backwards window is refused — never quietly read as a different window.
 */
function windowOf(url: URL): { ok: true; window: { from: string; to: string } | null } | { ok: false } {
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  if (from === null && to === null) return { ok: true, window: null };
  if (!from || !to || !isDay(from) || !isDay(to) || from > to) return { ok: false };
  return { ok: true, window: { from, to } };
}


/**
 * CVL-388 S21: no link that opens without signing in is minted any more (owner Q26b; errors-seer.md item 12,
 * "agentjacking"). The AI hand-off goes through the owner's connected AI app (MCP, cvl_error_brief); the copy
 * door carries the write-up itself. Links minted before keep verifying until the secret is rotated (S21) and the
 * route answers 410 (S28).
 */
export const NO_LINKS =
  'Links that open without signing in are switched off. Copy the write-up, or connect your AI app to Convertlyft and ask it to fix the error by its reference.';

/** A GitHub repository connected AND picked — whether a frame's file is in it is Task 16's network call. */
async function repoConnected(deps: ErrorBriefRouteDeps, workspaceId: string): Promise<boolean> {
  if (!GITHUB_CONNECTOR) return false; // switched off (features.ts): no draft door, whatever is stored
  const rows = await listConnections(deps.store, workspaceId, deps.environment);
  const github = rows.find((r) => r.provider === 'github');
  return github?.status === 'connected' && Boolean(github.asset_ref);
}

/**
 * GET /connect/errors/brief?t= — the only route in this file with no session behind it. Mount it above
 * the session-gated handlers (see the file header); it answers its one exact path and nothing else.
 */
export async function handleErrorBriefLinkRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  _deps: ErrorBriefRouteDeps,
): Promise<boolean> {
  if (url.pathname !== BRIEF_PATH || (req.method ?? 'GET') !== 'GET') return false;
  // CVL-388 S28: a link that opens without signing in reads nothing, however it was signed or when (owner Q26b).
  json(res, 410, { error: NO_LINKS });
  return true;
}

/** GET /connect/errors/issue and POST /connect/errors/brief-link — both on the `tasks` right. */
export async function handleErrorBriefRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: ErrorBriefRouteDeps,
): Promise<boolean> {
  const path = url.pathname;
  const method = req.method ?? 'GET';
  const db = asDbDriver(deps.store);

  if (path === ISSUE_PATH && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    const asked = fingerprintOf(url.searchParams.get('fingerprint'));
    if (!ws || !asked) { json(res, 400, { error: 'workspace and fingerprint are required' }); return true; }
    const range = windowOf(url);
    if (!range.ok) { json(res, 400, { error: 'from and to must both be days, YYYY-MM-DD, with from not after to' }); return true; }
    // CVL-388 S20-0 (QA-016): any member may READ an issue's page (viewing is never a right, members.ts).
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
    // CVL-582 S17c GATE: a window over a month this site archived is said, as every events read says it, not zeros.
    if (range.window) {
      try {
        await refuseArchived((sql, p) => db.query<Record<string, unknown>>(sql, p), ws, range.window.from, range.window.to);
      } catch (error) {
        const e = error as { code?: string; message?: string; months?: string[] };
        if (e?.code !== 'archived') throw error;
        json(res, 200, { refused: 'archived', months: e.months, ...range.window, line: e.message });
        return true;
      }
    }
    const byRef = REF_RE.test(asked) ? await resolveIssueRef(db, ws, { ref: asked }) : null;
    const fingerprint = byRef ? (byRef.ok ? byRef.fingerprint : null) : asked;
    const detail = fingerprint
      ? await composeIssueDetail(db, ws, fingerprint, { nowMs: Date.now(), scrape: deps.scrape, window: range.window })
      : null;
    if (!detail) { json(res, 404, { error: NO_SUCH_ISSUE }); return true; }
    const briefLink = null; // CVL-388 S21: never minted (NO_LINKS)
    const doorIssue: DoorIssue = {
      kind: detail.issue.kind,
      owner: detail.issue.owner,
      status: detail.issue.status,
      requestStatus: detail.latestEvent?.requestStatus ?? null,
      howSure: detail.issue.howSure,
    };
    const doors = doorsFor(doorIssue, {
      prompt: detail.renderings.aiShort,
      briefLink,
      repoConnected: await repoConnected(deps, ws),
      // No `connections` provider stores a Lovable project id, so that door stays hidden (§11).
      lovableProjectId: null,
    });
    // Task 16 — the draft door is offered only when a stack file is really in the repository (§11): a
    // stack of built bundles would otherwise offer a button that always refuses. One lookup per file.
    // Fix round 1: and only to a seat that may PRESS it — the press needs `repo_write` AND `ai_spend`,
    // and a door a `tasks`-only seat is refused behind is a dead button too. Checked first: it is free.
    // Final review, item 13: so is a deployment with no model key — every press would refuse.
    const draft = doors.findIndex((d) => d.door === 'draft');
    if (draft >= 0) {
      const mayPress = can(authz.membership, 'repo_write') && can(authz.membership, 'ai_spend')
        && Boolean(deps.env.OPENROUTER_API_KEY?.trim());
      const files = mayPress && deps.repoFor
        ? await within(draftableFiles(deps.repoFor, ws, detail), deps.draftCheckBudgetMs ?? DRAFT_CHECK_BUDGET_MS, [])
        : [];
      if (files.length > 0) doors[draft] = { door: 'draft', state: 'ready', files };
      else doors.splice(draft, 1);
    }
    const verdict = await fixVerdictFor(db, ws, detail.issue.fingerprint, new Date());
    json(res, 200, { ...detail, briefLink, doors, ...doorsAction(doorIssue), verdict });
    return true;
  }

  if (path !== LINK_PATH || method !== 'POST') return false;
  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  const fingerprint = fingerprintOf(body?.fingerprint);
  if (!ws || !fingerprint) { json(res, 400, { error: 'workspace and fingerprint are required' }); return true; }
  const authz = await deps.requireRole(req, ws, 'tasks');
  if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
  if (!(await issueExists(db, ws, fingerprint))) { json(res, 404, { error: NO_SUCH_ISSUE }); return true; }
  json(res, 410, { error: NO_LINKS });
  return true;
}
