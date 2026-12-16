import { randomUUID } from 'node:crypto';
import type { PgDriver } from './driver';

/**
 * Workspace invites.
 *
 * CVL-80 / T5 claimed an invite by SIGNING IN with the invited address, and
 * left the 0007 `token` column written but never read. The CVL-25 security
 * batch (H2) is why that is not enough: with the address as the only key,
 * whoever registers it first takes the seat. Proven — a stranger with no
 * invite code signed up as an invited address, joined the workspace, read
 * /api/workspaces/{id}, /api/funnel-report and /api/members, and the real
 * teammate was then permanently locked out of their own address. Signup's
 * 403-vs-200 also answered "is this address invited?" for free.
 *
 * So the claim is keyed on (token, email) — BOTH halves. The token is the
 * secret the invite link carries and proves the claimer was given the invite;
 * the email keeps the token from being redeemable by anyone who intercepts it
 * for an address it was not written for. Neither alone is a claim.
 *
 * Creating stays idempotent per (workspace, email) while pending, so an owner
 * who invites twice re-sends ONE link rather than minting a second one that
 * silently supersedes the first.
 */

export interface InviteRow {
  id: string;
  workspace_id: string;
  email: string;
  token: string;
  created_at: string;
  accepted_at: string | null;
  /** Seven days after it was written, unless resent (0154, owner decision Q4). */
  expires_at: string;
}

/** Timestamps as ISO strings whichever driver answered (pg returns Date). */
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

/** Create or return the existing pending invite for (workspace, email). */
export async function createOrGetPendingInvite(
  db: PgDriver,
  workspaceId: string,
  email: string,
): Promise<InviteRow> {
  const pending = await db.query<InviteRow>(
    'SELECT * FROM invites WHERE workspace_id = $1 AND email = $2 AND accepted_at IS NULL',
    [workspaceId, email],
  );
  // The expiry is the database's default, not a second clock here, so the row
  // and whatever reads it later can never disagree about when it ends.
  const row =
    pending[0] ??
    (
      await db.query<InviteRow>(
        `INSERT INTO invites (id, workspace_id, email, token, created_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [randomUUID(), workspaceId, email, randomUUID(), new Date().toISOString()],
      )
    )[0]!;
  return {
    ...row,
    created_at: iso(row.created_at),
    expires_at: iso(row.expires_at),
    accepted_at: row.accepted_at === null ? null : iso(row.accepted_at),
  };
}

