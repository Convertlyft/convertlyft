import { createHash, randomBytes } from 'node:crypto';
import type { PgDriver } from './driver';
import { RIGHTS, can, type MemberRole, type Membership, type Right } from './members';

/**
 * TEAM-INVITES S3 (`docs/design/TEAM-INVITES-2026-09-15.md` §4) — the team of
 * one workspace: invites that carry a role and rights, and the seats they
 * become.
 *
 * THE LINK TOKEN IS STORED AS A HASH. The raw token exists in exactly two
 * places — the invite email and the inviter's Copy link — and the database
 * holds its SHA-256. A read of the `invites` table therefore hands nobody a
 * working link. The legacy `token` uuid column keeps its random default and is
 * never shown to anyone for an invite written here.
 *
 * ONE UNACCEPTED ROW PER ADDRESS. `idx_invites_pending` (0007) is unique on
 * (workspace, email) for every row not yet accepted — cancelled and expired
 * ones included — so inviting an address again REUSES that row: it is
 * re-opened, re-keyed, and its seven days start over (owner decision Q21).
 */

export type InvitableRole = 'admin' | 'member';

export interface TeamInvite {
  id: string;
  email: string;
  role: InvitableRole;
  rights: Right[];
  created_at: string;
  expires_at: string;
}

export interface InviteInput {
  workspaceId: string;
  email: string;
  role: InvitableRole;
  rights: readonly Right[];
  invitedBy: string;
}

/** A change to the team, described by what it would do. */
export type TeamAction =
  | { kind: 'invite'; role: InvitableRole; rights: readonly Right[] }
  | { kind: 'remove'; target: MemberRole }
  | { kind: 'set_rights'; target: MemberRole; rights: readonly Right[] };

/**
 * Why this seat may not make this change, or null when it may.
 *
 * Owner decision Q11: Admins run the team of Members; only the Owner creates
 * or removes Admins.
 */
export function teamRefusal(actor: Membership, action: TeamAction): string | null {
  // The Team right is the door to every change below; the Owner holds it.
  if (!can(actor, 'team')) return 'the team right is required';
  if (action.kind === 'invite' && action.role === 'admin' && actor.role !== 'owner') {
    return 'only the workspace owner can make someone an admin';
  }
  if (action.kind === 'remove') {
    // Q11/Q12: the Owner is never removed — ownership moves by handover.
    if (action.target === 'owner') return 'the workspace owner cannot be removed; hand ownership over first';
    if (action.target === 'admin' && actor.role !== 'owner') {
      return 'only the workspace owner can remove an admin';
    }
  }
  if (action.kind === 'set_rights') {
    // The Owner's seat has no rights to set: it holds every one.
    if (action.target === 'owner') return "the workspace owner's access is everything and cannot be changed";
    if (action.target === 'admin' && actor.role !== 'owner') {
      return "only the workspace owner can change an admin's rights";
    }
  }
  // No seat raises another above itself: a right the actor does not hold is
  // not the actor's to give. The Owner holds every right.
  if (actor.role !== 'owner' && 'rights' in action) {
    const beyond = action.rights.filter((right) => !can(actor, right));
    if (beyond.length > 0) return `you cannot give the ${beyond.join(' and ')} right, because you do not hold it`;
  }
  return null;
}

export interface TeamSeat {
  user_id: string;
  email: string;
  role: MemberRole;
  rights: Right[];
  since: string;
}

export interface TeamListing {
  members: TeamSeat[];
  invites: Array<TeamInvite & { status: 'invited' | 'expired' }>;
}

/**
 * Who holds a seat here, and the invites still open or lapsed.
 *
 * Seats: account-bound and not removed (a removed seat is no seat, Q5), the
 * Owner first. Invites: not accepted and not cancelled. A lapsed one stays on
 * the list as `expired` so it can be resent or cancelled (Q21) rather than
 * silently vanishing and reading as "never sent".
 */
export async function listTeam(db: PgDriver, workspaceId: string): Promise<TeamListing> {
  const [seats, open] = await Promise.all([
    db.query<{ user_id: string; email: string; role: string; rights: string[] | null; created_at: unknown }>(
      `SELECT m.user_id, u.email, m.role, m.rights, m.created_at
         FROM workspace_members m
         JOIN dashboard.auth_users() u ON u.id = m.user_id
        WHERE m.workspace_id = $1 AND m.user_id IS NOT NULL AND m.removed_at IS NULL
        ORDER BY (m.role = 'owner') DESC, m.created_at ASC`,
      [workspaceId],
    ),
    db.query<InviteRow & { expired: boolean }>(
      `SELECT id, email, role, rights, created_at, expires_at, (expires_at <= now()) AS expired
         FROM invites
        WHERE workspace_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL
        ORDER BY created_at DESC`,
      [workspaceId],
    ),
  ]);
  return {
    members: seats
      .filter((s): s is typeof s & { role: MemberRole } => ['owner', 'admin', 'member'].includes(s.role))
      .map((s) => ({
        user_id: s.user_id,
        email: s.email,
        role: s.role,
        rights: (s.rights ?? []).filter((r): r is Right => (RIGHTS as readonly string[]).includes(r)),
        since: iso(s.created_at),
      })),
    invites: open.map((row) => ({ ...toInvite(row), status: row.expired ? 'expired' : 'invited' })),
  };
}

/**
 * Cancel an open invite in this workspace. Returns whether one was cancelled.
 *
 * A stamp, not a delete: the row keeps holding its address's one unaccepted
 * slot (`idx_invites_pending`), so inviting the address again re-opens it
 * under a fresh link rather than colliding with it. The workspace is part of
 * the WHERE, so an id from another workspace cancels nothing.
 */
export async function cancelInvite(db: PgDriver, workspaceId: string, inviteId: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE invites SET revoked_at = now()
      WHERE id::text = $2 AND workspace_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL
      RETURNING id`,
    [workspaceId, inviteId],
  );
  return rows.length > 0;
}

/**
 * Remove a seat from this workspace. Returns whether a seat was removed.
 *
 * A STAMP, NOT A DELETE (Q17): the row stays so the activity log can still
 * name who did what, and every membership read already treats a stamped seat
 * as no seat (Q5) — the next request that person makes is refused.
 *
 * THEIR CREDENTIALS HERE GO WITH IT (Q29). A token acts for the person who made
 * it; once that person has no seat, the resolver already refuses the token, and
 * revoking it as well means a later re-invite does not quietly bring an old
 * credential back to life. Telegram chats they linked go too. Tokens and chats
 * they made in OTHER workspaces are untouched.
 *
 * Never an Owner seat, whatever the caller checked: ownership moves by handover.
 */
export async function removeSeat(db: PgDriver, workspaceId: string, userId: string): Promise<boolean> {
  let removed = false;
  await db.transaction(async (tx) => {
    const rows = await tx.query<{ user_id: string }>(
      `UPDATE workspace_members SET removed_at = now()
        WHERE workspace_id = $1 AND user_id = $2 AND role <> 'owner' AND removed_at IS NULL
        RETURNING user_id`,
      [workspaceId, userId],
    );
    if (rows.length === 0) return;
    removed = true;
    await tx.exec(
      `UPDATE api_tokens SET revoked_at = now()
        WHERE workspace_id = $1 AND created_by = $2 AND revoked_at IS NULL`,
      [workspaceId, userId],
    );
    // A Telegram chat they linked here speaks as them (0338), so it is cut the
    // same way, and a connect code they minted but nobody redeemed is spent.
    await tx.exec(`DELETE FROM telegram_links WHERE workspace_id = $1 AND linked_by = $2`, [workspaceId, userId]);
    await tx.exec(
      `UPDATE telegram_link_codes SET used_at = now()
        WHERE workspace_id = $1 AND minted_by = $2 AND used_at IS NULL`,
      [workspaceId, userId],
    );
  });
  return removed;
}

/**
 * Set exactly these rights on a seat. Returns whether a seat changed.
 *
 * Replaces rather than merges: the form the Owner ticks is the whole answer.
 * Never the Owner seat (it holds every right) and never a removed one. The
 * change is live on that person's next request, because every membership read
 * goes to this row.
 */
export async function setSeatRights(
  db: PgDriver,
  workspaceId: string,
  userId: string,
  rights: readonly Right[],
): Promise<boolean> {
  const rows = await db.query<{ user_id: string }>(
    `UPDATE workspace_members SET rights = $3
      WHERE workspace_id = $1 AND user_id = $2 AND role <> 'owner' AND removed_at IS NULL
      RETURNING user_id`,
    [workspaceId, userId, [...rights]],
  );
  return rows.length > 0;
}

/**
 * Send an open or lapsed invite again under a new link. Null when there is none
 * in this workspace (accepted, cancelled, or another workspace's id).
 *
 * THE OLD LINK DIES. Resending re-keys the row, so a link forwarded from the
 * first email stops working the moment a fresh one exists — there is only ever
 * one live link per invite. The seven days start over (Q21).
 */
export async function resendInvite(
  db: PgDriver,
  workspaceId: string,
  inviteId: string,
): Promise<{ invite: TeamInvite; token: string; shareToken: string } | null> {
  const token = randomBytes(32).toString('base64url');
  const shareToken = randomBytes(32).toString('base64url');
  const rows = await db.query<InviteRow>(
    // `token = gen_random_uuid()` too: an invite written by the old route handed
    // out that uuid as its link, and a resend must kill that link as well.
    // Both links are re-keyed: the copyable one dies with the emailed one.
    `UPDATE invites
        SET token_hash = $3, share_token_hash = $4, token = gen_random_uuid(), created_at = now(), expires_at = now() + interval '7 days'
      WHERE id::text = $2 AND workspace_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL
      ${RETURNING}`,
    [workspaceId, inviteId, hashInviteToken(token), hashInviteToken(shareToken)],
  );
  return rows[0] ? { invite: toInvite(rows[0]), token, shareToken } : null;
}

/**
 * Change an open or lapsed invite's role and rights (Q21). Null when there is
 * none in this workspace.
 *
 * The link is NOT re-keyed: what the invite grants changed, not who holds the
 * link, so an email already sent keeps working and now grants the new access.
 */
export async function editInvite(
  db: PgDriver,
  workspaceId: string,
  inviteId: string,
  role: InvitableRole,
  rights: readonly Right[],
): Promise<TeamInvite | null> {
  const rows = await db.query<InviteRow>(
    `UPDATE invites SET role = $3, rights = $4
      WHERE id::text = $2 AND workspace_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL
      ${RETURNING}`,
    [workspaceId, inviteId, role, [...rights]],
  );
  return rows[0] ? toInvite(rows[0]) : null;
}

export interface InviteCard {
  workspaceName: string;
  invitedByEmail: string | null;
  email: string;
  role: InvitableRole;
  status: 'open' | 'expired';
  /**
   * Whether the invited address already has a CONFIRMED account — the card
   * offers "sign in" or "set a password" off this. An unconfirmed row does not
   * count: nobody has proved they own that mailbox, so there is nothing to sign
   * in to. Told only to the holder of the link, which was mailed to this address.
   */
  hasAccount: boolean;
  /**
   * CVL-462 row 2: which link this is. 'mail' was mailed to the address and never shown to the inviter,
   * so it proves the mailbox; 'share' is the inviter's copyable link and proves nothing about it.
   */
  via: 'mail' | 'share';
}

/**
 * What the accept page shows for a link, before anyone signs in (Q32). Null
 * when the link opens nothing — cancelled, already accepted, or never issued —
 * so those three read identically and a guessed token learns nothing.
 *
 * What it does reveal (the workspace, who invited, the address, the role) is
 * exactly what the invite email already told the holder of this link.
 */
export async function lookupInvite(db: PgDriver, token: string): Promise<InviteCard | null> {
  if (!token) return null;
  const rows = await db.query<{
    workspace_name: string;
    invited_by_email: string | null;
    email: string;
    role: InvitableRole;
    expired: boolean;
    has_account: boolean;
    via: 'mail' | 'share';
  }>(
    `SELECT w.name AS workspace_name, u.email AS invited_by_email, i.email, i.role,
            (i.expires_at <= now()) AS expired,
            -- Only the emailed link's hash is mailbox proof. The share hash is the inviter's copy, and the
            -- legacy uuid was handed to the inviter too (/api/members invite_path), so both are 'share'.
            -- An invite written before 0463's code has no share token: its emailed token was ALSO handed to the
            -- inviter (the old copy link), so it proves nothing either. Such a link verifies first, like a share.
            CASE WHEN i.token_hash = $1 AND i.share_token_hash IS NOT NULL THEN 'mail' ELSE 'share' END AS via,
            EXISTS (SELECT 1 FROM dashboard.auth_users() a
                     WHERE lower(a.email) = lower(i.email)
                       AND a.email_confirmed_at IS NOT NULL) AS has_account
       FROM invites i
       JOIN workspaces w ON w.id = i.workspace_id
       LEFT JOIN dashboard.auth_users() u ON u.id = i.invited_by
      WHERE (i.token_hash = $1 OR i.share_token_hash = $1 OR i.token::text = $2)
        AND i.accepted_at IS NULL AND i.revoked_at IS NULL
      LIMIT 1`,
    [hashInviteToken(token), token],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    workspaceName: row.workspace_name,
    invitedByEmail: row.invited_by_email,
    email: row.email,
    role: row.role,
    status: row.expired ? 'expired' : 'open',
    hasAccount: row.has_account,
    via: row.via,
  };
}

export type ClaimResult =
  | { ok: true; workspaceId: string }
  | { ok: false; reason: 'not_found' | 'expired' }
  | { ok: false; reason: 'wrong_email'; invitedEmail: string };

/**
 * Turn an invite link into a seat for this signed-in account (TEAM-INVITES S4).
 *
 * BOTH HALVES OF THE KEY (CVL-25/H2, owner decision Q13): the link's token and
 * the address the account signed in with must name the same invite. A link in
 * the wrong mailbox claims nothing, and the refusal names the address the invite
 * IS for — the holder of the link was sent that address in the same mail.
 *
 * THE TOKEN IS MATCHED BY ITS HASH, and also by the legacy `token` uuid, so an
 * invite written before S3 (whose link carried that uuid) still redeems.
 *
 * The seat takes the invite's role and rights. An account that already holds a
 * live seat keeps it untouched — an Owner who was also invited stays the Owner —
 * and a seat that was removed comes back with what the new invite grants.
 */
export async function claimInvite(
  db: PgDriver,
  userId: string,
  email: string,
  token: string,
): Promise<ClaimResult> {
  if (!token) return { ok: false, reason: 'not_found' };
  const rows = await db.query<{
    id: string;
    workspace_id: string;
    email: string;
    role: InvitableRole;
    rights: string[] | null;
    expired: boolean;
  }>(
    `SELECT id, workspace_id, email, role, rights, (expires_at <= now()) AS expired
       FROM invites
      WHERE (token_hash = $1 OR share_token_hash = $1 OR token::text = $2)
        AND accepted_at IS NULL AND revoked_at IS NULL
      LIMIT 1`,
    [hashInviteToken(token), token],
  );
  const invite = rows[0];
  if (!invite) return { ok: false, reason: 'not_found' };
  if (invite.expired) return { ok: false, reason: 'expired' };
  if (invite.email.trim().toLowerCase() !== email.trim().toLowerCase()) {
    return { ok: false, reason: 'wrong_email', invitedEmail: invite.email };
  }
  // CVL-462 row 2: a seat goes only to an account whose address is CONFIRMED — the address match above is
  // only proof when somebody proved they own that mailbox. Anybody can create an unconfirmed account for
  // any address (open signup, or a join with the inviter's copied link); whether it may sign in at all is
  // the auth provider's setting, and this rule must not rest on it.
  const confirmed = await db.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM dashboard.auth_users() a WHERE a.id = $1::uuid AND a.email_confirmed_at IS NOT NULL) AS ok`,
    [userId],
  );
  if (!confirmed[0]?.ok) return { ok: false, reason: 'not_found' };

  // THE STAMP DECIDES, NOT THE READ ABOVE (code review 2026-09-15). Between that
  // read and here, the Owner may cancel the invite or cut its rights. So the
  // accept stamp re-checks the invite is still open, and the seat is written
  // from what that stamp returned — a cancelled invite seats nobody, and an
  // edited one seats with the edited rights.
  let claimed = false;
  await db.transaction(async (tx) => {
    const stamped = await tx.query<{ role: InvitableRole; rights: string[] | null }>(
      `UPDATE invites SET accepted_at = now()
        WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
        RETURNING role, rights`,
      [invite.id],
    );
    const live = stamped[0];
    if (!live) return;
    claimed = true;
    const rights = (live.rights ?? []).filter((r) => (RIGHTS as readonly string[]).includes(r));
    await tx.exec(
      `INSERT INTO workspace_members (workspace_id, user_id, role, rights, created_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (workspace_id, user_id) WHERE user_id IS NOT NULL
       DO UPDATE SET role = EXCLUDED.role, rights = EXCLUDED.rights, removed_at = NULL, created_at = now()
         WHERE workspace_members.removed_at IS NOT NULL`,
      [invite.workspace_id, userId, live.role, rights],
    );
  });
  return claimed ? { ok: true, workspaceId: invite.workspace_id } : { ok: false, reason: 'not_found' };
}

/** SHA-256 hex of a link token — what `invites.token_hash` holds. */
export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

type InviteRow = Omit<TeamInvite, 'rights'> & { rights: string[] | null };

const toInvite = (row: InviteRow): TeamInvite => ({
  id: row.id,
  email: row.email,
  role: row.role,
  rights: (row.rights ?? []).filter((r): r is Right => (RIGHTS as readonly string[]).includes(r)),
  created_at: iso(row.created_at),
  expires_at: iso(row.expires_at),
});

const RETURNING = 'RETURNING id, email, role, rights, created_at, expires_at';

/**
 * Invite an address, or re-invite it. Returns the invite and the two raw link
 * tokens — the only time they are ever returned: `token` for the email only,
 * `shareToken` for the inviter's copyable link (CVL-462 row 2).
 */
export async function inviteToWorkspace(
  db: PgDriver,
  input: InviteInput,
): Promise<{ invite: TeamInvite; token: string; shareToken: string }> {
  const email = input.email.trim().toLowerCase();
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashInviteToken(token);
  // CVL-462 row 2: the inviter's copyable link is a second token. `token` goes only into the email.
  const shareToken = randomBytes(32).toString('base64url');
  const shareHash = hashInviteToken(shareToken);
  const rights = [...input.rights];

  const reopened = await db.query<InviteRow>(
    `UPDATE invites
        SET email = $2, role = $3, rights = $4, invited_by = $5, token_hash = $6, share_token_hash = $7, token = gen_random_uuid(),
            created_at = now(), expires_at = now() + interval '7 days', revoked_at = NULL
      WHERE workspace_id = $1 AND lower(email) = $2 AND accepted_at IS NULL
      ${RETURNING}`,
    [input.workspaceId, email, input.role, rights, input.invitedBy, tokenHash, shareHash],
  );
  if (reopened[0]) return { invite: toInvite(reopened[0]), token, shareToken };

  const inserted = await db.query<InviteRow>(
    `INSERT INTO invites (workspace_id, email, role, rights, invited_by, token_hash, share_token_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ${RETURNING}`,
    [input.workspaceId, email, input.role, rights, input.invitedBy, tokenHash, shareHash],
  );
  return { invite: toInvite(inserted[0]!), token, shareToken };
}
