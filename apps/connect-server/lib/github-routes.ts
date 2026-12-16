/**
 * The two routes GitHub sends here: the App install callback, and the webhook.
 *
 * WHY THESE TWO ARE TOGETHER, AND WHY THEIR GATES DIFFER.
 *
 * Every other route on this service resolves `(user, workspace) -> role` from
 * the `__Host-cvl_account` cookie, inside the route. These two arrive from GitHub,
 * but they are NOT the same kind of caller:
 *
 *   webhook   a server-to-server POST from GitHub's machines. It holds no
 *             cookie and never will, so a role check would break it outright.
 *             Gated by GitHub's HMAC over the RAW body, in `github-webhook.ts`.
 *   callback  the person's OWN BROWSER, returned by github.com with a top-level
 *             GET navigation to our origin. That navigation DOES carry our
 *             `__Host-cvl_account` cookie (HttpOnly, Secure, SameSite=Lax — Lax is
 *             sent on top-level GETs). So it is gated by the signed state
 *             (10-minute HMAC naming the workspace AND the account that started
 *             the install), by that session being THE SAME account, by the
 *             `connections` right on the workspace re-read now, by an
 *             installation-ownership check that exchanges the OAuth code, and by
 *             a refusal to bind an installation already bound to a workspace
 *             the caller is not a member of.
 *
 * WHY THE SESSION IS REQUIRED. The callback used to run with no session, on the
 * belief that github.com presents no cookie. That was right for the webhook and
 * wrong for the callback, and it left a cross-account bind: an owner of
 * workspace A mints an install link and sends it to somebody else; they install
 * and authorise; their browser comes back with a code that genuinely holds
 * THEIR installation; and it bound to A. The ownership check proves the browser
 * holds the installation — only the session proves the browser is A's owner.
 *
 * Every callback refusal REDIRECTS with a reason rather than answering 401: a
 * person is looking at this, and a bare status is a dead end.
 *
 * Both are mounted above the role-gated handlers in `server.ts` because the
 * webhook must be, and the callback does its own role check here. Same
 * contract as the handlers beside them — `true` when handled, `false` when
 * the path was not their own.
 */

import type http from 'node:http';
import type { ConnectConfig, EnvMap } from './config.ts';
import { readAccount } from './account.ts';
import type { RequireRole } from './authz.ts';
import { bindNativeConnection, findNativeConnections, type PgDriver } from './connections-store.ts';
import { getMembership } from '../../../packages/db/src/members.ts';
import { verifyInstallationOwnership, verifyInstallState } from './github-install.ts';
import { handleGithubWebhook } from './github-webhook.ts';

/** A webhook body is a GitHub payload, not a form post. One megabyte. */
export const MAX_WEBHOOK_BODY = 1024 * 1024;

export interface GithubRouteDeps {
  env: EnvMap;
  config: ConnectConfig;
  store: PgDriver;
  fetchImpl: typeof fetch;
  /** The server's own capped body reader, passed in rather than re-implemented
   *  so both files cannot disagree about the cap. */
  readBody: (req: http.IncomingMessage, cap: number) => Promise<Buffer | null>;
  /** The redirect back to the channels page with an outcome — and the site,
   *  once the signed state has named it. */
  back: (res: http.ServerResponse, outcome: string, ws?: string) => void;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  /** The service's role gate — the callback re-checks the `connections` right. */
  requireRole: RequireRole;
}

export async function handleGithubRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: GithubRouteDeps,
): Promise<boolean> {
  const { env, config, store, fetchImpl, readBody, back, json, requireRole } = deps;
  const path = url.pathname;
  const method = req.method ?? 'GET';

  /** The browser, back from github.com — signed state + the same signed-in
   *  account + the connections right + installation ownership, then bind. */
  if (path === '/connect/github/callback' && method === 'GET') {
    const installationId = (url.searchParams.get('installation_id') ?? '').trim();
    // Digits only: it reaches a text column and a URL path segment.
    if (!/^\d{1,20}$/.test(installationId)) {
      back(res, 'error&reason=bad_installation');
      return true;
    }

    const state = verifyInstallState(url.searchParams.get('state'), Date.now(), env);
    if (!state.ok) {
      back(res, state.reason === 'expired' ? 'error&reason=expired' : 'error&reason=bad_state');
      return true;
    }

    // WHO IS IN THE BROWSER, before anything is spent: the OAuth code is
    // single-use at GitHub, so a refused caller must not burn it.
    const account = await readAccount(req, env, store);
    if (!account) {
      back(res, 'error&reason=signed_out');
      return true;
    }
    // The account that started the install, and nobody else. A forwarded
    // install link is the attack this exists for, so it is told apart from a
    // plain missing right — and checked before membership, because the person
    // a link was forwarded to is usually not a member at all.
    if (account.userId !== state.userId) {
      back(res, 'error&reason=wrong_account');
      return true;
    }
    // Re-read now, not trusted from when the link was minted.
    const authz = await requireRole(req, state.workspaceId, 'connections');
    if (!authz.ok) {
      back(res, 'error&reason=forbidden');
      return true;
    }

    // The check that ties the installation_id in the query string to the
    // person in the browser: exchange the OAuth code and list the
    // installations THEY can see. Fails closed on every refusal.
    const owns = await verifyInstallationOwnership(url.searchParams.get('code'), installationId, {
      fetchImpl,
      env,
    });
    if (!owns.ok) {
      back(res, owns.reason === 'not_yours' ? 'error&reason=not_yours' : 'error&reason=unverified', state.workspaceId);
      return true;
    }

    // One installation may serve several of the SAME person's sites. It may
    // not be pulled into a workspace when it is already bound to one this
    // caller is not a member of — that binding belongs to somebody else.
    const existing = await findNativeConnections(store, 'github', installationId);
    for (const row of existing) {
      if (row.workspace_id === state.workspaceId) continue;
      if (!(await getMembership(store, row.workspace_id, authz.account.userId))) {
        back(res, 'error&reason=already_bound', state.workspaceId);
        return true;
      }
    }

    await bindNativeConnection(store, state.workspaceId, 'github', config.environment, installationId);
    // Connected, but with no repository chosen yet — the vault answers
    // needs_selection until one is picked, which stops a push landing in a
    // repository nobody named.
    back(res, 'connected', state.workspaceId);
    return true;
  }

  /** GitHub telling us the owner changed their mind — the logic lives in
   *  lib/github-webhook.ts; here is only the raw-body read it must be fed. */
  if (path === '/connect/github/webhook' && method === 'POST') {
    const raw = (await readBody(req, MAX_WEBHOOK_BODY))?.toString('utf8');
    if (raw === undefined || raw === null) {
      json(res, 400, { error: 'invalid body' });
      return true;
    }
    const outcome = await handleGithubWebhook(
      store,
      env,
      raw,
      (req.headers['x-hub-signature-256'] as string) ?? null,
      (req.headers['x-github-event'] as string) ?? null,
      (req.headers['x-github-delivery'] as string) ?? null,
    );
    json(res, outcome.status, outcome.body);
    return true;
  }

  return false;
}
