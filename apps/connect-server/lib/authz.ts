import type http from 'node:http';
import type { EnvMap } from './config.ts';
import type { PgDriver } from './connections-store.ts';
import { readAccount, type Account } from './account.ts';
import { isReadMethod, verifyViewAs, viewAsCookie, viewAsKey } from '../../web/view-as.mjs';
import { qaWriteRefusal } from '../../web/qa-write-guard.mjs';
import {
  getMembership,
  refusal,
  type MemberRole,
  type Membership,
  type Requirement,
} from '../../../packages/db/src/members.ts';
import { mfaGate } from '../../../packages/db/src/mfa.ts';
import { captureSignalThrottled } from '../../../packages/db/src/server-errors.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * THE ROLE GATE for connect-server — `(user, workspace) -> role`, refusing 401
 * unauthenticated, 403 non-member, 403 member-when-owner-required.
 *
 * SEMANTICALLY IDENTICAL TO `.archive/web/lib/auth.ts:68` `authorizeWorkspace`,
 * deliberately and to the letter, including the three refusal sentences. That
 * function is the target model of `docs/DESIGN.md` §7.2 and is already correct;
 * the whole point of matching it is that the two layers CANNOT disagree about
 * who may write to a workspace. If one of them ever has to change, both change.
 *
 * The membership read is `packages/db`'s own `getMembershipRole` rather than a
 * second copy of the query. `workspace_members.user_id` is nullable since
 * migration 0007, and a legacy email-only row binds no account and therefore
 * grants nothing — that rule lives in one place and is inherited here.
 *
 * THIS REPLACED `X-Owner-Token`, which is now deleted rather than bypassed
 * (`docs/DESIGN.md` §7.2). There is no shared-secret gate at `server.ts` any
 * more, so this call IS the authorization on every route that makes it — and a
 * route that forgets it is open, with nothing behind it. Holding the secret only
 * ever proved somebody held the secret; it never proved who they were.
 *
 * ONE CONSEQUENCE OF MOVING THE REFUSAL INSIDE THE ROUTE: a route must parse the
 * workspace before it can ask about membership, so a MALFORMED request now reads
 * 400 where the old service-wide gate answered 401. That leaks nothing — the
 * parse is `UUID_RE` against the caller's own input, with no database read — but
 * it means a refusal test has to send a well-formed request or it is testing the
 * parser rather than the gate.
 *
 * THIS IS NOT `assertSameOrigin`, which fails OPEN when both headers are absent
 * and is CSRF protection, not authorization (`docs/design/AUTHZ-INVENTORY.md`
 * §11).
 */

export type Authz =
  | { ok: true; workspaceId: string; account: Account; role: MemberRole; membership: Membership }
  | { ok: false; status: 400 | 401 | 403; error: string };

export type RequireRole = (
  req: http.IncomingMessage,
  workspaceId: string,
  required: Requirement,
) => Promise<Authz>;

/** Every workspace this request's account is an auth-bound member of. */
export type MemberWorkspaces = (req: http.IncomingMessage) => Promise<
  { ok: true; account: Account; workspaceIds: string[] } | { ok: false; status: 401; error: string }
>;

export interface AuthzDeps {
  store: PgDriver;
  env: EnvMap;
}

/**
 * Account + membership gate for a KNOWN workspace id: the request must carry a
 * verified `__Host-cvl_account` cookie AND that account must hold an auth-bound
 * `workspace_members` row. `required = 'owner'` additionally rejects the
 * read-only member role with 403.
 */
export function createRequireRole({ store, env }: AuthzDeps): RequireRole {
  return async (req, workspaceId, required) => {
    // Routes parse the id first; this is the backstop for one that forgets, so a
    // malformed id is a 400 here rather than a Postgres uuid error (a 500).
    if (!UUID_RE.test(workspaceId)) return { ok: false, status: 400, error: 'invalid workspace id' };
    // Admin A7 (decisions §4): while a view-as cookie is present it is the only
    // identity — the admin, reading one workspace as a read-only seat. Never a
    // write, never an owner-only or right-gated read.
    if (viewAsCookie(req)) return viewAsRole(req, workspaceId, required);
    const account = await readAccount(req, env, store);
    if (!account) {
      return { ok: false, status: 401, error: 'authentication required' };
    }
    // TEAM-INVITES S2: `required` may now name a RIGHT, and `refusal` is the one
    // place that decides — a seat with the right ticked passes where only the
    // Owner used to.
    const membership = await getMembership(store, workspaceId, account.userId);
    // Spine PR4: asking for a workspace you are not in is a security signal (20 in 15 min pages,
    // ops-alerts-checks.ts). A member refused a right is the product working, and is not counted.
    if (!membership) captureSignalThrottled('connect', 'authz.cross_workspace_refused', {}, { warning: true });
    const error = refusal(membership, required);
    if (error || !membership) {
      return { ok: false, status: 403, error: error ?? 'not a member of this workspace' };
    }
    // Admin A7 (R16): a soft-suspended account reads only; a locked one, nothing.
    const [row] = await store.query<{ kind: string | null }>('SELECT cvl_account_suspension($1) AS kind', [workspaceId]);
    if (row?.kind === 'lock') return { ok: false, status: 403, error: 'account_locked' };
    if (row?.kind === 'soft' && !isReadMethod(req.method)) return { ok: false, status: 403, error: 'account_suspended' };
    // [removed when published: a note that named a real site or a private business detail]
    const qa = isReadMethod(req.method) ? null : qaWriteRefusal(account.email, workspaceId);
    if (qa) return { ok: false, status: 403, error: qa };
    // H7 (SPEED-SCALE-BUILD): an owner changing billing, the team or API tokens
    // needs a session that passed the second factor. The word is the signal the
    // app reads, like 'account_locked' above.
    const mfa = mfaGate({
      aal: account.aal,
      role: membership.role,
      email: account.email,
      required,
      method: req.method ?? 'GET',
      ownerEmail: env.OWNER_EMAIL,
    });
    if (mfa) return { ok: false, status: 403, error: mfa };
    return { ok: true, workspaceId, account, role: membership.role, membership };
  };

  async function viewAsRole(req: http.IncomingMessage, workspaceId: string, required: Requirement): Promise<Authz> {
    if (!isReadMethod(req.method)) return { ok: false, status: 403, error: 'view_as_read_only' };
    const claims = verifyViewAs(viewAsCookie(req) ?? '', viewAsKey(env));
    if (!claims) return { ok: false, status: 401, error: 'authentication required' };
    const [open] = await store.query<{ actor_email: string | null }>(
      `SELECT actor_email FROM view_as_grants
        WHERE jti = $1 AND actor_id = $2 AND workspace_id = $3
          AND entered_at IS NOT NULL AND ended_at IS NULL AND expires_at > now()`,
      [claims.jti, claims.actorId, claims.workspaceId],
    );
    if (!open) return { ok: false, status: 401, error: 'authentication required' };
    if (claims.workspaceId !== workspaceId) return { ok: false, status: 403, error: 'not a member of this workspace' };
    const membership: Membership = { role: 'member', rights: [] };
    const error = refusal(membership, required);
    if (error) return { ok: false, status: 403, error };
    const account: Account = { userId: claims.actorId, email: open.actor_email ?? '', name: null, provider: 'view-as' };
    return { ok: true, workspaceId, account, role: 'member', membership };
  }
}

/**
 * THE PER-ROW CASE. Two board reads name no workspace at all — `?scope=all`
 * shows one board across the account — so there is nothing for `requireRole` to
 * be about, and a request-level check would either refuse a legitimate read or
 * wave through every tenant. Resolving the account's OWN workspace list turns
 * "show me everything" into "show me everything I am a member of", which is the
 * only reading of that request that is both useful and true.
 *
 * A member of nothing gets an empty list, not a refusal: an authenticated
 * account asking for its own board and having none is an empty board, and a 403
 * there would say something false about a request that crossed no boundary.
 */
export function createMemberWorkspaces({ store, env }: AuthzDeps): MemberWorkspaces {
  return async (req) => {
    const account = await readAccount(req, env, store);
    if (!account) {
      return { ok: false, status: 401, error: 'authentication required' };
    }
    // Admin A7 (R16), the same rule `requireRole` applies per workspace, in the
    // one membership query: a locked account's workspaces drop out entirely; a
    // soft-suspended one stays for reads and drops out of any write.
    const rows = await store.query<{ workspace_id: string; kind: string | null }>(
      `SELECT m.workspace_id, cvl_account_suspension(m.workspace_id) AS kind
         FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
        WHERE m.user_id = $1 AND m.removed_at IS NULL
        ORDER BY w.created_at ASC, w.ctid ASC`,
      [account.userId],
    );
    const read = isReadMethod(req.method);
    return {
      ok: true,
      account,
      workspaceIds: rows
        .filter((r) => r.kind !== 'lock' && (r.kind !== 'soft' || read))
        // [removed when published: a note that named a real site or a private business detail]
        .filter((r) => read || !qaWriteRefusal(account.email, r.workspace_id))
        .map((r) => r.workspace_id),
    };
  };
}
