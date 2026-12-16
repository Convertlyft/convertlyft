import {
  ACCOUNT_SUSPENDED_MESSAGE,
  DEMO_CREDENTIAL_PREFIX,
  can,
  getDb,
  getMembership,
  isWriteScope,
  rightForWriteScope,
  looksLikePat,
  TOKEN_EXPIRED_MESSAGE,
  touchApiToken,
  verifyApiToken,
  type ApiScope,
  type MemberRole,
} from '@convertlyft/db';
import {
  authorizationPresented,
  authorizeNamedWorkspace,
  authorizeSessionWorkspace,
  bearerFromRequest,
  readerKeyFromRequest,
} from './auth';
import { ADVERTISED_SCOPES, mcpChallenge } from './mcp/resource';
import { holdsScope } from './mcp/scopes';
import { accountSuspension } from './suspension';
import { qaCreatorWriteRefusal } from '../../../apps/web/qa-write-guard.mjs';
import { askStepRefusal } from '../../../packages/db/src/ask-step-credential';
import { PRESS_TOKEN_REST, pressRefused, pressTokenCheck } from '../../../packages/db/src/ask-press';

/**
 * ONE resolver for every credential this product accepts (CVL-172).
 *
 * Four principals reach the same reads and must therefore be decided in one
 * place, or the fourth one added will be decided differently:
 *
 *   session cookie    — the dashboard. Reach = the member's role.
 *   sk_ workspace key — a legacy full-tenant reader. Reach = every read scope,
 *                       because that is what it has always been able to do and
 *                       narrowing it here would break live integrations.
 *   cvl_pat_ token    — an integration or agent. Reach = its own scopes.
 *   OAuth access token — phase 2. Reach = its granted scopes. The seam is here
 *                       so phase 2 adds a branch, not an authorization model.
 *
 * THE LOAD-BEARING RULE: a presented bearer is answered on its own terms. It
 * never falls through to the cookie path — otherwise a stale or under-scoped
 * token gets silently upgraded by whatever session the browser attached, and
 * the caller can never tell which credential actually served the read. The
 * same rule is spelled out in app/api/operator/run/route.ts.
 *
 * EVERY REFUSAL CARRIES A MACHINE CODE, and no refusal carries a credential.
 * The caller on the other side of this seam is software: "403" alone ends in
 * "ask a human", while `token_expired` ends in "mint a new one".
 */

export const READ_SCOPES = [
  'workspaces:read',
  'reports:read',
  'sessions:read',
  'replays:read',
  'issues:read',
  'board:read',
  'changes:read',
  'proposals:read',
  // CVL-199. `memory:read` is here and `memory:write` deliberately is not:
  // this list is the ceiling a cookie or `sk_` credential is given, and a write
  // must be a minted, owner-scoped PAT rather than something every dashboard
  // session carries by default.
  'memory:read',
] as const satisfies readonly ApiScope[];

/**
 * The scopes a route in this slice may ask for. Every reader route is typed to
 * this, so "write scopes are refused by every route in this slice" is a
 * compile error rather than a test someone remembers to write.
 */
export type ReadScope = (typeof READ_SCOPES)[number];

/** The vocabulary of refusals. Stable strings — software branches on these. */
export type PrincipalErrorCode =
  | 'token_in_query'
  | 'token_malformed'
  | 'token_unknown'
  | 'token_revoked'
  | 'token_expired'
  /** 0259: the token is sound; its account is suspended by Convertlyft. */
  | 'account_suspended'
  | 'missing_scope'
  | 'creator_not_member'
  /** 0534 (CVL-648): an Ask step credential whose creator no longer holds ai_spend. */
  | 'ask_right_removed'
  | 'press_token_rest'
  | 'press_refused'
  | 'workspace_mismatch'
  | 'owner_role_required'
  | 'key_invalid'
  | 'key_revoked'
  | 'key_scope_unavailable'
  | 'session_required'
  | 'session_forbidden'
  /** CVL-388 R-DONE-c2: a write by the QA account to any workspace but the QA one. */
  | 'qa_workspace_only';

export type ApiPrincipal =
  | { kind: 'session'; userId: string; role: MemberRole }
  | { kind: 'workspace_key' }
  /** CVL-180: `expiresAt` is carried because `cvl_whoami` answers "when does
   *  this credential stop working" — the one question whose absence turns
   *  every expiry into a support ticket. It is already public
   *  (`PublicApiToken`), so nothing new leaves the token module. */
  | { kind: 'pat'; tokenId: string; name: string; expiresAt: string };

export interface ResolvedPrincipal {
  workspaceId: string;
  scopes: readonly ApiScope[];
  principal: ApiPrincipal;
  /** Audit/quota identity. Never a credential value. */
  credential: string;
  /**
   * CVL-758 (owner Q107): an Ask step credential, from the `ask_step_id` that only ask_mint_step_credential (0534)
   * writes, never from anything the caller sends. Its reads count the site's own days (its report zone); every other
   * credential keeps the owner's 2026-10-16 rule, UTC days on the API and MCP.
   */
  askStep?: true;
  /**
   * CVL-770 S24 (security review of #2141, H1 + item 3): a press token, its one call checked and spent at the choke point
   * below. `tagUntrusted` (H2): what the call stores was shaped by other people's text.
   */
  press?: { tokenId: string; tagUntrusted: boolean };
}

/**
 * CVL-770 S24: how a caller may let a press token through the choke point. ONLY the MCP transport passes `press`, for
 * the one tools/call: checked and spent here, its seat right checked here too, and the transport reuses this result
 * for the rest of that request (the token is spent, so it cannot be resolved again). Any other caller (every REST
 * route, tools/list, initialize) passes nothing: refused.
 */
export interface PressCallOptions {
  press?: { tool: unknown; args: unknown };
}

export type PrincipalResult =
  | ({ ok: true } & ResolvedPrincipal)
  | {
      ok: false;
      status: 400 | 401 | 403;
      error: string;
      code: PrincipalErrorCode;
      challenge?: string;
    };

/** verifyApiToken's reason word → the code a caller branches on. */
const TOKEN_FAILURE_CODES = {
  malformed: 'token_malformed',
  unknown: 'token_unknown',
  revoked: 'token_revoked',
  expired: 'token_expired',
  suspended: 'account_suspended',
} as const satisfies Record<string, PrincipalErrorCode>;

/**
 * The RFC 6750 challenge. Two shapes, decided by which host was addressed:
 *
 *   MCP host  — carries the RFC 9728 `resource_metadata` pointer, which is how
 *               an MCP client discovers what this server is without being
 *               configured. CVL-180 now SERVES the document that pointer names
 *               (`app/api/well-known/oauth-protected-resource/`), so this is no
 *               longer a promise about a later phase.
 *   REST host — scope only. There is no metadata document on the apex, and a
 *               pointer to a 404 teaches a client nothing while looking like
 *               it teaches it something.
 *
 * The host comes from the REQUEST, never from a fixed base: the same code
 * serves localhost, preview deployments and both production hosts.
 */
function challengeFor(required: ApiScope | readonly ApiScope[], url: URL): string {
  // RFC 6750 §3: `scope` is a space-delimited list. A route that needs two
  // scopes must say both, or a client that mints exactly what it was told
  // comes back and eats a 403.
  //
  // CVL-180: an EMPTY list is the MCP transport, which authenticates without
  // demanding a scope because each tool demands its own. Telling that caller
  // `scope=""` would have it mint a token that can read nothing, so it is told
  // the whole read vocabulary instead.
  const asked = typeof required === 'string' ? [required] : required;
  const scope = (asked.length > 0 ? asked : ADVERTISED_SCOPES).join(' ');
  // The host gate and the RFC 9728 §3.1 path-inserted pointer both live in
  // `mcpChallenge` now, so there is one builder rather than two agreeing by
  // hand. This function's remaining job is the scope vocabulary above.
  return mcpChallenge(url, scope);
}

/**
 * A credential is bound to one workspace. When the caller ALSO names one — the
 * MCP door will, because a multi-workspace agent has to say where it is
 * reading — a mismatch is refused rather than quietly served from the
 * credential's own tenant. Silently ignoring an explicit cross-tenant request
 * is the failure mode where an agent reports client A's numbers as client B's.
 */
function workspaceMismatch(url: URL, workspaceId: string): boolean {
  const requested = url.searchParams.get('workspace_id');
  return requested !== null && requested !== '' && requested !== workspaceId;
}

const CROSS_TENANT = {
  ok: false,
  status: 403,
  error: 'this credential cannot read the requested workspace',
  code: 'workspace_mismatch',
} as const;

/**
 * CVL-180. "Authenticate this caller; demand no particular scope."
 *
 * The MCP transport is the one caller that needs it: a token holding only
 * `issues:read` must still be able to connect and list tools, and each tool
 * then demands its own scopes from the principal already resolved. Demanding a
 * scope at the door would make the door narrower than every tool behind it.
 *
 * The non-empty guard that matters is untouched: `authenticateReader` is still
 * typed to a non-empty list of `ReadScope`, and every report route reaches the
 * resolver through it, so no route can silently ask for nothing.
 */
export const NO_SCOPE_REQUIRED: readonly ApiScope[] = [];

export async function resolvePrincipal(
  req: Request,
  url: URL,
  requiredScopes: ApiScope | readonly ApiScope[],
  pressCall: PressCallOptions = {},
): Promise<PrincipalResult> {
  // A route may name more than one scope when its body carries more than one
  // data class — `reports/kpi` answers with the session rollup AND revenue AND
  // the vitals p75. EVERY named scope must be held. Resolved ONCE for all of
  // them: resolving per scope re-ran the whole credential check, including
  // `touchApiToken`, which is a write.
  const needed: readonly ApiScope[] = typeof requiredScopes === 'string' ? [requiredScopes] : requiredScopes;
  // A PAT is header-only. `readerKeyFromRequest` accepts `?workspace_key=` for
  // the legacy sk_ path, and a URL lands in access logs, Referer headers and
  // browser history — so a token presented there is refused outright rather
  // than authenticated and quietly leaked. The sk_ query path is unchanged.
  //
  // CVL-301 — KEYED ON THE VALUE'S SHAPE, NOT ON THE PARAMETER'S NAME.
  //
  // This read `workspace_key` alone, because that is the one parameter the
  // legacy reader path accepts. Measured against production, that made
  // `token_in_query` a code we publish and almost never emit: nine other names
  // — `?token=`, `?api_key=`, `?access_token=` among them — answered `401
  // session_required`, "authentication required". No name authenticated and no
  // refusal echoed the secret, so this was never a bypass; it was the wrong
  // diagnosis handed to a caller who HAD sent a credential, pointing them at
  // cookies and sessions instead of at the string in their URL. And `llms.txt`
  // tells that caller to branch on the code.
  //
  // A name list would have been the same defect with more entries — the next
  // name is always the one nobody enumerated. `looksLikePat` is the `cvl_pat_`
  // prefix, which nothing else in a URL wears, so the scan is over VALUES. An
  // `sk_` secret key is not that shape and is untouched wherever it appears.
  for (const value of url.searchParams.values()) {
    if (!looksLikePat(value)) continue;
    return {
      ok: false,
      status: 400,
      // Unchanged, deliberately: the same message and the same code the
      // document already publishes, now reachable from every parameter. It
      // names neither the value nor the parameter — the value is already in
      // the access log and repeating it in the body doubles the exposure.
      error: 'an api token travels in the Authorization header, never in a URL',
      code: 'token_in_query',
    };
  }

  // A PRESENTED Authorization header is answered here, always. If the caller
  // sent one and it does not parse as `Bearer <credential>` — an empty
  // credential, `Token ...`, `Basic ...` — the answer is a refusal, NOT a
  // fall-through to the cookie. Falling through is how a revoked-token holder
  // debugging in a logged-in browser tab, or an integration that sends `Token`
  // instead of `Bearer`, gets a 200 attributed to the wrong principal: the read
  // succeeds, and nobody can tell which credential served it.
  //
  // NO SCHEME IS EXEMPT, including `Basic`. The site-wide Basic-auth wall in
  // middleware.ts strips its own header once it has checked it, so nothing
  // downstream ever has to know which Authorization values were the wall's.
  if (authorizationPresented(req) && bearerFromRequest(req) === null) {
    return {
      ok: false,
      status: 401,
      error: 'the Authorization header must read: Bearer <credential>',
      code: 'token_malformed',
      challenge: challengeFor(needed, url),
    };
  }

  const presented = readerKeyFromRequest(req, url);

  if (presented !== null && presented !== '') {
    if (looksLikePat(presented)) {
      const driver = (await getDb()).rawDriver();
      const verdict = await verifyApiToken(driver, presented);
      if (!verdict.ok) {
        return {
          ok: false,
          // 0259: a suspended account's token is sound and refused: 403, said as itself.
          status: verdict.reason === 'suspended' ? 403 : 401,
          // S4 (D22): an expired token says where to renew, not just that it aged out.
          error: verdict.reason === 'expired' ? TOKEN_EXPIRED_MESSAGE
            : verdict.reason === 'suspended' ? ACCOUNT_SUSPENDED_MESSAGE : `api token ${verdict.reason}`,
          code: TOKEN_FAILURE_CODES[verdict.reason],
          challenge: challengeFor(needed, url),
        };
      }
      const { token } = verdict;
      // CVL-770 S24, THE ONE CHOKE POINT (security review of #2141, item 3): a press token is refused everywhere except
      // the one MCP tools/call it was pressed for, checked and spent here (ask_press_token_check), before any scope,
      // seat or route sees it.
      let press: { tokenId: string; tagUntrusted: boolean } | undefined;
      if (token.ask_press_id) {
        if (!pressCall.press) return { ok: false, ...PRESS_TOKEN_REST };
        const checked = await pressTokenCheck(driver, presented, pressCall.press.tool, pressCall.press.args);
        if (!checked.ok) return { ok: false, ...pressRefused(checked.code) };
        press = { tokenId: token.token_id, tagUntrusted: checked.tagUntrusted };
      }
      const missing = needed.filter((scope) => !holdsScope(token.scopes, scope));
      if (missing.length > 0) {
        return {
          ok: false,
          status: 403,
          error: `this token is missing the ${missing.join(' and the ')} scope`,
          code: 'missing_scope',
        };
      }
      if (workspaceMismatch(url, token.workspace_id)) return CROSS_TENANT;
      // A token cannot outlive its creator's membership: the person who could
      // read this data is the reason the token can.
      const seat = await getMembership(driver, token.workspace_id, token.created_by);
      if (!seat) {
        return {
          ok: false,
          status: 403,
          error: 'the account that created this token is no longer a member of the workspace',
          code: 'creator_not_member',
        };
      }
      // AN ASK STEP CREDENTIAL (0534, CVL-648) reads only while its creator still holds ai_spend: the one check both
      // doors run (askStepRefusal, CVL-649 S5.1); ASK_MCP_URL's host serves the MCP door from this route.
      const stepRefusal = askStepRefusal(token, seat);
      if (stepRefusal) return { ok: false, ...stepRefusal };
      // TEAM-INVITES Q29: a write scope needs the RIGHT it belongs to, held by
      // the creator right now — the Owner holds every right.
      // A press token's own write scope is checked against the seat here, on this call (its one call: the transport
      // reuses this result, never resolving the spent token again).
      const writeNeeded: readonly ApiScope[] = press ? [...needed, ...token.scopes] : needed;
      const writeBlocked = writeNeeded.some((scope) => {
        if (!isWriteScope(scope)) return false;
        const right = rightForWriteScope(scope);
        return right === 'owner' ? seat.role !== 'owner' : !can(seat, right);
      });
      if (writeBlocked) {
        return {
          ok: false,
          status: 403,
          error: 'workspace owner role required',
          code: 'owner_role_required',
        };
      }
      // [removed when published: a note that named a real site or a private business detail]
      const qa = writeNeeded.some(isWriteScope) ? await qaCreatorWriteRefusal(driver, token.created_by, token.workspace_id) : null;
      if (qa) return { ok: false, status: 403, error: qa, code: 'qa_workspace_only' };
      await touchApiToken(driver, token.id, new Date().toISOString());
      // CVL-177. The demo token needs no new ApiPrincipal kind: `credential`
      // is already a scheme-prefixed audit identity, and quota.ts's
      // `bucketsFor` was written a ticket ago to key its demo buckets off
      // exactly this prefix (packages/db/src/quota-ceilings.ts).
      const credential = token.is_demo
        ? `${DEMO_CREDENTIAL_PREFIX}${token.token_id}`
        : `pat:${token.token_id}`;
      return {
        ok: true,
        workspaceId: token.workspace_id,
        scopes: token.scopes,
        principal: {
          kind: 'pat',
          tokenId: token.token_id,
          name: token.name,
          expiresAt: token.expires_at,
        },
        credential,
        ...(token.ask_step_id ? { askStep: true as const } : {}),
        ...(press ? { press } : {}),
      };
    }

    const found = await (await getDb()).findWorkspaceByKey(presented);
    if (!found || found.keyType === 'public') {
      return {
        ok: false,
        status: 401,
        error: 'a valid secret_key is required to read',
        code: 'key_invalid',
        challenge: challengeFor(needed, url),
      };
    }
    if (found.revoked) {
      return {
        ok: false,
        status: 403,
        error: 'workspace secret key has been revoked',
        code: 'key_revoked',
      };
    }
    // CVL-1090: a suspended account's secret key is refused, as its api tokens are (0259, verifyApiToken).
    if (await accountSuspension((await getDb()).rawDriver(), found.workspace.id)) {
      return { ok: false, status: 403, error: ACCOUNT_SUSPENDED_MESSAGE, code: 'account_suspended' };
    }
    const beyondKey = needed.filter((scope) => !(READ_SCOPES as readonly ApiScope[]).includes(scope));
    if (beyondKey.length > 0) {
      return {
        ok: false,
        status: 403,
        error: `the workspace secret key cannot ${beyondKey.join(' or ')} — mint an api token with that scope`,
        code: 'key_scope_unavailable',
      };
    }
    if (workspaceMismatch(url, found.workspace.id)) return CROSS_TENANT;
    return {
      ok: true,
      workspaceId: found.workspace.id,
      scopes: READ_SCOPES,
      principal: { kind: 'workspace_key' },
      credential: `sk:${found.workspace.id}`,
    };
  }

  // CVL-340 Story 11: a READ may name its workspace with `?ws=`, as the dashboard does (it never mints a
  // cvl_session). The parameter only selects: authorizeWorkspace still requires the account cookie and a
  // membership row for that exact workspace. Writes keep the session's workspace.
  const authz = needed.some(isWriteScope)
    ? await authorizeSessionWorkspace(req, 'owner')
    : await authorizeNamedWorkspace(req, 'member');
  if (!authz.ok) {
    return {
      ...authz,
      code: authz.status === 401 ? 'session_required' : 'session_forbidden',
      challenge: challengeFor(needed, url),
    };
  }
  if (workspaceMismatch(url, authz.workspaceId)) return CROSS_TENANT;
  return {
    ok: true,
    workspaceId: authz.workspaceId,
    scopes: READ_SCOPES,
    principal: { kind: 'session', userId: authz.account.userId, role: authz.role },
    credential: `session:${authz.account.userId}`,
  };
}

/**
 * ponytail: the write branches above (`owner_role_required`,
 * `key_scope_unavailable`) cannot fire in this slice — `authenticateReader` is
 * typed to `ReadScope`, so no route can ask for a write scope, and nothing
 * else calls `resolvePrincipal` yet. They are here because the write tools
 * land on this same seam in phase 3 and the alternative is deciding "may this
 * credential write" in whichever route gets there first. Upgrade path: when
 * the first write route ships, it calls `resolvePrincipal` directly with an
 * `ApiScope` and these branches get their own tests.
 */
