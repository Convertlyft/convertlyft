import type { PgDriver } from './driver';
import type { MemberRole } from './members';
import { claimInvite, hashInviteToken, removeSeat } from './team';
import { siteHostsFor } from './error-owner';
import { DEFAULT_NAME_PATTERN } from './workspace-provision';
import { siteLabel } from './site-label';

/**
 * CVL-80 / T5 — the people on a workspace, and the one workspace setting the
 * dashboard can edit.
 *
 * S1 shipped the account-bound membership row but deliberately no way to
 * create one (panel decision H10: migration-only), which retired the tracer
 * app's link-invites. This module is the re-land: an owner names an email,
 * the invite waits, and the moment an auth account with that email signs up
 * or signs in it becomes a READ-ONLY member of exactly the workspaces that
 * invited it.
 *
 * The claim is keyed on the invite row's own workspace_id, never on anything
 * the invitee supplies, so an invite can only ever grant the workspace it was
 * written for. Legacy 0007-era email-only membership rows are untouched and
 * still grant nothing — `claimPendingInvites` writes user_id rows only.
 *
 * Lives outside db.ts on purpose: that file is already over the 500-line
 * budget, so new queries reach the driver through `rawDriver()` (the
 * sanctioned path heatmap.ts uses).
 */

export interface WorkspacePerson {
  user_id: string;
  email: string;
  role: MemberRole;
  created_at: string;
}

export interface PendingInvite {
  email: string;
  created_at: string;
  /** The secret the invite link carries. Returned to OWNERS only (see
   *  /api/members) — it is the thing that makes the claim a proof. */
  token: string;
}

/** Auth-bound members of ONE workspace, oldest first. Legacy email-only rows
 *  are excluded — they grant no access, so listing them as people would show
 *  a teammate who cannot sign in. */
export async function listWorkspacePeople(
  db: PgDriver,
  workspaceId: string,
): Promise<WorkspacePerson[]> {
  const rows = await db.query<WorkspacePerson>(
    `SELECT m.user_id, u.email, m.role, m.created_at
     FROM workspace_members m
     JOIN auth.users u ON u.id = m.user_id
     WHERE m.workspace_id = $1 AND m.user_id IS NOT NULL
     ORDER BY m.created_at ASC, u.email ASC`,
    [workspaceId],
  );
  return rows.map((row) => ({
    ...row,
    role: row.role === 'owner' ? 'owner' : 'member',
  }));
}

/** Invites for this workspace that nobody has signed in against yet. */
export async function listPendingInvites(
  db: PgDriver,
  workspaceId: string,
): Promise<PendingInvite[]> {
  return db.query<PendingInvite>(
    `SELECT email, created_at, token FROM invites
     WHERE workspace_id = $1 AND accepted_at IS NULL
     ORDER BY created_at ASC, email ASC`,
    [workspaceId],
  );
}

/** Is this email already an auth-bound member here? (Re-inviting a teammate
 *  who already has a seat would leave a pending row nobody can clear.) */
export async function isWorkspacePerson(
  db: PgDriver,
  workspaceId: string,
  email: string,
): Promise<boolean> {
  // A removed seat is no seat (TEAM-INVITES Q5) — so a removed person can be
  // invited again rather than refused as "already has a seat".
  const rows = await db.query<{ x: number }>(
    `SELECT 1 AS x FROM workspace_members m
     JOIN auth.users u ON u.id = m.user_id
     WHERE m.workspace_id = $1 AND lower(u.email) = lower($2) AND m.removed_at IS NULL`,
    [workspaceId, email],
  );
  return rows.length > 0;
}

/**
 * Take a read-only seat back, addressed the same way it was given out — by
 * email. Members only: an owner row is never removed here, because the last
 * owner removing themselves (or each other) locks the workspace out of its
 * own settings and there is no recovery screen. Returns whether a row went
 * away, so "removed" can never be reported over a no-op.
 */
export async function removeMemberSeat(
  db: PgDriver,
  workspaceId: string,
  email: string,
): Promise<boolean> {
  // TEAM-INVITES code review: this used to DELETE the row and leave the
  // person's API tokens alive, so a later re-invite brought those credentials
  // back. It now goes through `removeSeat` — the same stamp and token
  // revocation as Settings → Team. Members only, as before.
  const rows = await db.query<{ user_id: string }>(
    `SELECT m.user_id FROM workspace_members m
     JOIN auth.users u ON u.id = m.user_id
     WHERE m.workspace_id = $1 AND lower(u.email) = lower($2)
       AND m.role = 'member' AND m.removed_at IS NULL`,
    [workspaceId, email],
  );
  const userId = rows[0]?.user_id;
  return userId ? removeSeat(db, workspaceId, userId) : false;
}

/** Withdraw an invite nobody has claimed yet. Returns whether one went away. */
export async function revokePendingInvite(
  db: PgDriver,
  workspaceId: string,
  email: string,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `DELETE FROM invites
     WHERE workspace_id = $1 AND lower(email) = lower($2) AND accepted_at IS NULL
     RETURNING id`,
    [workspaceId, email],
  );
  return rows.length > 0;
}

/**
 * Turn the pending invite this TOKEN names — and only if it was addressed to
 * this email — into a read-only membership for this account, and stamp it
 * accepted. Idempotent: an account that already holds a seat keeps the role it
 * has (an owner who was also invited stays an owner). Returns the workspace
 * ids joined.
 *
 * BOTH HALVES OF THE KEY ARE THE FIX (CVL-25 / H2). Claiming on the email
 * alone meant no proof of mailbox control anywhere in the flow: whoever
 * registered the address first took the seat, and the person it was meant for
 * was locked out of their own address for good. The token is the secret only
 * the invite link carries; the email keeps a leaked link from being redeemable
 * by someone else.
 *
 * Called on BOTH signup and sign-in, because an invited teammate may already
 * have an account from another workspace — they follow the same link either
 * way. A caller with no token claims NOTHING, which is why signing in no
 * longer quietly hands out seats.
 */
export async function claimPendingInvites(
  db: PgDriver,
  userId: string,
  email: string,
  token: string | null,
): Promise<string[]> {
  // TEAM-INVITES S4: one claim for every door. `claimInvite` matches the link by
  // its hash (and the legacy uuid), refuses a lapsed or cancelled invite, and
  // seats the account with the invite's role and rights rather than a blanket
  // read-only member.
  if (!token) return [];
  const claimed = await claimInvite(db, userId, email, token);
  return claimed.ok ? [claimed.workspaceId] : [];
}

/**
 * Does this TOKEN name an unclaimed invite for this exact email? The signup
 * route's second door: a teammate an owner invited has no env invite code and
 * never will, so the invite link is their code.
 *
 * The token is the whole point (CVL-25 / H2). Asking "is this address
 * invited?" — which is what the old `hasPendingInvite(email)` asked — meant
 * signup answered 200 for an invited address and 403 for an uninvited one to
 * ANY caller, which is both a claim without proof and a free oracle for who
 * has been invited. A caller holding no token now gets the same 403 either
 * way, so the two cases are indistinguishable from outside.
 *
 * The token is compared as TEXT and never cast: a caller who sends nonsense
 * gets a miss, not a driver error (the rule board.ts documents).
 */
export async function hasPendingInvite(
  db: PgDriver,
  token: string | null,
  email: string,
): Promise<boolean> {
  if (!token) return false;
  const rows = await db.query<{ x: number }>(
    `SELECT 1 AS x FROM invites
     WHERE (token_hash = $3 OR share_token_hash = $3 OR token::text = $1) AND lower(email) = lower($2)
       AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()`,
    [token, email, hashInviteToken(token)],
  );
  return rows.length > 0;
}

/**
 * CVL-612 P-01: where an unclaimed invite for this exact email would seat its holder, said on the link page before the
 * press: the site (siteLabel) and who invited (the inviter's address, else the workspace owner's, the person who holds
 * it). The same match as hasPendingInvite and the claim; null when there is no live invite.
 */
export async function pendingInviteOf(
  db: PgDriver,
  token: string | null,
  email: string,
): Promise<{ site: string; inviter: string | null } | null> {
  if (!token) return null;
  const [row] = await db.query<{ name: string; site_url: string | null; inviter: string | null }>(
    `SELECT w.name, w.site_url,
            coalesce((SELECT u.email FROM auth.users u WHERE u.id = i.invited_by),
                     (SELECT u.email FROM workspace_members m JOIN auth.users u ON u.id = m.user_id
                       WHERE m.workspace_id = w.id AND m.role = 'owner' ORDER BY m.created_at LIMIT 1)) AS inviter
       FROM invites i JOIN workspaces w ON w.id = i.workspace_id
      WHERE (i.token_hash = $3 OR i.share_token_hash = $3 OR i.token::text = $1) AND lower(i.email) = lower($2)
        AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
      LIMIT 1`,
    [token, email, hashInviteToken(token)],
  );
  return row ? { site: siteLabel(row), inviter: row.inviter } : null;
}

/** The workspace's site address, or null when it has none on file. */
export async function getWorkspaceSiteUrl(
  db: PgDriver,
  workspaceId: string,
): Promise<string | null> {
  const rows = await db.query<{ site_url: string | null }>(
    'SELECT site_url FROM workspaces WHERE id = $1',
    [workspaceId],
  );
  return rows[0]?.site_url ?? null;
}

/** Set (or clear) the site address the screenshot cron photographs. CVL-500 C: a workspace still on a
 *  default name ("My workspace", "My workspace 2") is named by the site's host; a chosen name is kept.
 *  (0401's trigger covers the plain default on every writer; the numbered one is named here.) */
export async function setWorkspaceSiteUrl(
  db: PgDriver,
  workspaceId: string,
  siteUrl: string | null,
): Promise<void> {
  const host = siteHostsFor(siteUrl)[0] ?? null;
  await db.exec(
    `UPDATE workspaces SET site_url = $1,
            name = CASE WHEN $3::text IS NOT NULL AND name ~ $4 THEN $3 ELSE name END
      WHERE id = $2`,
    [siteUrl, workspaceId, host, DEFAULT_NAME_PATTERN],
  );
}
