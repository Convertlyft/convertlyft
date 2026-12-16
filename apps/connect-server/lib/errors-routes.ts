/**
 * THE ERRORS ROOM'S TRIAGE WRITES (docs/design/errors-room-2026-09-25.md §9.3, §4.3, §4.6, §6, §7.4,
 * Q12; Task 8) — what an owner does to ONE issue, or to every issue like it.
 *
 *   POST /connect/errors/set-aside  {fingerprint, form, condition?}   "not now" / "not ever"
 *   POST /connect/errors/bring-back {fingerprint}                    the undo behind the toast
 *   POST /connect/errors/answer     {fingerprint, owner}              "whose code is this"
 *   GET  /connect/errors/rules      ?ws                               the owner's set-aside rules
 *   POST /connect/errors/rules      {match, value}                    "set aside everything like this"
 *   DELETE /connect/errors/rules    ?ws&id                             remove a rule, bring its issues back
 *   POST /connect/errors/merge      {fingerprint, into}
 *   POST /connect/errors/unmerge    {fingerprint}
 *   POST /connect/errors/live       {fingerprint}                     "It's live" — the button fix marker
 *   GET  /connect/errors/similar    ?ws&fingerprint                    up to 5 suggested merge candidates
 *   POST /connect/errors/rollout-dismiss {ranAt?}                      the rollout note, gone for the workspace
 *
 * The store half of every one of these lives in `packages/db/src/error-triage.ts` (the dismissal in
 * `error-rollout.ts`); this file is the
 * HTTP door, validation, and the role gate. EVERY ROUTE CARRIES ITS OWN `requireRole` — there is no
 * service-wide gate in front of this file (docs/DESIGN.md §7.2) — EVERY route here, the two GETs
 * included, is gated on the `tasks` right (the brief's own acceptance criteria: "403 for a member
 * without the tasks right", with no carve-out for a read), so this whole room is a `tasks`-holding
 * seat's surface, not a plain member's — `errors-routes-authz.test.ts` is the one table-driven matrix
 * over all eleven routes that proves it.
 *
 * ALL ELEVEN PATHS ARE TWO SEGMENTS DEEP (`/connect/errors/<action>`), which is load-bearing: production
 * serves `/connect/**` through `staging/api/connect/[provider]/[action].mjs`, which matches exactly two
 * segments (`[provider]/[action].mjs`'s own header explains why a third segment would 404), and
 * `scripts/tests/420-vercel-rewrite-destinations.test.ts` holds every dashboard call to two — which is
 * why the rollout dismissal is `rollout-dismiss`, not `rollout/dismiss`. Task 5's
 * `/connect/errors/device-marks` is the same family and is also two segments; nothing here adds a
 * third — and `OWNED_POST_PATHS` is checked BEFORE any body read or auth check, so an unmounted or
 * sibling POST path under this prefix falls straight through to whatever handler DOES own it (fix
 * round 1, controller ruling, IMPORTANT 2), rather than being consumed and refused here.
 *
 * `answer`'s learned-signature write is the one security-relevant branch in this file: a signature is
 * GLOBAL (`error_owner_signatures` carries no workspace_id) and is read by `errorContextFor` for every
 * workspace in the product, so the guards that refuse to learn a wrong or hostile one live in
 * `error-triage.ts` (write time) and `error-owner.ts` (read time) and are never worth re-deriving
 * here — this route only ever passes the answer through.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { asDbDriver } from './ask-tools.ts';
import {
  answerIssueOwner,
  bringBackIssue,
  createOwnerRule,
  listOwnerRules,
  markErrorFixed,
  mergeIssues,
  removeOwnerRule,
  setAsideIssue,
  similarIssues,
  unmergeIssues,
  type AnswerOwner,
  type SetAsideForm,
} from '../../../packages/db/src/error-triage.ts';
import { dismissRollout } from '../../../packages/db/src/error-rollout.ts';
import { siteHostsFor } from '../../../packages/db/src/error-owner.ts';

export interface ErrorsRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FINGERPRINT = 200;
const MAX_RULE_VALUE = 200;
const NO_SUCH_ISSUE = 'No issue like that here. It may have moved — reload and try again.';
const OWN_HOST_RULE =
  "That is your own site's address. A rule on it would set aside every error your site has, so we don't make one.";

const fingerprintOf = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s !== '' && s.length <= MAX_FINGERPRINT ? s : null;
};

const SET_ASIDE_FORMS: readonly SetAsideForm[] = ['forever', 'until_escalating', 'until_condition'];
const ANSWER_OWNERS: readonly AnswerOwner[] = ['yours', 'apps', 'platform'];
const RULE_MATCHES = ['message', 'host'] as const;

/**
 * Every POST path this handler owns. Checked BEFORE the body is read or any auth check runs (fix
 * round 1, controller ruling, IMPORTANT 2): a bare `if (method !== 'POST') return false;` answered
 * 400/401/403 for ANY POST under `/connect/errors/`, which would have consumed the body of — and
 * refused — a sibling route mounted under the same prefix (Task 5's `/connect/errors/device-marks`,
 * Task 15's brief-link route) before it ever got a chance to answer for itself.
 */
const OWNED_POST_PATHS: ReadonlySet<string> = new Set([
  '/connect/errors/set-aside',
  '/connect/errors/bring-back',
  '/connect/errors/answer',
  '/connect/errors/rules',
  '/connect/errors/merge',
  '/connect/errors/unmerge',
  '/connect/errors/live',
  '/connect/errors/rollout-dismiss',
]);

/** A real, future date — normalised to a full ISO string, since a bare `new Date(v).toISOString()`-
 *  unnormalised value like `"2026"` passes `Date.parse` but is not a `::timestamptz` Postgres accepts
 *  (fix round 1, promoted minor — this used to 500). Null for anything unparseable or already past. */
function futureIsoDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const ms = Date.parse(v);
  if (Number.isNaN(ms) || ms <= Date.now()) return null;
  return new Date(ms).toISOString();
}

export async function handleErrorsRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: ErrorsRouteDeps,
): Promise<boolean> {
  const path = url.pathname;
  if (!path.startsWith('/connect/errors/')) return false;
  const method = req.method ?? 'GET';
  const db = asDbDriver(deps.store);
  const now = () => new Date().toISOString();

  // ── every route in this family, reads included, is the `tasks` right ────
  // (brief's own acceptance criteria: "403 for a member without the tasks right" — no exception for
  // the two GETs; the whole room is a `tasks`-holder's surface, not a plain member's).
  if (path === '/connect/errors/rules' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) { json(res, 400, { error: 'workspace is required' }); return true; }
    const authz = await deps.requireRole(req, ws, 'tasks');
    if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
    json(res, 200, { rules: await listOwnerRules(db, ws) });
    return true;
  }

  if (path === '/connect/errors/similar' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    const fingerprint = fingerprintOf(url.searchParams.get('fingerprint'));
    if (!ws || !fingerprint) { json(res, 400, { error: 'workspace and fingerprint are required' }); return true; }
    const authz = await deps.requireRole(req, ws, 'tasks');
    if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
    json(res, 200, { issues: await similarIssues(db, ws, fingerprint) });
    return true;
  }

  // ── the DELETE on /rules is a write, gated below with the rest ─────────
  if (path === '/connect/errors/rules' && method === 'DELETE') {
    const ws = deps.workspaceFrom(url, null);
    const id = url.searchParams.get('id');
    if (!ws || !id || !UUID_RE.test(id)) { json(res, 400, { error: 'workspace and a real rule id are required' }); return true; }
    const authz = await deps.requireRole(req, ws, 'tasks');
    if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
    const result = await removeOwnerRule(db, ws, id, now());
    if (!result.removed) { json(res, 404, { error: 'no such rule' }); return true; }
    json(res, 200, result);
    return true;
  }

  if (method !== 'POST') return false;
  if (!OWNED_POST_PATHS.has(path)) return false; // fix round 1, IMPORTANT 2 — before any body read

  // ── every write below is `tasks` ────────────────────────────────────────
  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) { json(res, 400, { error: 'workspace is required' }); return true; }
  const authz = await deps.requireRole(req, ws, 'tasks');
  if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }

  if (path === '/connect/errors/set-aside') {
    const fingerprint = fingerprintOf(body?.fingerprint);
    const form = SET_ASIDE_FORMS.includes(body?.form as SetAsideForm) ? (body!.form as SetAsideForm) : null;
    if (!fingerprint || !form) { json(res, 400, { error: 'fingerprint and a real form are required' }); return true; }
    let condition: { events?: number; until?: string } | null = null;
    if (form === 'until_condition') {
      const raw = body?.condition && typeof body.condition === 'object' ? body.condition as Record<string, unknown> : {};
      const events = typeof raw.events === 'number' && Number.isInteger(raw.events) && raw.events > 0 ? raw.events : undefined;
      let until: string | undefined;
      if (raw.until !== undefined) {
        const normalised = futureIsoDate(raw.until);
        if (normalised === null) { json(res, 400, { error: 'until must be a real date in the future' }); return true; }
        until = normalised;
      }
      // A snooze with no end condition would never come back on its own — say so rather than create one.
      if (events === undefined && until === undefined) {
        json(res, 400, { error: 'until_condition needs an event count, a date, or both' });
        return true;
      }
      condition = { events, until };
    }
    const ok = await setAsideIssue(db, ws, fingerprint, form, condition, now());
    if (!ok) { json(res, 404, { error: NO_SUCH_ISSUE }); return true; }
    json(res, 200, { status: 'ignored', substatus: form });
    return true;
  }

  if (path === '/connect/errors/bring-back') {
    const fingerprint = fingerprintOf(body?.fingerprint);
    if (!fingerprint) { json(res, 400, { error: 'fingerprint is required' }); return true; }
    const status = await bringBackIssue(db, ws, fingerprint, now());
    if (status === null) { json(res, 404, { error: NO_SUCH_ISSUE }); return true; }
    json(res, 200, { status });
    return true;
  }

  if (path === '/connect/errors/answer') {
    const fingerprint = fingerprintOf(body?.fingerprint);
    const owner = ANSWER_OWNERS.includes(body?.owner as AnswerOwner) ? (body!.owner as AnswerOwner) : null;
    if (!fingerprint || !owner) { json(res, 400, { error: 'fingerprint and a real owner are required' }); return true; }
    const ok = await answerIssueOwner(db, ws, fingerprint, owner, now(), authz.account.userId);
    if (!ok) { json(res, 404, { error: NO_SUCH_ISSUE }); return true; }
    json(res, 200, { owner });
    return true;
  }

  if (path === '/connect/errors/rules') {
    const match = RULE_MATCHES.includes(body?.match as 'message' | 'host') ? (body!.match as 'message' | 'host') : null;
    const value = typeof body?.value === 'string' ? body.value.trim().slice(0, MAX_RULE_VALUE) : '';
    if (!match || value === '') { json(res, 400, { error: 'match and value are required' }); return true; }
    // Task 19 fix round 1: an app's or a platform's file is often served from the site's own host, so a
    // host rule on it would set aside every error the site has — its own code included — and ingest would
    // go on doing it. `matchOwnerRule` compares lowercased hosts; so does this.
    if (match === 'host') {
      const [site] = await db.query<{ site_url: string | null }>(`SELECT site_url FROM workspaces WHERE id = $1`, [ws]);
      if (siteHostsFor(site?.site_url).includes(value.toLowerCase())) { json(res, 400, { error: OWN_HOST_RULE }); return true; }
    }
    const { id, matchCount } = await createOwnerRule(db, ws, match, value, now(), authz.account.userId);
    json(res, 200, { id, matchCount });
    return true;
  }

  if (path === '/connect/errors/merge') {
    const fingerprint = fingerprintOf(body?.fingerprint);
    const into = fingerprintOf(body?.into);
    if (!fingerprint || !into) { json(res, 400, { error: 'fingerprint and into are required' }); return true; }
    const result = await mergeIssues(db, ws, fingerprint, into, now());
    if (!result.ok) {
      const status = result.reason === 'target_merged' ? 409 : result.reason === 'self' ? 400 : 404;
      const error = result.reason === 'self'
        ? 'An issue cannot be merged into itself.'
        : result.reason === 'target_merged'
          ? 'That issue is itself merged into another one — merge into its target instead.'
          : NO_SUCH_ISSUE;
      json(res, status, { error });
      return true;
    }
    json(res, 200, { status: 'merged', into });
    return true;
  }

  if (path === '/connect/errors/unmerge') {
    const fingerprint = fingerprintOf(body?.fingerprint);
    if (!fingerprint) { json(res, 400, { error: 'fingerprint is required' }); return true; }
    const ok = await unmergeIssues(db, ws, fingerprint, now());
    if (!ok) { json(res, 404, { error: 'That issue is not merged into anything.' }); return true; }
    json(res, 200, { status: 'unmerged' });
    return true;
  }

  if (path === '/connect/errors/live') {
    const fingerprint = fingerprintOf(body?.fingerprint);
    if (!fingerprint) { json(res, 400, { error: 'fingerprint is required' }); return true; }
    // The marker actually stored, not just the moment of this press (fix round 1, promoted minor):
    // a later "It's live" press against an issue whose clock already started earlier must report the
    // EARLIER marker still in force, not the press that just lost the race.
    const fixMarkedAt = await markErrorFixed(db, ws, fingerprint, 'button', now());
    if (fixMarkedAt === null) { json(res, 404, { error: NO_SUCH_ISSUE }); return true; }
    json(res, 200, { fixMarkedAt });
    return true;
  }

  if (path === '/connect/errors/rollout-dismiss') {
    // `ranAt` is the run the room showed; without it, every undismissed run goes (error-rollout.ts).
    let upTo: string | null = null;
    if (body?.ranAt !== undefined && body.ranAt !== null) {
      const ms = typeof body.ranAt === 'string' ? Date.parse(body.ranAt) : Number.NaN;
      if (Number.isNaN(ms)) { json(res, 400, { error: 'ranAt must be a real date' }); return true; }
      upTo = new Date(ms).toISOString();
    }
    json(res, 200, { dismissed: await dismissRollout(db, ws, authz.account.userId, now(), upTo) });
    return true;
  }

  return false;
}
