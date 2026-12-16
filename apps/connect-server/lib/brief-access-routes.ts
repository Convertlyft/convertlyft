/**
 * CVL-388 S28-b (R-S28-01/16) — WRITER INVITES, WITH SIGN-IN, TO ONE CONTENT BRIEF (0437, brief-access.ts).
 *
 * SHIPS DARK: every path here answers 404 unless CVL_WRITER_INVITES=1, and the email is sent only with
 * CVL_WRITER_INVITE_MAIL=1 too (owner 2026-10-21: no visible UI until the stills are approved).
 *
 *   GET  /connect/brief-access?ws&brief_id                          Owner/Admin: who has, or was invited to, the brief
 *   POST /connect/brief-access {ws, action:'invite', brief_id, email} Owner/Admin: invite (or re-send) one address
 *   POST /connect/brief-access {ws, action:'revoke', id}              Owner/Admin: end an invite or an access at once
 *   GET  /connect/brief-access/invite?token                          no session: the accept card (one 404 for any dead link)
 *   POST /connect/brief-access/accept {token}                         signed in: the account's own address must match, confirmed
 *   GET  /connect/brief-access/brief?id                               signed in: the one brief this writer was invited to
 *
 * WHO MAY INVITE: the Owner and Admins only (Orchestrator 2026-10-21), checked on the seat before any field is read.
 * WHAT THE WRITER READS: the brief as the SEO room reads it (readBrief + readBriefFacts, no second path), minus the
 * site's own numbers (`why`: its visits and results; `searches`: its Search Console queries) and the viewer's notify
 * flags — an allow-list, WRITER_KEYS. Nothing else of the site.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import type { EnvMap } from './config.ts';
import { readAccount } from './account.ts';
import {
  claimBriefInvite, inviteWriter, listBriefAccess, lookupBriefInvite, revokeBriefAccess, writerBrief,
} from '../../../packages/db/src/brief-access.ts';
import { renderBriefInviteEmail } from '../../../packages/db/src/notice-email-templates.ts';
import {
  getTransactionalEmailProvider,
  type TransactionalMessage,
  type TransactionalSendResult,
} from '../../../packages/db/src/transactional-email.ts';
import type { PgDriver as DbDriver } from '../../../packages/db/src/driver.ts';
import { readBrief } from '../../web/seo-room-reads.mjs';
import { readBriefFacts } from '../../web/seo-brief-facts.mjs';

export interface BriefAccessRouteDeps {
  env: EnvMap;
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
  appBaseUrl: string;
  sendEmail?: (message: TransactionalMessage) => Promise<TransactionalSendResult>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * What a writer may read of a brief: an ALLOW-list, so a field added to the room's read later stays out until it is
 * named here. Left out on purpose: `why` (the site's visits and results), `searches` (its own Search Console queries,
 * with impressions, clicks and position) and the viewer's notify flags (PRE-PASS #1339, Pane 18).
 */
export const WRITER_KEYS = [
  'benchmark', 'briefId', 'checklist', 'decisions', 'evidence', 'facts', 'failures', 'generatedAt', 'groups', 'keyword',
  'market', 'page', 'read', 'reason', 'relevance', 'state', 'status', 'suggestions', 'suggestionsStatus', 'titlesOnly', 'topUrls',
] as const;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}
const humanDate = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const tokenOf = (v: unknown): string => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : '');

export async function handleBriefAccessRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: BriefAccessRouteDeps,
): Promise<boolean> {
  if (url.pathname !== '/connect/brief-access' && !url.pathname.startsWith('/connect/brief-access/')) return false;
  if (deps.env.CVL_WRITER_INVITES !== '1') return (json(res, 404, { error: 'not_found' }), true);
  const db = deps.store as unknown as DbDriver;
  const method = req.method ?? 'GET';

  if (url.pathname === '/connect/brief-access/invite' && method === 'GET') {
    const token = tokenOf(url.searchParams.get('token'));
    const card = token ? await lookupBriefInvite(db, token) : null;
    return (card ? json(res, 200, card) : json(res, 404, { error: 'no_such_invite' }), true);
  }

  if (url.pathname === '/connect/brief-access/accept' && method === 'POST') {
    const account = await readAccount(req, deps.env, deps.store);
    if (!account) return (json(res, 401, { error: 'authentication required' }), true);
    const token = tokenOf((await deps.readJson(req))?.token);
    if (!token) return (json(res, 400, { error: 'bad_token' }), true);
    const claimed = await claimBriefInvite(db, account.userId, account.email, token);
    if (claimed.ok) return (json(res, 200, { brief_id: claimed.briefId }), true);
    if (claimed.reason === 'wrong_email') return (json(res, 403, { error: 'wrong_email', invited_email: claimed.invitedEmail }), true);
    if (claimed.reason === 'expired') return (json(res, 410, { error: 'expired' }), true);
    if (claimed.reason === 'unconfirmed') return (json(res, 403, { error: 'email_unconfirmed', message: 'Confirm your email first.' }), true);
    return (json(res, 404, { error: 'no_such_invite' }), true);
  }

  if (url.pathname === '/connect/brief-access/brief' && method === 'GET') {
    const account = await readAccount(req, deps.env, deps.store);
    if (!account) return (json(res, 401, { error: 'authentication required' }), true);
    const id = url.searchParams.get('id') ?? '';
    // One 404 for a malformed id, someone else's brief and a revoked access: a guess learns nothing.
    const found = UUID_RE.test(id) ? await writerBrief(db, account.userId, id) : null;
    if (!found) return (json(res, 404, { error: 'no_such_brief' }), true);
    const brief = await readBriefFacts(deps.store, found.workspaceId,
      await readBrief(deps.store, found.workspaceId, { keyword: found.keyword, market: found.locationCode }));
    const shown = Object.fromEntries(Object.entries(brief).filter(([k]) => (WRITER_KEYS as readonly string[]).includes(k)));
    return (json(res, 200, { brief: shown }), true);
  }

  if (url.pathname !== '/connect/brief-access') return (json(res, 404, { error: 'not_found' }), true);

  const body = method === 'POST' ? await deps.readJson(req) : null;
  const ws = deps.workspaceFrom(url, body);
  if (!ws) return (json(res, 400, { error: 'bad_workspace' }), true);
  // THE SEAT FIRST, before any field is read: the Owner and Admins only.
  const authz = await deps.requireRole(req, ws, 'member');
  if (!authz.ok) return (json(res, authz.status, { error: authz.error }), true);
  if (authz.membership.role !== 'owner' && authz.membership.role !== 'admin') {
    return (json(res, 403, { error: 'owner_or_admin_only' }), true);
  }

  if (method === 'GET') {
    const briefId = url.searchParams.get('brief_id') ?? '';
    if (!UUID_RE.test(briefId)) return (json(res, 400, { error: 'bad_brief' }), true);
    return (json(res, 200, { access: await listBriefAccess(db, ws, briefId) }), true);
  }
  if (method !== 'POST') return (json(res, 405, { error: 'method_not_allowed' }), true);

  if (body?.action === 'revoke') {
    const id = typeof body.id === 'string' && UUID_RE.test(body.id) ? body.id : null;
    if (!id) return (json(res, 400, { error: 'bad_id' }), true);
    return ((await revokeBriefAccess(db, ws, id)) ? json(res, 200, { revoked: true }) : json(res, 404, { error: 'no_such_access' }), true);
  }
  if (body?.action !== 'invite') return (json(res, 400, { error: 'unknown_action' }), true);
  const briefId = typeof body.brief_id === 'string' && UUID_RE.test(body.brief_id) ? body.brief_id : null;
  if (!briefId) return (json(res, 400, { error: 'bad_brief' }), true);
  const out = await inviteWriter(db, { workspaceId: ws, briefId, email: String(body.email ?? ''), invitedBy: authz.account.userId });
  if (!out.ok) return (json(res, out.reason === 'no_such_brief' ? 404 : out.reason === 'bad_email' ? 400 : 409, { error: out.reason }), true);

  const link = `${deps.appBaseUrl.replace(/\/+$/, '')}/app/#/brief-invite/${encodeURIComponent(out.token)}`;
  let emailed = false;
  if (deps.env.CVL_WRITER_INVITE_MAIL === '1') {
    const [w] = await deps.store.query<{ name: string; keyword: string }>(
      'select w.name, b.keyword from workspaces w join seo_briefs b on b.workspace_id = w.id where w.id = $1 and b.id = $2', [ws, briefId]);
    const mail = renderBriefInviteEmail({
      workspaceName: w?.name ?? 'a site', invitedByEmail: authz.account.email, inviteeEmail: out.access.email,
      keyword: w?.keyword ?? '', expiresOn: humanDate(out.access.expires_at), inviteUrl: link,
    });
    const send = deps.sendEmail ?? ((m: TransactionalMessage) => getTransactionalEmailProvider().send({ ...m, log: { lane: 'team' } }));
    emailed = (await send({ to: out.access.email, subject: mail.subject, text: mail.text, html: mail.html })).ok;
  }
  return (json(res, 200, { access: out.access, resent: out.resent, emailed, link }), true);
}
