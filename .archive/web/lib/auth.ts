import {
  digestArgs,
  finishApiAudit,
  getDb,
  getSharedDb,
  getMembership,
  patTokenId,
  recordApiAudit,
  refusal,
  type ApiAuditFinish,
  type KeyType,
  type McpOutcome,
  type MemberRole,
  type Membership,
  type Requirement,
  type WorkspaceRow,
} from '@convertlyft/db';
import { readAccount, type Account } from './account';
import { API_VERSION } from './api-version';
import { MFA_REFUSAL_SENTENCE, mfaGate, type MfaRefusal } from '@convertlyft/db';
import { qaWriteRefusal } from '../../../apps/web/qa-write-guard.mjs';
import { resolvePrincipal, type PrincipalErrorCode, type ReadScope } from './principal';
import { enforceQuota } from './quota';
import { clientIp } from './rate-limit';
import { readSessionWorkspaceId } from './session';
import { accountSuspension } from './suspension';

export type AuthResult =
  | { ok: true; workspace: WorkspaceRow; keyType: KeyType }
  | { ok: false; status: 401 | 403; error: string };

/**
 * Tracer-bullet auth: workspace_key must match a workspace's public_key or
 * secret_key. Unknown -> 401, revoked -> 403.
 */
export async function authenticateWorkspaceKey(key: string): Promise<AuthResult> {
  // CVL-462 (c3): on the process's own pool, whatever lane the request runs on (cvl_ingest cannot read workspaces).
  const found = await (await getSharedDb()).findWorkspaceByKey(key);
  if (!found) return { ok: false, status: 401, error: 'unknown workspace_key' };
  if (found.revoked) {
    return { ok: false, status: 403, error: `workspace ${found.keyType} key has been revoked` };
  }
  return { ok: true, workspace: found.workspace, keyType: found.keyType };
}

export function authErrorResponse(auth: {
  status: 400 | 401 | 403 | 429;
  error: string;
  code?: PrincipalErrorCode | MfaRefusal;
  challenge?: string;
  retryAfter?: number;
  bucket?: 'minute' | 'day';
  limit?: number;
}): Response {
  // RFC 6750: a 401 SHOULD tell the client how to authenticate. MCP clients
  // rely on exactly this header to discover our metadata document.
  const headers: Record<string, string> | undefined = auth.challenge
    ? { 'www-authenticate': auth.challenge }
    : auth.retryAfter !== undefined
      ? { 'retry-after': String(auth.retryAfter) }
      : undefined;
  const body = auth.code
    ? { error: auth.error, code: auth.code }
    : auth.bucket !== undefined
      ? { error: auth.error, bucket: auth.bucket, limit: auth.limit }
      : { error: auth.error };
  // CVL-466: llms.txt promises the version on every /api response, the 401 before a credential included.
  // The production wrapper runs no next.config headers(), so the refusal names it itself.
  const versioned = auth.status === 401 || auth.status === 403 ? { ...headers, 'Convertlyft-API-Version': API_VERSION } : headers;
  return Response.json(body, { status: auth.status, headers: versioned });
}

export type WorkspaceAuthz =
  | { ok: true; workspaceId: string; account: Account; role: MemberRole; membership: Membership }
  | { ok: false; status: 401 | 403; error: string; code?: MfaRefusal };

/**
 * Account + membership gate for a KNOWN workspace id (CVL-64 / S1): the
 * request must carry a verified account cookie AND that account must hold an
 * auth-bound workspace_members row. Legacy email-only rows bind no account
 * and therefore never pass.
 *
 * TEAM-INVITES S2: `required` may name a RIGHT, and packages/db `refusal` is
 * the one decision shared with connect-server — 'member' is any seat, 'owner'
 * is the Owner only, a right is the Owner or a seat with it ticked. The whole
 * seat rides the result so a caller that clamps (device approval) needs no
 * second read.
 */
export async function authorizeWorkspace(
  req: Request,
  workspaceId: string,
  required: Requirement,
): Promise<WorkspaceAuthz> {
  const account = await readAccount(req);
  if (!account) {
    return { ok: false, status: 401, error: 'authentication required' };
  }
  const driver = (await getDb()).rawDriver();
  const membership = await getMembership(driver, workspaceId, account.userId);
  const error = refusal(membership, required);
  if (error || !membership) {
    return { ok: false, status: 403, error: error ?? 'not a member of this workspace' };
  }
  // CVL-1090, as connect-server's authz (Admin A7, R16): a soft-suspended account reads only; a locked one, nothing.
  const suspension = await accountSuspension(driver, workspaceId);
  const reading = req.method.toUpperCase() === 'GET' || req.method.toUpperCase() === 'HEAD';
  if (suspension === 'lock') return { ok: false, status: 403, error: 'account_locked' };
  if (suspension === 'soft' && !reading) return { ok: false, status: 403, error: 'account_suspended' };
  // H7 (SPEED-SCALE-BUILD): an owner changing billing, the team or API tokens
  // needs a session that passed the second factor.
  const mfa = mfaGate({
    aal: account.aal,
    role: membership.role,
    email: account.email,
    required,
    method: req.method,
    ownerEmail: process.env.OWNER_EMAIL,
  });
  if (mfa) return { ok: false, status: 403, error: MFA_REFUSAL_SENTENCE, code: mfa };
  // [removed when published: a note that named a real site or a private business detail]
  const method = req.method.toUpperCase();
  const qa = method === 'GET' || method === 'HEAD' ? null : qaWriteRefusal(account.email, workspaceId);
  if (qa) return { ok: false, status: 403, error: qa };
  return { ok: true, workspaceId, account, role: membership.role, membership };
}

/**
 * Same gate with the signed cvl_session cookie as the workspace SELECTOR
 * (which workspace the dashboard is looking at) — the account cookie is the
 * identity, the session cookie only picks the workspace.
 */
export async function authorizeSessionWorkspace(
  req: Request,
  required: Requirement,
): Promise<WorkspaceAuthz> {
  const sessionWorkspaceId = readSessionWorkspaceId(req);
  if (!sessionWorkspaceId || !(await (await getDb()).getWorkspaceBundle(sessionWorkspaceId))) {
    return { ok: false, status: 401, error: 'authentication required' };
  }
  return authorizeWorkspace(req, sessionWorkspaceId, required);
}

/**
 * `?ws=` first, the session cookie second. The parameter only SELECTS; it does
 * not authorise — `authorizeWorkspace` still requires the verified account
 * cookie and an auth-bound membership row for that exact workspace, so naming a
 * workspace you are not a member of is a 403 and naming one with no account
 * cookie is a 401. The dashboard that ships in `apps/web` never mints a
 * `cvl_session` (it carries the workspace in the URL), so every route it
 * writes to has to accept the parameter, not only the reads.
 */
export async function authorizeNamedWorkspace(req: Request, required: Requirement): Promise<WorkspaceAuthz> {
  const ws = new URL(req.url).searchParams.get('ws');
  if (ws !== null && ws !== '') return authorizeWorkspace(req, ws, required);
  return authorizeSessionWorkspace(req, required);
}

export type ReaderAuth =
  /** `credential` is the audit/quota identity from `Principal.credential` —
   *  never a credential value. CVL-173 needs it to key the durable quota, and
   *  dropping it here was why the quota could not see who was calling. */
  | { ok: true; workspaceId: string; credential: string }
  | {
      ok: false;
      status: 400 | 401 | 403;
      error: string;
      code: PrincipalErrorCode;
      challenge?: string;
    }
  /**
   * A quota refusal is NOT an authentication refusal, so it gets its own arm
   * rather than a new word in `PrincipalErrorCode`. That vocabulary answers
   * "why is this credential not allowed to do this"; a 429 says the credential
   * is perfectly allowed and has simply spent its allowance. Mixing them would
   * put a rate-limit state into the union every auth branch switches on.
   */
  | { ok: false; status: 429; error: string; retryAfter: number; bucket: 'minute' | 'day'; limit: number };

/**
 * Where a server-side reader's secret key is allowed to travel (CVL-25 / H3).
 *
 * `Authorization: Bearer <sk_...>` is the way in. The `?workspace_key=` query
 * parameter still works and is DEPRECATED: a URL lands in access logs, in
 * `Referer` headers, in browser history and in anything that mirrors a request
 * line, and this key is a full-tenant credential — every report, the event
 * stream, revenue, identified visitors. Existing integrations are not broken
 * by this batch; new ones must use the header.
 */
export function readerKeyFromRequest(req: Request, url: URL): string | null {
  const bearer = bearerFromRequest(req);
  if (bearer !== null) return bearer;
  const fromQuery = url.searchParams.get('workspace_key');
  return fromQuery !== null && fromQuery !== '' ? fromQuery : null;
}

/**
 * The credential inside an Authorization header, or null when the header is
 * absent OR does not parse as a non-empty `Bearer <credential>`.
 *
 * Those two cases are NOT the same to a caller that has to decide whether a
 * credential was presented, and collapsing them is how `Authorization: Token
 * cvl_pat_...` used to reach the cookie branch and get served by a session.
 * `resolvePrincipal` therefore reads `authorizationPresented` first and refuses
 * on its own terms; `readerKeyFromRequest` only ever needed the value.
 */
export function bearerFromRequest(req: Request): string | null {
  const authorization = req.headers.get('authorization');
  if (!authorization) return null;
  const token = /^Bearer\s+(.+)$/i.exec(authorization.trim())?.[1]?.trim();
  return token ? token : null;
}

/**
 * Whether the request carries an Authorization header with anything in it.
 * An empty (or whitespace-only, which undici normalises to empty) value
 * presents no credential and is not a refusal — there is nothing to answer.
 */
export function authorizationPresented(req: Request): boolean {
  return (req.headers.get('authorization') ?? '').trim() !== '';
}

/**
 * Read-side auth shared by the stream and report endpoints. Now one branch of
 * the single principal resolver (lib/principal.ts): EVERY caller names the
 * scope it needs, so adding a credential type never re-decides what that
 * credential may read.
 *
 * The scope argument is required on purpose. A default would let a new route
 * inherit `reports:read` silently, which is how an issues endpoint ends up
 * readable by a reports-only token. Its type is `ReadScope`, not `ApiScope`,
 * so a route in this slice cannot ask for a write scope even by accident.
 */
/**
 * CVL-222 — the refusals whose code proves a credential was VERIFIED against
 * the database, and which are therefore worth a row.
 *
 * An allowlist, not a denylist: a refusal code added later is not audited until
 * someone decides it names a real identity, which is the safe direction. Every
 * code here is reached only AFTER the stored credential was found and matched;
 * the ones left out — `token_malformed`, `token_unknown`, `token_in_query`,
 * `key_invalid`, `session_required` — identified nobody, so their row would say
 * only "an anonymous request arrived", which the platform's request log already
 * records and which anyone can produce at will.
 *
 * NOT AUDITED, and stated rather than hidden: a verified refusal on a `session`
 * or `sk` credential writes nothing here, because `attemptedPatId` can only
 * name a PAT. Those previously wrote a row whose credential was the literal
 * 'unknown', which named nobody either. Naming them properly means the resolver
 * surfacing its identity on the failure arm, and it deliberately does not — it
 * keeps credentials out of the HTTP body. That is a separate slice.
 */
const VERIFIED_REFUSALS: ReadonlySet<PrincipalErrorCode> = new Set<PrincipalErrorCode>([
  'token_revoked',
  'token_expired',
  'account_suspended',
  'missing_scope',
  'creator_not_member',
  'ask_right_removed',
  'press_token_rest',
  'press_refused',
  'workspace_mismatch',
  'owner_role_required',
  'key_revoked',
  'key_scope_unavailable',
  'session_forbidden',
]);

/**
 * What an audit row needs that the decision itself does not know: which door it
 * came through, what was asked for, and when the clock started.
 */
export interface DecisionContext {
  /** CVL-325. `http` was this column's only value for its whole life. */
  surface: 'http' | 'mcp';
  /** `GET /api/reports/kpi`, `tools/call cvl_kpi` — the same string `api_receipts` records. */
  operation: string;
  /** The scope the decision was taken against, or null where none was demanded. */
  scope: string | null;
  argsDigest: string | null;
  /** One clock for the whole decision, started before the credential is looked at. */
  startedAt: number;
  /** S14 / D18 — the MCP door's consumer; absent on the HTTP door. */
  consumer?: 'plugin' | 'skills' | 'direct' | 'anonymous';
}

/**
 * CVL-325 — THE ONE PLACE AN AUTHORIZATION DECISION BECOMES A ROW.
 *
 * `api_audit` held 727 rows across two days and every one said `surface: 'http'`
 * — on a column that exists to tell surfaces apart. CVL-174 was not at fault:
 * when it shipped there was one door. CVL-180 added the second and the audit did
 * not follow, so the surface the manifest advertises, the one `/app/settings/api`
 * tells owners to paste, and the one every `changes:write` credential will be
 * used through, is the unaudited one.
 *
 * This function exists so the fix is not a second copy of the write living in the
 * transport. Both doors call THIS; each supplies only what it alone knows. The
 * policy — the digest rule, the duration, and the guarantee below — has one
 * implementation, so the two doors cannot drift the way the surface column did.
 *
 * NEVER THROWS INTO THE REQUEST, and `getDb()` is inside the try rather than
 * only the query: `recordApiAudit`'s own guarantee covers the statement it runs,
 * and a connection failure here would otherwise be the first DB access of the
 * request and turn a logging outage into a product outage.
 */
export async function recordDecision(
  ctx: DecisionContext,
  credential: string,
  workspaceId: string | null,
  status: number,
  // CVL-859: a refusal that is its own outcome carries it in this one write; an allow is completed by finishDecision.
  outcome: McpOutcome | null = null,
): Promise<string | null> {
  try {
    const db = await getDb();
    const id = await recordApiAudit(db.rawDriver(), {
      credential,
      workspaceId,
      surface: ctx.surface,
      operation: ctx.operation,
      scope: ctx.scope,
      argsDigest: ctx.argsDigest,
      status,
      durationMs: Date.now() - ctx.startedAt,
      consumer: ctx.consumer ?? null,
      outcome,
    });
    return id ?? null;
  } catch (error) {
    console.error(`[cvl-audit] not recorded for ${ctx.surface} ${ctx.operation}:`, error);
    return null;
  }
}

/** CVL-859: complete an MCP decision row once its tool has run (finishApiAudit). NEVER THROWS, as recordDecision. */
export async function finishDecision(id: string | null, f: ApiAuditFinish): Promise<void> {
  try {
    await finishApiAudit((await getDb()).rawDriver(), id, f);
  } catch (error) {
    console.error('[cvl-audit] not finished:', error);
  }
}

/**
 * The credential to attribute a REFUSAL to, or null if there is none to name.
 *
 * A PAT that `resolvePrincipal` refuses (wrong scope, revoked, expired) is still
 * an identifiable credential — `token_id` is stored in the clear for exactly
 * this. `PrincipalResult`'s failure arm carries no credential by design
 * (principal.ts: "no refusal carries a credential", keeping it out of the HTTP
 * body), so the trail re-derives it from the raw presented value.
 *
 * CVL-222's gate is here and not at either call site, which is the point: a
 * SYNTACTIC id is not an identity, because `attemptedPatId` reads the id out of
 * the presented string and `cvl_pat_<any 12 hex>_x` yields one without any token
 * existing. An anonymous caller who could make this write would have an
 * unbounded, unbudgeted, unprunable row source. The discriminator is the refusal
 * CODE, which `PrincipalResult` already carries. Shared so the second door
 * cannot decide this differently.
 */
export function refusedCredential(req: Request, url: URL, code: PrincipalErrorCode): string | null {
  if (!VERIFIED_REFUSALS.has(code)) return null;
  const bearer = bearerFromRequest(req);
  const fromBearer = bearer !== null ? patTokenId(bearer) : null;
  if (fromBearer !== null) return `pat:${fromBearer}`;
  const fromQuery = url.searchParams.get('workspace_key');
  const fromQueryId = fromQuery !== null ? patTokenId(fromQuery) : null;
  return fromQueryId !== null ? `pat:${fromQueryId}` : null;
}

export async function authenticateReader(
  req: Request,
  url: URL,
  required: ReadScope | readonly [ReadScope, ...ReadScope[]],
): Promise<ReaderAuth> {
  // CVL-174. One clock for the whole decision, started before the credential is
  // looked at, so `duration_ms` is what the caller waited for rather than what
  // the last statement took.
  const started = Date.now();
  const ctx: DecisionContext = {
    surface: 'http',
    operation: `${req.method} ${url.pathname}`,
    scope: typeof required === 'string' ? required : [...required].join(' '),
    argsDigest: digestArgs(url.searchParams),
    startedAt: started,
  };
  const audit = (credential: string, workspaceId: string | null, status: number): Promise<void> =>
    recordDecision(ctx, credential, workspaceId, status).then(() => undefined);

  const resolved = await resolvePrincipal(req, url, required);
  if (!resolved.ok) {
    // THE REJECTED READ IS THE INTERESTING ROW. An authorized read is visible
    // in the product; a refused one is visible nowhere else. `workspace_id` is
    // null when the refusal came before one resolved — which is exactly why
    // that column is nullable, and why `api_usage`'s NOT NULL was wrong.
    //
    // CVL-222. But only when the credential was actually IDENTIFIED. The quota
    // deliberately runs after the principal resolves (below), so a refusal
    // reaches no ceiling at all — and `api_audit` has one operation in the
    // whole repo, the INSERT. An anonymous caller who could make this write
    // would have an unbounded, unbudgeted, unprunable row source.
    //
    // A SYNTACTIC id is not an identity: `attemptedPatId` reads the token id
    // out of the presented string, so `cvl_pat_<any 12 hex>_x` yields one
    // without any token existing. The discriminator is the refusal CODE, which
    // `PrincipalResult` already carries — no new vocabulary of states.
    const credential = refusedCredential(req, url, resolved.code);
    if (credential !== null) await audit(credential, null, resolved.status);
    return resolved;
  }

  // CVL-173. HERE, not in `resolveReportScope`, because that covers only the
  // seven `/api/reports/*` routes and nine more credentialed readers —
  // `board`, `changes`, `digest`, `issues`, `sessions-summary`, the three
  // `funnel-report` routes and the `events/stream` SSE — authenticate through
  // this function directly. Enforcing one level down was leaving more than half
  // the credentialed surface uncapped, including a stream with no ceiling at
  // all, which is precisely the retry loop this ticket exists to bound.
  //
  // After the principal resolves, so an unauthenticated caller cannot spend a
  // real credential's budget by guessing its identity. A quota refusal is not
  // audited here — CVL-174's row is about an authorization DECISION, and a
  // 429 is the credential's own decision to have called too often, not a new
  // one about who it is.
  const refusal = await enforceQuota(resolved.credential, resolved.workspaceId, clientIp(req));
  if (refusal) return { ok: false, ...refusal };

  await audit(resolved.credential, resolved.workspaceId, 200);
  return { ok: true, workspaceId: resolved.workspaceId, credential: resolved.credential };
}
