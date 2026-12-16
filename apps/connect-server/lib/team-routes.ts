/**
 * /connect/team — Settings → Team (TEAM-INVITES S3, §4).
 *
 *   GET  /connect/team?ws=                       who holds a seat, and the invites open or lapsed
 *   POST /connect/team {ws, action: 'invite'}    invite one or more addresses as Admin or Member
 *   POST /connect/team {ws, action: 'remove'}    take a seat away
 *   POST /connect/team {ws, action: 'set_rights'} set exactly the rights a seat holds
 *   POST /connect/team {ws, action: 'resend' | 'edit_invite' | 'cancel'}  manage an open or lapsed invite
 *
 * The read is a SEAT right, not a Team one: every seat can see who else is on
 * the workspace (viewing is never a right, TEAM-INVITES §3.2). Every change is
 * the Team right first and then `teamRefusal` in packages/db, so this route and
 * any later door agree on who may do what to whom.
 *
 * EMAILED MEANS THE PROVIDER ACCEPTED IT, and nothing more. The response says
 * `emailed: true` only when the send returned ok, and always hands back the link,
 * so an inviter whose mail did not go can still copy it (Q7). That link is the
 * invite's SHARE link, never the emailed one (CVL-462 row 2): the inviter holds it,
 * so a join with it creates the account unconfirmed and verifies the address first. It never says
 * "delivered": we can see the send, not the inbox.
 *
 * Same contract as the other route modules: `true` when it handled the
 * request, `false` when the path was not its own.
 */

import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { Authz, RequireRole } from './authz.ts';
import type { EnvMap } from './config.ts';
import { readAccount } from './account.ts';
import { RIGHTS, getMembership, type Right } from '../../../packages/db/src/members.ts';
import {
  cancelInvite,
  claimInvite,
  editInvite,
  inviteToWorkspace,
  listTeam,
  lookupInvite,
  removeSeat,
  resendInvite,
  setSeatRights,
  teamRefusal,
  type InvitableRole,
  type TeamListing,
} from '../../../packages/db/src/team.ts';
import { isEmail, EMAIL_ERROR } from '../../../packages/db/src/text-guards.ts';
import {
  renderInviteEmail,
  renderOwnerTeamNoticeEmail,
  renderRemovedEmail,
} from '../../../packages/db/src/notice-email-templates.ts';
import {
  getTransactionalEmailProvider,
  type TransactionalMessage,
  type TransactionalSendResult,
} from '../../../packages/db/src/transactional-email.ts';
import type { PgDriver as DbDriver } from '../../../packages/db/src/driver.ts';

export interface TeamRouteDeps {
  /** For `readAccount` on accept, where the request names no workspace to be a member of. */
  env: EnvMap;
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
  /** The dashboard's own origin; every link in a team mail is built on it. */
  appBaseUrl: string;
  /** Injected in tests. Absent in production, where the transactional lane sends. */
  sendEmail?: (message: TransactionalMessage) => Promise<TransactionalSendResult>;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** More than this in one request is not a team being invited; it is a list being mailed. */
const MAX_INVITES_PER_REQUEST = 20;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isRight = (value: unknown): value is Right =>
  typeof value === 'string' && (RIGHTS as readonly string[]).includes(value);

/** "22 September 2026" — the day an invite stops working, as a person reads it. */
const humanDate = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

type Allowed = Extract<Authz, { ok: true }>;

/** What every change needs once the Team right has let it through. */
interface ChangeContext {
  res: http.ServerResponse;
  body: Record<string, unknown> | null;
  ws: string;
  authz: Allowed;
  db: DbDriver;
  deps: TeamRouteDeps;
  base: string;
  send: (message: TransactionalMessage) => Promise<TransactionalSendResult>;
  team: TeamListing;
  workspaceName: string;
}

/** Q22: the Owner hears about an access change an Admin made. Nothing for the Owner's own. */
async function noticeOwner(ctx: ChangeContext, action: 'invited' | 'removed', personEmail: string): Promise<void> {
  if (ctx.authz.membership.role === 'owner') return;
  const ownerSeat = ctx.team.members.find((m) => m.role === 'owner');
  if (!ownerSeat) return;
  const notice = renderOwnerTeamNoticeEmail({
    workspaceName: ctx.workspaceName,
    adminEmail: ctx.authz.account.email,
    action,
    personEmail,
    teamUrl: `${ctx.base}/app/#/settings`,
  });
  await ctx.send({ to: ownerSeat.email, subject: notice.subject, text: notice.text, html: notice.html });
}

async function invite(ctx: ChangeContext): Promise<void> {
  const { res, body, ws, authz, db } = ctx;
  const role = body?.role;
  if (role !== 'admin' && role !== 'member') return json(res, 400, { error: 'bad_role' });
  const rawRights = Array.isArray(body?.rights) ? body.rights : [];
  if (!rawRights.every(isRight)) return json(res, 400, { error: 'bad_rights' });
  const rights = [...new Set(rawRights as Right[])];
  const rawEmails = Array.isArray(body?.emails) ? body.emails : [];
  const emails = [
    ...new Set(rawEmails.map((e: unknown) => (typeof e === 'string' ? e.trim().toLowerCase() : ''))),
  ] as string[];
  if (emails.length === 0 || emails.length > MAX_INVITES_PER_REQUEST) {
    return json(res, 400, { error: 'bad_emails' });
  }
  const invalid = emails.filter((e) => !isEmail(e));
  if (invalid.length > 0) return json(res, 400, { error: 'bad_emails', message: EMAIL_ERROR, invalid });

  const refused = teamRefusal(authz.membership, { kind: 'invite', role: role as InvitableRole, rights });
  if (refused) return json(res, 403, { error: refused });

  // AN INVITE NEVER OVERWRITES ONE THIS SEAT COULD NOT HAVE WRITTEN (code review
  // 2026-09-15). Inviting an address reuses its open invite — re-keying it and
  // replacing its role and rights — so an Admin re-inviting an address the Owner
  // invited as Admin would downgrade the Owner's invite and kill the Owner's
  // link, which `resend`, `edit_invite` and `cancel` already refuse. Checked for
  // every address before anything is written.
  for (const email of emails) {
    const existing = ctx.team.invites.find((i) => i.email.toLowerCase() === email);
    if (!existing) continue;
    const overwrite = teamRefusal(authz.membership, { kind: 'invite', role: existing.role, rights: existing.rights });
    if (overwrite) return json(res, 403, { error: overwrite, email });
  }

  const seated = new Set(ctx.team.members.map((m) => m.email.toLowerCase()));
  const results: Array<Record<string, unknown>> = [];
  for (const email of emails) {
    if (seated.has(email)) {
      results.push({ email, skipped: 'already_on_team' });
      continue;
    }
    const written = await inviteToWorkspace(db, {
      workspaceId: ws,
      email,
      role: role as InvitableRole,
      rights,
      invitedBy: authz.account.userId,
    });
    // CVL-462 row 2 (CF-01): the email carries the mailbox link; the inviter is handed only the
    // copyable share link, which proves nothing about the mailbox (a join with it verifies first).
    const link = `${ctx.base}/app/#/invite/${written.shareToken}`;
    const mail = renderInviteEmail({
      workspaceName: ctx.workspaceName,
      invitedByEmail: authz.account.email,
      inviteeEmail: email,
      role: written.invite.role,
      expiresOn: humanDate(written.invite.expires_at),
      inviteUrl: `${ctx.base}/app/#/invite/${written.token}`,
      unsubscribeUrl: null,
    });
    const sent = await ctx.send({ to: email, subject: mail.subject, text: mail.text, html: mail.html });
    results.push({ ...written.invite, emailed: sent.ok, link });
    await noticeOwner(ctx, 'invited', email);
  }
  json(res, 200, { invites: results });
}

async function remove(ctx: ChangeContext): Promise<void> {
  const { res, body, ws, authz, db } = ctx;
  const userId = typeof body?.user_id === 'string' ? body.user_id : '';
  if (!UUID_RE.test(userId)) return json(res, 400, { error: 'bad_user' });

  const target = await getMembership(db, ws, userId);
  const person = ctx.team.members.find((m) => m.user_id === userId);
  if (!target || !person) return json(res, 404, { error: 'not_on_team' });

  const refused = teamRefusal(authz.membership, { kind: 'remove', target: target.role });
  if (refused) return json(res, 403, { error: refused });

  if (!(await removeSeat(db, ws, userId))) return json(res, 404, { error: 'not_on_team' });

  const mail = renderRemovedEmail({ workspaceName: ctx.workspaceName, removedByEmail: authz.account.email });
  const sent = await ctx.send({ to: person.email, subject: mail.subject, text: mail.text, html: mail.html });
  await noticeOwner(ctx, 'removed', person.email);
  json(res, 200, { removed: true, emailed: sent.ok });
}

async function setRights(ctx: ChangeContext): Promise<void> {
  const { res, body, ws, authz, db } = ctx;
  const userId = typeof body?.user_id === 'string' ? body.user_id : '';
  if (!UUID_RE.test(userId)) return json(res, 400, { error: 'bad_user' });
  const rawRights = Array.isArray(body?.rights) ? body.rights : [];
  if (!rawRights.every(isRight)) return json(res, 400, { error: 'bad_rights' });
  const rights = [...new Set(rawRights as Right[])];

  const target = await getMembership(db, ws, userId);
  if (!target) return json(res, 404, { error: 'not_on_team' });

  const refused = teamRefusal(authz.membership, { kind: 'set_rights', target: target.role, rights });
  if (refused) return json(res, 403, { error: refused });

  if (!(await setSeatRights(db, ws, userId, rights))) return json(res, 404, { error: 'not_on_team' });
  json(res, 200, { user_id: userId, rights });
}

/**
 * The open or lapsed invite this request names, if it is this workspace's —
 * and whether this seat may act on it. An invite is acted on under the same
 * rule that would have let this seat write it, so an Admin cannot resend, edit
 * or cancel an invite that makes someone an Admin.
 */
function pendingInvite(
  ctx: ChangeContext,
):
  | { ok: false; status: 400 | 403 | 404; error: string }
  | { ok: true; invite: TeamListing['invites'][number] } {
  const inviteId = typeof ctx.body?.invite_id === 'string' ? ctx.body.invite_id : '';
  if (!UUID_RE.test(inviteId)) return { ok: false, status: 400, error: 'bad_invite' };
  const found = ctx.team.invites.find((i) => i.id === inviteId);
  if (!found) return { ok: false, status: 404, error: 'no_such_invite' };
  const refused = teamRefusal(ctx.authz.membership, { kind: 'invite', role: found.role, rights: found.rights });
  if (refused) return { ok: false, status: 403, error: refused };
  return { ok: true, invite: found };
}

async function resend(ctx: ChangeContext): Promise<void> {
  const found = pendingInvite(ctx);
  if (!found.ok) return json(ctx.res, found.status, { error: found.error });
  const again = await resendInvite(ctx.db, ctx.ws, found.invite.id);
  if (!again) return json(ctx.res, 404, { error: 'no_such_invite' });
  const link = `${ctx.base}/app/#/invite/${again.shareToken}`; // CVL-462 row 2: the inviter's copy is the share link
  const mail = renderInviteEmail({
    workspaceName: ctx.workspaceName,
    invitedByEmail: ctx.authz.account.email,
    inviteeEmail: again.invite.email,
    role: again.invite.role,
    expiresOn: humanDate(again.invite.expires_at),
    inviteUrl: `${ctx.base}/app/#/invite/${again.token}`,
    unsubscribeUrl: null,
  });
  const sent = await ctx.send({ to: again.invite.email, subject: mail.subject, text: mail.text, html: mail.html });
  json(ctx.res, 200, { ...again.invite, emailed: sent.ok, link });
}

async function editPendingInvite(ctx: ChangeContext): Promise<void> {
  const found = pendingInvite(ctx);
  if (!found.ok) return json(ctx.res, found.status, { error: found.error });
  const role = ctx.body?.role;
  if (role !== 'admin' && role !== 'member') return json(ctx.res, 400, { error: 'bad_role' });
  const rawRights = Array.isArray(ctx.body?.rights) ? ctx.body.rights : [];
  if (!rawRights.every(isRight)) return json(ctx.res, 400, { error: 'bad_rights' });
  const rights = [...new Set(rawRights as Right[])];
  // The NEW role and rights face the rule too, not only the ones being replaced.
  const refused = teamRefusal(ctx.authz.membership, { kind: 'invite', role: role as InvitableRole, rights });
  if (refused) return json(ctx.res, 403, { error: refused });
  const edited = await editInvite(ctx.db, ctx.ws, found.invite.id, role as InvitableRole, rights);
  if (!edited) return json(ctx.res, 404, { error: 'no_such_invite' });
  json(ctx.res, 200, edited);
}

async function cancel(ctx: ChangeContext): Promise<void> {
  const found = pendingInvite(ctx);
  if (!found.ok) return json(ctx.res, found.status, { error: found.error });
  if (!(await cancelInvite(ctx.db, ctx.ws, found.invite.id))) return json(ctx.res, 404, { error: 'no_such_invite' });
  json(ctx.res, 200, { cancelled: true });
}

const ACTIONS: Record<string, (ctx: ChangeContext) => Promise<void>> = {
  invite,
  remove,
  set_rights: setRights,
  resend,
  edit_invite: editPendingInvite,
  cancel,
};

export async function handleTeamRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: TeamRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  const db = deps.store as unknown as DbDriver;

  /**
   * THE ACCEPT CARD (Q32), read before anyone signs in. No account and no
   * workspace: the link's token is the credential. A link that opens nothing
   * — cancelled, accepted, never issued — is one 404, so a guessed token
   * cannot tell those apart. Mounted without a session in the production
   * wrapper for exactly this route.
   */
  if (url.pathname === '/connect/team/invite' && method === 'GET') {
    const token = url.searchParams.get('token') ?? '';
    const card = token.length > 0 && token.length <= 200 ? await lookupInvite(db, token) : null;
    if (!card) return (json(res, 404, { error: 'no_such_invite' }), true);
    return (json(res, 200, card), true);
  }

  /**
   * ACCEPT, for someone already signed in (Q32). The address checked is the
   * one on the verified account cookie, never one in the body, so accepting as
   * somebody else means signing in as them (Q13, CVL-25/H2).
   */
  if (url.pathname === '/connect/team/accept' && method === 'POST') {
    const account = await readAccount(req, deps.env, deps.store);
    if (!account) return (json(res, 401, { error: 'authentication required' }), true);
    const body = await deps.readJson(req);
    const token = typeof body?.token === 'string' ? body.token : '';
    if (token.length === 0 || token.length > 200) return (json(res, 400, { error: 'bad_token' }), true);
    const claimed = await claimInvite(db, account.userId, account.email, token);
    if (claimed.ok) return (json(res, 200, { workspace_id: claimed.workspaceId }), true);
    if (claimed.reason === 'wrong_email') {
      return (json(res, 403, { error: 'wrong_email', invited_email: claimed.invitedEmail }), true);
    }
    if (claimed.reason === 'expired') return (json(res, 410, { error: 'expired' }), true);
    return (json(res, 404, { error: 'no_such_invite' }), true);
  }

  if (url.pathname !== '/connect/team') return false;

  if (method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) return (json(res, 400, { error: 'bad_workspace' }), true);
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) return (json(res, authz.status, { error: authz.error }), true);
    // `you` is the viewer's own seat, so the card draws only the controls that
    // seat can use rather than buttons that would answer 403.
    const you = { user_id: authz.account.userId, role: authz.membership.role, rights: authz.membership.rights };
    return (json(res, 200, { ...(await listTeam(db, ws)), you }), true);
  }

  if (method !== 'POST') return false;

  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) return (json(res, 400, { error: 'bad_workspace' }), true);
  // THE TEAM RIGHT, BEFORE ANY FIELD IS READ, so a refused caller learns nothing
  // about the workspace — not even which addresses are already on it.
  const authz = await deps.requireRole(req, ws, 'team');
  if (!authz.ok) return (json(res, authz.status, { error: authz.error }), true);

  const run = ACTIONS[String(body?.action)];
  if (!run) return (json(res, 400, { error: 'unknown_action' }), true);

  const [workspace] = await deps.store.query<{ name: string }>('select name from workspaces where id = $1', [ws]);
  await run({
    res,
    body,
    ws,
    authz,
    db,
    deps,
    base: deps.appBaseUrl.replace(/\/+$/, ''),
    send: deps.sendEmail ?? ((message) => getTransactionalEmailProvider().send({ ...message, log: { lane: 'team' } })),
    team: await listTeam(db, ws),
    workspaceName: workspace?.name ?? 'this workspace',
  });
  return true;
}
