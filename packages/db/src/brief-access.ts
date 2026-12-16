import { randomBytes } from 'node:crypto';
import type { PgDriver } from './driver';
import { hashInviteToken } from './team';

/**
 * CVL-388 S28-b (R-S28-01) — A WRITER INVITED, WITH SIGN-IN, TO ONE CONTENT BRIEF (0437 brief_access).
 *
 * The Owner or an Admin invites an address to one brief. The emailed link opens nothing on its own: the writer signs
 * in, and the account's verified address must be the invited one (both halves of the key, as claimInvite in team.ts).
 * An accepted row lets that account read that brief — nothing else of the site, no seat in workspace_members. The
 * token is stored only as its SHA-256 (hashInviteToken). Revoking ends the access at once; a site's or a brief's
 * deletion takes the rows with it (FK cascade).
 */

export const BRIEF_INVITE_DAYS = 7;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

export interface BriefAccessRow {
  id: string;
  email: string;
  status: 'invited' | 'accepted' | 'revoked';
  expires_at: string;
  accepted_at: string | null;
  expired: boolean;
}

export type InviteWriterResult =
  | { ok: true; token: string; access: BriefAccessRow; resent: boolean }
  | { ok: false; reason: 'bad_email' | 'no_such_brief' | 'already_has_access' };

const ROW = `id, email, status, to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as expires_at,
  to_char(accepted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as accepted_at, (status = 'invited' and expires_at <= now()) as expired`;

/** Invite `email` to one brief of this site; inviting an address with an open invite re-sends it (a new link). */
export async function inviteWriter(
  db: PgDriver,
  input: { workspaceId: string; briefId: string; email: string; invitedBy: string },
): Promise<InviteWriterResult> {
  const email = String(input.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 320) return { ok: false, reason: 'bad_email' };
  const [brief] = await db.query<{ id: string }>('select id from seo_briefs where id = $1 and workspace_id = $2', [input.briefId, input.workspaceId]);
  if (!brief) return { ok: false, reason: 'no_such_brief' };
  const token = randomBytes(32).toString('base64url');
  const hash = hashInviteToken(token);
  const [live] = await db.query<{ id: string; status: string }>(
    `select id, status from brief_access where brief_id = $1 and email = $2 and status <> 'revoked'`,
    [input.briefId, email],
  );
  if (live?.status === 'accepted') return { ok: false, reason: 'already_has_access' };
  const rows = live
    ? await db.query<BriefAccessRow>(
        `update brief_access set token_hash = $2, invited_by = $3, expires_at = now() + make_interval(days => $4)
          where id = $1 and status = 'invited' returning ${ROW}`,
        [live.id, hash, input.invitedBy, BRIEF_INVITE_DAYS],
      )
    : await db.query<BriefAccessRow>(
        `insert into brief_access (workspace_id, brief_id, email, invited_by, token_hash, expires_at)
         values ($1, $2, $3, $4, $5, now() + make_interval(days => $6)) returning ${ROW}`,
        [input.workspaceId, input.briefId, email, input.invitedBy, hash, BRIEF_INVITE_DAYS],
      );
  return { ok: true, token, access: rows[0]!, resent: !!live };
}

/** Who has, or was invited to, one brief of this site (revoked rows left out). */
export async function listBriefAccess(db: PgDriver, workspaceId: string, briefId: string): Promise<BriefAccessRow[]> {
  return db.query<BriefAccessRow>(
    `select ${ROW} from brief_access where workspace_id = $1 and brief_id = $2 and status <> 'revoked' order by created_at`,
    [workspaceId, briefId],
  );
}

/** Ends an invite or an accepted access at once. False when there was nothing live of this site's to end. */
export async function revokeBriefAccess(db: PgDriver, workspaceId: string, id: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `update brief_access set status = 'revoked', revoked_at = now(), user_id = null, accepted_at = null
      where id = $1 and workspace_id = $2 and status <> 'revoked' returning id`,
    [id, workspaceId],
  );
  return rows.length > 0;
}

export interface BriefInviteCard {
  workspaceName: string;
  keyword: string;
  invitedByEmail: string | null;
  email: string;
  status: 'open' | 'expired';
}

/** What the accept card shows before sign-in: what the invite email already told the holder. Null opens nothing. */
export async function lookupBriefInvite(db: PgDriver, token: string): Promise<BriefInviteCard | null> {
  if (!token) return null;
  const [r] = await db.query<{ workspace_name: string; keyword: string; invited_by_email: string | null; email: string; expired: boolean }>(
    `select w.name as workspace_name, b.keyword, u.email as invited_by_email, a.email, (a.expires_at <= now()) as expired
       from brief_access a
       join workspaces w on w.id = a.workspace_id
       join seo_briefs b on b.id = a.brief_id
       left join dashboard.auth_users() u on u.id = a.invited_by
      where a.token_hash = $1 and a.status = 'invited'`,
    [hashInviteToken(token)],
  );
  return r ? { workspaceName: r.workspace_name, keyword: r.keyword, invitedByEmail: r.invited_by_email, email: r.email, status: r.expired ? 'expired' : 'open' } : null;
}

export type BriefClaimResult =
  | { ok: true; workspaceId: string; briefId: string }
  | { ok: false; reason: 'not_found' | 'expired' | 'unconfirmed' }
  | { ok: false; reason: 'wrong_email'; invitedEmail: string };

/**
 * The signed-in account takes the invite. Its address is read from the account itself (never the session's claim)
 * and must be the invited one AND confirmed (email_confirmed_at): an unconfirmed address proves no mailbox. The stamp
 * re-checks the invite is still open.
 */
export async function claimBriefInvite(db: PgDriver, userId: string, email: string, token: string): Promise<BriefClaimResult> {
  if (!token) return { ok: false, reason: 'not_found' };
  const [a] = await db.query<{ id: string; email: string; expired: boolean }>(
    `select id, email, (expires_at <= now()) as expired from brief_access where token_hash = $1 and status = 'invited'`,
    [hashInviteToken(token)],
  );
  if (!a) return { ok: false, reason: 'not_found' };
  if (a.expired) return { ok: false, reason: 'expired' };
  const [acct] = await db.query<{ email: string | null; confirmed: boolean }>(
    'select lower(email) as email, email_confirmed_at is not null as confirmed from dashboard.auth_users() where id = $1',
    [userId],
  );
  const own = acct?.email ?? String(email ?? '').trim().toLowerCase();
  if (a.email !== own) return { ok: false, reason: 'wrong_email', invitedEmail: a.email };
  if (!acct?.confirmed) return { ok: false, reason: 'unconfirmed' };
  const [stamped] = await db.query<{ workspace_id: string; brief_id: string }>(
    `update brief_access set status = 'accepted', user_id = $2, accepted_at = now()
      where id = $1 and status = 'invited' and expires_at > now() returning workspace_id, brief_id`,
    [a.id, userId],
  );
  return stamped ? { ok: true, workspaceId: stamped.workspace_id, briefId: stamped.brief_id } : { ok: false, reason: 'not_found' };
}

/** The brief this account may read as its invited writer — its site, search and market — or null. */
export async function writerBrief(
  db: PgDriver,
  userId: string,
  briefId: string,
): Promise<{ workspaceId: string; keyword: string; locationCode: number } | null> {
  const [r] = await db.query<{ workspace_id: string; keyword: string; location_code: number }>(
    `select b.workspace_id, b.keyword, b.location_code
       from brief_access a join seo_briefs b on b.id = a.brief_id and b.workspace_id = a.workspace_id
      where a.user_id = $1 and a.brief_id = $2 and a.status = 'accepted'`,
    [userId, briefId],
  );
  return r ? { workspaceId: r.workspace_id, keyword: r.keyword, locationCode: Number(r.location_code) } : null;
}
