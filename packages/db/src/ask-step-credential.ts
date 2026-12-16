/**
 * ASK'S STEP CREDENTIAL (CVL-648, Ask S4; migration 0534).
 *
 * The worker holds no member credential. For each step it re-derives authority from the step's own turn — its
 * workspace and the member who asked (ask_turns.member_id, written by start) — against the LIVE seat and account rows,
 * and mints a personal access token for that step only. The token is an ordinary api_tokens row: read scopes only,
 * created_by the member, expiring at the step's lease (never more than 15 minutes). The MCP door verifies it like any
 * other token and re-checks its creator's seat on every call, so it can never out-reach the seat.
 *
 * Everything here goes through 0534's four lease-bound functions, the only thing cvl_ask_worker may EXECUTE: the
 * worker never names a workspace or a member, it presents the lease it holds (step id, lease owner, attempt).
 *
 * The secret is made and hashed here; only its sha256 reaches SQL (the same shape and hash as api-tokens.ts).
 * Nothing in this module puts the token in an error or a log line.
 */
import { createHash, randomBytes } from 'node:crypto';
import { PAT_PREFIX, type ApiScope } from './api-tokens';
import { can, RIGHTS, type MemberRole, type Membership, type Right } from './members';

/** What the functions need: one statement at a time. Both a PgDriver and a test transaction satisfy it. */
export interface CredentialStore {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}

/** The lease a worker holds on one step (ask-runner.ts claimNextStep). */
export interface StepLease {
  stepId: string;
  leaseOwner: string;
  attempt: number;
}

/**
 * The scopes a step credential may carry: reads only. 0534 holds the same list as its SQL allow-list and refuses any
 * other (a write scope, an unknown one, a wildcard). In S4 no change runs through the door.
 */
export const STEP_SCOPES = [
  'workspaces:read',
  'reports:read',
  'sessions:read',
  'replays:read',
  'issues:read',
  'board:read',
  'changes:read',
  'proposals:read',
  'memory:read',
] as const satisfies readonly ApiScope[];

/** Why a step may not act for its member. Same words as 0534's `refused`. */
export type AuthorityRefusal = 'no_lease' | 'no_member' | 'seat_removed' | 'right_removed' | 'account_suspended';

export type Authority =
  | {
      ok: true;
      workspaceId: string;
      memberId: string;
      seat: Membership;
      /** ISO 8601: the step's lease ends here; the credential ends no later. */
      leaseUntil: string;
      /** The turn read text a stranger wrote (ask_turns.untrusted). */
      untrusted: boolean;
    }
  | { ok: false; reason: AuthorityRefusal };

const ROLES: readonly MemberRole[] = ['owner', 'admin', 'member'];

const leaseArgs = (l: StepLease) => [l.stepId, l.leaseOwner, l.attempt];

/**
 * Who this step acts for, read live. The seat must still exist and hold `ai_spend` (the right every Ask door needs),
 * and the account must not be suspended. The mint re-runs these checks itself, in the same call as its insert.
 */
export async function deriveAuthority(db: CredentialStore, lease: StepLease): Promise<Authority> {
  const [row] = await db.query<{
    workspace_id: string;
    member_id: string | null;
    seat_role: string | null;
    seat_rights: string[];
    account_suspended: boolean;
    lease_until: string | Date;
    untrusted: boolean;
  }>('select * from ask_step_authority($1, $2, $3)', leaseArgs(lease));
  if (!row) return { ok: false, reason: 'no_lease' };
  if (!row.member_id) return { ok: false, reason: 'no_member' };
  if (!row.seat_role || !(ROLES as readonly string[]).includes(row.seat_role)) return { ok: false, reason: 'seat_removed' };
  const seat: Membership = {
    role: row.seat_role as MemberRole,
    rights: row.seat_rights.filter((r): r is Right => (RIGHTS as readonly string[]).includes(r)),
  };
  if (!can(seat, 'ai_spend')) return { ok: false, reason: 'right_removed' };
  if (row.account_suspended) return { ok: false, reason: 'account_suspended' };
  return {
    ok: true,
    workspaceId: row.workspace_id,
    memberId: row.member_id,
    seat,
    leaseUntil: new Date(row.lease_until).toISOString(),
    untrusted: row.untrusted,
  };
}

/** turn_expired: the turn is older than 3 hours; mint_cap: 36 tokens were minted for its steps (0534 header, bounds 2-3). */
export type MintRefusal = AuthorityRefusal | 'bad_scope' | 'bad_token' | 'turn_expired' | 'mint_cap';

export type MintedStepCredential =
  | { ok: true; token: string; tokenRowId: string; expiresAt: string }
  | { ok: false; reason: MintRefusal };

/**
 * Mint this step's credential. A second mint for the same step revokes the first (one live token per step).
 * `scopes` defaults to every read scope; it can only narrow (0534 refuses anything else).
 */
export async function mintStepCredential(
  db: CredentialStore,
  lease: StepLease,
  scopes: readonly string[] = STEP_SCOPES,
): Promise<MintedStepCredential> {
  const tokenId = randomBytes(6).toString('hex');
  const secret = randomBytes(32).toString('hex');
  const hash = createHash('sha256').update(secret, 'utf8').digest('hex');
  const [row] = await db.query<{ token_row: string | null; expires_at: string | Date | null; refused: MintRefusal | null }>(
    'select * from ask_mint_step_credential($1, $2, $3, $4, $5, $6::text[])',
    [...leaseArgs(lease), tokenId, hash, [...scopes]],
  );
  if (!row || row.refused || !row.token_row || !row.expires_at) return { ok: false, reason: row?.refused ?? 'no_lease' };
  return {
    ok: true,
    token: `${PAT_PREFIX}${tokenId}_${secret}`,
    tokenRowId: row.token_row,
    expiresAt: new Date(row.expires_at).toISOString(),
  };
}

/**
 * Revoke every live credential of this step. Call it on every exit: the step settled, the step failed, and after a
 * lease ran out (S2's reclaim, as the new lease holder, before it runs the step again). Returns how many it revoked.
 */
export async function revokeStepCredential(db: CredentialStore, lease: StepLease): Promise<number> {
  const [row] = await db.query<{ n: number }>('select ask_revoke_step_credential($1, $2, $3) as n', leaseArgs(lease));
  return Number(row?.n ?? 0);
}

/** Mark the step's turn untrusted: it read text a stranger wrote. One way only: nothing can clear it. */
export async function markTurnUntrusted(db: CredentialStore, lease: StepLease): Promise<boolean> {
  const [row] = await db.query<{ ok: boolean }>('select ask_mark_turn_untrusted($1, $2, $3) as ok', leaseArgs(lease));
  return row?.ok === true;
}

/**
 * CVL-649 S5.1 — AN ASK STEP CREDENTIAL (0534) READS ONLY WHILE ITS CREATOR STILL HOLDS ai_spend, the right every Ask
 * door needs. The mint checked it once and the token lives the whole step (review MED #6), so both MCP doors run this
 * on every call: apps/mcp-server's principal and the archived one (production's /api/mcp/w/:ws, where ASK_MCP_URL
 * points; review S3/S4 MEDIUM 1). One function, so the two doors cannot drift apart. Null: not refused here.
 */
export function askStepRefusal(
  token: { ask_step_id?: string | null },
  seat: Membership,
): { status: 403; error: string; code: 'ask_right_removed' } | null {
  if (!token.ask_step_id || can(seat, 'ai_spend')) return null;
  return {
    status: 403,
    error: 'the person who asked can no longer use Ask in this workspace, so this step credential no longer reads it',
    code: 'ask_right_removed',
  };
}


/**
 * CVL-723 (review of #1998): is this caller an Ask step? Decided from the credential itself, so it holds on every door
 * (the catalogue's, the archived production door, the bridge) whatever context they build, and fails CLOSED: the
 * in-process Ask seat is one; a personal access token is one when its row is a step credential (0534's ask_step_id);
 * a read that fails, or a token with no row, counts as one (the narrowing only ever restricts a fetch).
 */
export async function isAskStepCaller(db: CredentialStore, credential: string | undefined, principalKind?: string): Promise<boolean> {
  if (principalKind === 'ask') return true;
  const tokenId = /^pat:([0-9a-f]{1,64})$/i.exec(credential ?? '')?.[1];
  if (!tokenId) return false;
  try {
    const [row] = await db.query<{ step: boolean }>('select ask_step_id is not null as step from api_tokens where token_id = $1', [tokenId]);
    return row ? row.step === true : true;
  } catch {
    return true;
  }
}
