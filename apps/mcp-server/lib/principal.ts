/**
 * WHO IS CALLING, decided once per request, for both doors on this server.
 *
 * Ported from `.archive/web/lib/principal.ts`, minus everything that decided a
 * principal from a COOKIE. That subtraction is the point of this file and not
 * an omission: the archive resolver served a Next app where the same function
 * answered for a signed-in browser and for an agent, so it carried a session
 * arm, a cross-tenant check for that arm, an `sk_` workspace-key arm, and a
 * query-parameter credential path for the legacy reader. This server has one
 * kind of caller — a machine holding a PAT — so it accepts exactly that and
 * refuses everything else by construction rather than by ordering.
 *
 * The consequence is worth stating plainly because it is a security property
 * and not a simplification: THERE IS NO CODE PATH IN THIS PROCESS THAT READS A
 * COOKIE. The archive had to argue, in a long comment, that its MCP door made
 * no cookie decision; here the claim is that the resolver has no cookie arm to
 * reach. A browser session is not a credential for this server, and the reason
 * it cannot become one is that nothing here knows how to read one.
 *
 * The caller on the other side of this seam is software. "403" alone ends in
 * "ask a human"; `token_expired` ends in "mint a new one". That is why every
 * refusal carries a stable `code` and why the vocabulary below is copied
 * across unchanged — `llms.txt` tells callers to branch on these strings, so
 * renaming one is a breaking change to a published contract.
 */
import {
  ACCOUNT_SUSPENDED_MESSAGE,
  isWriteScope,
  looksLikePat,
  patTokenId,
  verifyApiToken,
  type ApiScope,
  type ApiTokenFailure,
} from '../../../packages/db/src/api-tokens';
import { can, getMembership, rightForWriteScope, type Membership } from '../../../packages/db/src/members';
import { askStepRefusal } from '../../../packages/db/src/ask-step-credential';
import { PRESS_WRONG_DOOR } from '../../../packages/db/src/ask-press';
import type { PgDriver } from '../../../packages/db/src/driver';
import { TOKEN_EXPIRED_MESSAGE } from '../../../packages/db/src/token-expiry';
import { qaCreatorWriteRefusal } from '../../web/qa-write-guard.mjs';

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
  /** The token HOLDS the scope and its creator's role will not let it be
   *  exercised. Added rather than folded into `missing_scope` because the two
   *  have opposite remedies: one is "mint a token with the scope", which this
   *  caller has already done and would do again forever, and the other is "ask
   *  the owner". A published vocabulary can gain a word; it must not change
   *  what one already means. */
  | 'member_cannot_write'
  | 'creator_not_member'
  /** CVL-648 (0534): an Ask step credential whose creator no longer holds ai_spend. */
  | 'ask_right_removed'
  | 'press_wrong_door'
  | 'workspace_mismatch'
  | 'credential_kind_not_accepted';

const TOKEN_FAILURE_CODES: Record<ApiTokenFailure, PrincipalErrorCode> = {
  malformed: 'token_malformed',
  unknown: 'token_unknown',
  revoked: 'token_revoked',
  expired: 'token_expired',
  suspended: 'account_suspended',
};

/**
 * `expiresAt` is carried because `cvl_whoami` answers "when does this
 * credential stop working" — the one question whose absence turns every expiry
 * into a support ticket. It is already public on the token row, so nothing new
 * leaves the token module.
 */
export interface PatPrincipal {
  kind: 'pat';
  tokenId: string;
  name: string;
  expiresAt: string;
  isDemo: boolean;
}

export interface ResolvedPrincipal {
  workspaceId: string;
  /**
   * WHAT THIS CREDENTIAL MAY ACTUALLY EXERCISE — not what its row carries.
   *
   * The two differ when the person who minted it is a `member`, because
   * `member` is read-only. Publishing the EFFECTIVE list rather than the stored
   * one is what makes the role rule structural instead of a check somebody has
   * to remember: `rest.ts` and `dispatch.ts` both refuse by comparing what a
   * route or a tool needs against this array, and neither of them contains the
   * role rule or needs to.
   */
  scopes: readonly ApiScope[];
  /**
   * The write scopes the row carries that the creator's role withholds.
   *
   * OPTIONAL, and deliberately so: `ToolContext` is derived from this
   * interface, and the in-process Ask seat in `apps/connect-server/lib/
   * ask-tools.ts` builds one as an object literal. Making this required would
   * make that literal a type error in a service this change does not touch.
   * `resolvePrincipal` always sets it; nothing enforces anything from it — it
   * exists so a refusal can name the real cause and so `cvl_whoami` can tell a
   * caller why a scope it can see on its own token will not work.
   */
  withheldScopes?: readonly ApiScope[];
  /** The seat of the person who created this token — what `cvl_ask`'s writes
   *  are checked against (ask-tools.ts). Optional for the same reason as above. */
  seat?: Membership;
  principal: PatPrincipal;
  /** CVL-758 (owner Q107): an Ask step credential, from the `ask_step_id` only ask_mint_step_credential (0534) writes;
   *  its reads count the site's own days. Every other credential: UTC days (owner 2026-10-16). */
  askStep?: true;
  /** Audit and quota identity. NEVER a credential value — `pat:<token_id>`,
   *  and `token_id` is the half of the token stored in the clear precisely so
   *  a row can name a credential without holding one. */
  credential: string;
}

export type PrincipalResult =
  | ({ ok: true } & ResolvedPrincipal)
  | {
      ok: false;
      status: 400 | 401 | 403;
      error: string;
      code: PrincipalErrorCode;
    };

export const NO_SCOPE_REQUIRED: readonly ApiScope[] = [];

/**
 * A credential was PRESENTED in the Authorization header — whatever its shape.
 *
 * `headers.get(...) !== null` is not this predicate and the difference is a
 * real defect the archive records: an empty or whitespace-only Authorization
 * value makes `has()` true while every resolver treats it as no credential at
 * all, so the gate and the resolver disagreed on exactly one input class and
 * that class fell through. Trimmed length is what both sides agree on.
 */
export function authorizationPresented(headers: Headers): boolean {
  return (headers.get('authorization') ?? '').trim().length > 0;
}

/** The bearer credential, or null when the header is absent or not `Bearer x`. */
export function bearerFrom(headers: Headers): string | null {
  const raw = (headers.get('authorization') ?? '').trim();
  if (raw.length === 0) return null;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(raw);
  return match ? (match[1] ?? null) : null;
}

/**
 * The refusal codes that name a credential the database CONFIRMED exists.
 *
 * The gate is here rather than at either call site, which is the point: a
 * SYNTACTIC token id is not an identity. `patTokenId` reads the id straight out
 * of the presented string, so `cvl_pat_<any 12 hex>_<any 64 hex>` yields one
 * without any token existing — and an anonymous caller who could make an audit
 * row that way would have an unbounded, unbudgeted, unprunable row source
 * keyed on ids they invent. `token_unknown` and `token_malformed` are absent
 * for exactly that reason: those are the two verdicts that mean "no such
 * credential". The three below mean "a real row, refused".
 */
const VERIFIED_REFUSALS = new Set<PrincipalErrorCode>([
  'token_revoked',
  'token_expired',
  'account_suspended',
  'missing_scope',
  'member_cannot_write',
  'creator_not_member',
  'ask_right_removed',
  'press_wrong_door',
  'workspace_mismatch',
]);

/**
 * The credential to attribute a REFUSAL to, or null when there is none to name.
 *
 * `PrincipalResult`'s failure arm carries no credential by design — no refusal
 * body ever echoes one — so the trail re-derives the id from the presented
 * value rather than from the verdict.
 */
export function refusedCredential(headers: Headers, code: PrincipalErrorCode): string | null {
  if (!VERIFIED_REFUSALS.has(code)) return null;
  const bearer = bearerFrom(headers);
  const id = bearer !== null ? patTokenId(bearer) : null;
  return id !== null ? `pat:${id}` : null;
}

/**
 * WHAT ROLE the creator of this token still holds in the workspace it reads,
 * or null if they hold none.
 *
 * IT USED TO ANSWER A BOOLEAN AND THAT WAS THE DEFECT. The query already
 * selected `role`; the function returned `rows.length > 0` and discarded the
 * value. So a check that read like an authorization check was only ever a
 * membership check, and a token minted by a `member` — who is read-only by the
 * rule Phase 2 decided — exercised `memory:write` and `operator:run` exactly as
 * an owner's token did. Two callers, two doors, one silently missing rule.
 *
 * `getMembershipRole` rather than the local query it used to run: that function
 * is the one place this product decides what a role row means, it already
 * narrows its driver to `{ query }` for precisely this kind of caller, and a
 * second copy here is how "member" comes to mean two things.
 */
async function creatorRole(
  db: PgDriver,
  workspaceId: string,
  createdBy: string,
): Promise<Membership | null> {
  // The whole seat, not just its role: since TEAM-INVITES S2 a write scope is
  // exercisable by the RIGHT it belongs to, and rights live on the seat.
  return getMembership(db, workspaceId, createdBy);
}

/**
 * Resolve the caller, demanding `requiredScopes` (every one of them).
 *
 * A route may name more than one scope when its body carries more than one
 * data class — the KPI answer holds the session rollup AND revenue. EVERY
 * named scope must be held, and the credential is resolved ONCE for all of
 * them: resolving per scope re-ran the whole check, `touchApiToken` included,
 * which is a write.
 */
export async function resolvePrincipal(
  db: PgDriver,
  headers: Headers,
  url: URL,
  requiredScopes: ApiScope | readonly ApiScope[],
): Promise<PrincipalResult> {
  const needed: readonly ApiScope[] =
    typeof requiredScopes === 'string' ? [requiredScopes] : requiredScopes;

  // A CREDENTIAL IN A URL IS REFUSED, NOT AUTHENTICATED.
  //
  // A URL lands in access logs, `Referer` headers and browser history, and our
  // own RFC 9728 document says `bearer_methods_supported: ["header"]` — a door
  // that authenticated a URL credential would make that document a claim
  // rather than a fact.
  //
  // KEYED ON THE VALUE'S SHAPE, NOT ON THE PARAMETER'S NAME, and the archive
  // measured why: reading one known parameter name made this code publishable
  // and almost never emitted, because nine other names a caller might pick
  // (`?token=`, `?api_key=`, `?access_token=`) fell through to a generic
  // "authentication required". No name authenticated, so this was never a
  // bypass — it was the wrong diagnosis handed to a caller who HAD sent a
  // credential. A name list would be the same defect with more entries: the
  // next name is always the one nobody enumerated. `looksLikePat` is the
  // `cvl_pat_` prefix, which nothing else in a URL wears, so the scan is over
  // VALUES.
  for (const value of url.searchParams.values()) {
    if (!looksLikePat(value)) continue;
    return {
      ok: false,
      status: 400,
      // Names neither the value nor the parameter. The value is already in the
      // access log; repeating it in the body doubles the exposure.
      error: 'an api token travels in the Authorization header, never in a URL',
      code: 'token_in_query',
    };
  }

  const presented = bearerFrom(headers);

  // A PRESENTED Authorization header is answered here, always. A header that
  // does not parse as `Bearer <credential>` — an empty credential, `Token ...`,
  // `Basic ...` — is a refusal, never a fall-through. There is nothing to fall
  // through TO on this server, and saying so with a distinct code is what turns
  // "my integration sends `Token`" from a silent 401 into a one-line fix.
  if (presented === null) {
    return {
      ok: false,
      status: 401,
      error: 'the Authorization header must read: Bearer <credential>',
      code: 'token_malformed',
    };
  }

  // AND THE CREDENTIAL MUST BE A PAT.
  //
  // `sk_` workspace keys are the other credential shape this product mints,
  // and they are the legacy full-tenant reader: one string that reads
  // everything, with no scopes, no expiry and no per-token revocation. This
  // door does not accept one. Refusing by SHAPE rather than by asking the
  // database means an `sk_` never reaches a lookup here at all.
  //
  // Fails CLOSED against a credential kind that does not exist yet: when OAuth
  // lands, this predicate is widened deliberately rather than having already
  // admitted it.
  if (!looksLikePat(presented)) {
    return {
      ok: false,
      status: 401,
      error:
        'this door takes an api token in the Authorization header — a workspace secret key is not a credential for it',
      code: 'credential_kind_not_accepted',
    };
  }

  const verdict = await verifyApiToken(db, presented);
  if (!verdict.ok) {
    return {
      ok: false,
      // 0259: a suspended account's token is sound and refused: 403, said as itself.
      status: verdict.reason === 'suspended' ? 403 : 401,
      // S4 (D22): an expired token says where to renew, not just that it aged out.
      error: verdict.reason === 'expired' ? TOKEN_EXPIRED_MESSAGE
        : verdict.reason === 'suspended' ? ACCOUNT_SUSPENDED_MESSAGE : `api token ${verdict.reason}`,
      code: TOKEN_FAILURE_CODES[verdict.reason],
    };
  }

  const { token } = verdict;
  // CVL-770 S24 (Orch's security pass on #2154, MEDIUM 2): this door never executes a write (it drafts one for the
  // owner), so a press token here would be spent for nothing and its change drafted without H2's tag. Every press token is
  // refused here, before any check could spend it; only the live door (the archived route) runs a press.
  if (token.ask_press_id) return { ok: false, ...PRESS_WRONG_DOOR };

  // A caller may name a workspace explicitly. If it names one the credential
  // is not for, that is a refusal and not a silent redirect to the one the
  // token holds — a caller that thinks it read workspace A while reading
  // workspace B is the worst possible outcome on a data door.
  const asked = url.searchParams.get('workspace_id') ?? url.searchParams.get('ws');
  if (asked !== null && asked !== '' && asked !== token.workspace_id) {
    return {
      ok: false,
      status: 403,
      error: 'this credential is not for that workspace',
      code: 'workspace_mismatch',
    };
  }

  // THE MEMBERSHIP READ MOVED AHEAD OF THE SCOPE CHECK, and the order is the
  // fix rather than a tidy-up. The role decides which of the token's scopes are
  // exercisable, so a scope check run before it is a check against the wrong
  // list — which is exactly how a member's `memory:write` used to pass.
  const seat = await creatorRole(db, token.workspace_id, token.created_by);
  if (seat === null) {
    return {
      ok: false,
      status: 403,
      error:
        'the person who created this token is no longer a member of the workspace, so the token no longer reads it',
      code: 'creator_not_member',
    };
  }

  // AN ASK STEP CREDENTIAL (0534, CVL-648) reads only while its creator still holds ai_spend: the one check both
  // doors run on every call (askStepRefusal, CVL-649 S5.1).
  const stepRefusal = askStepRefusal(token, seat);
  if (stepRefusal) return { ok: false, ...stepRefusal };

  // A WRITE SCOPE NEEDS ITS RIGHT (TEAM-INVITES Q29). The Owner holds every
  // right; any other seat exercises a write scope only while the right that
  // scope belongs to is ticked. The scopes on the row survive — unticking is not
  // a revocation, and the reads keep working — but a write the seat cannot do is
  // not exercisable, so it is not published as held.
  // [removed when published: a note that named a real site or a private business detail]
  // other its write scopes are withheld (refused below and by dispatch.ts) and its reads keep working.
  const qa = token.scopes.some(isWriteScope) ? await qaCreatorWriteRefusal(db, token.created_by, token.workspace_id) : null;
  const withheld = token.scopes.filter(
    (scope) =>
      isWriteScope(scope) &&
      (qa !== null || (() => {
        const needed = rightForWriteScope(scope);
        return needed === 'owner' ? seat.role !== 'owner' : !can(seat, needed);
      })()),
  );
  const effective = token.scopes.filter((scope) => !withheld.includes(scope));

  const missing = needed.filter((scope) => !effective.includes(scope));
  if (missing.length > 0) {
    // WHICH REFUSAL depends on WHY it is missing, because the two remedies are
    // opposite. A scope the token never had is "mint one that has it". A scope
    // the token HAS and the role withholds is "ask the owner" — and telling
    // that caller to mint a token would send them round a loop that cannot end.
    const blocked = missing.filter((scope) => withheld.includes(scope));
    if (blocked.length === missing.length) {
      return {
        ok: false,
        status: 403,
        error: `this token carries the ${blocked.join(' and the ')} scope, but the member who created it does not have the right that write needs in this workspace. The owner can tick that right for them, or create the credential that writes.`,
        code: 'member_cannot_write',
      };
    }
    return {
      ok: false,
      status: 403,
      error: `this token is missing the ${missing.join(' and the ')} scope`,
      code: 'missing_scope',
    };
  }

  return {
    ok: true,
    workspaceId: token.workspace_id,
    scopes: effective,
    withheldScopes: withheld,
    seat,
    credential: `pat:${token.token_id}`,
    principal: {
      kind: 'pat',
      tokenId: token.token_id,
      name: token.name,
      expiresAt: token.expires_at,
      isDemo: token.is_demo,
    },
    ...(token.ask_step_id ? { askStep: true as const } : {}),
  };
}
