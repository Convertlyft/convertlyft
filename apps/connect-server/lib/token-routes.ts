/**
 * TOKEN MANAGEMENT — mint, list, revoke.
 *
 *   GET    /api/tokens?ws=       what this workspace has issued
 *   POST   /api/tokens           mint one, plaintext returned EXACTLY ONCE
 *   POST   /api/tokens/revoke    kill one by id
 *
 * WHY THESE ARE HERE AND NOT ON mcp-server.
 *
 * Minting a credential is an OWNER action, and a credential must never be able
 * to mint another one. mcp-server authenticates PATs and nothing else, so
 * putting the mint route there would mean either a PAT could mint a PAT — a
 * privilege escalation with no ceiling, since a token could mint one with
 * scopes it does not itself hold — or that server would need a second
 * authentication scheme just for three routes.
 *
 * This service already has the owner gate the dashboard uses, so the split
 * falls where the trust boundary actually is: the owner mints here, the agent
 * spends there. The two processes share only the `api_tokens` table.
 *
 * THERE IS NO SERVICE-WIDE GATE IN FRONT OF THIS FILE ANY MORE. `X-Owner-Token`
 * used to be applied once by the caller, and this header used to say "nothing
 * below re-checks it". That is deleted (`docs/DESIGN.md` §7.2), and every route
 * below now carries its OWN `requireRole` — writes at `owner`, reads at
 * `member`. A NEW ROUTE ADDED HERE WITHOUT THAT CALL IS OPEN. Its refusal cases
 * belong in this family's `*-authz.test.ts`.
 *
 * Same contract as the board and brokered handlers: answers `true` when it
 * handled the request, `false` otherwise.
 *
 * THE PLAINTEXT IS RETURNED ONCE AND IS NOT RECOVERABLE. `mintApiToken` stores
 * a sha256 of the secret and keeps `token_id` in the clear for an O(1) lookup;
 * there is no route, here or anywhere, that can give a token back. That is why
 * the list route returns `PublicApiToken` rows — the type is literally
 * `Omit<ApiTokenRow, 'secret_hash'>`, so the digest cannot leave this process
 * by accident.
 */

import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { Authz, RequireRole } from './authz.ts';
import {
  API_SCOPES,
  DEFAULT_TOKEN_DAYS,
  MAX_TOKEN_DAYS,
  MAX_TOKEN_NAME,
  listApiTokens,
  mintApiToken,
  revokeApiToken,
  type ApiScope,
} from '../../../packages/db/src/api-tokens.ts';

export interface TokenRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** 401 unauthenticated · 403 non-member · 403 member-when-owner-required. */
  requireRole: RequireRole;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Answer a refusal, and say `true` — the handler is done with this request. */
function refuse(res: http.ServerResponse, denied: Extract<Authz, { ok: false }>): true {
  json(res, denied.status, { error: denied.error });
  return true;
}

/**
 * WHO A MINTED TOKEN IS ATTRIBUTED TO — and why this is no longer a query.
 *
 * `api_tokens.created_by` carries a foreign key to `auth.users`, and the
 * resolver on the other door refuses a token whose creator has left the
 * workspace. Before Phase 2 this service had no session on these routes, so it
 * guessed: it read whichever `workspace_members` row sorted first and, when
 * there was none, refused 409 `no_owner` rather than mint a token that would
 * fail its own first call.
 *
 * `requireRole` now resolves the ACTUAL account making the request, so the
 * honest attribution is available for free — `authz.account.userId`, which is
 * what `.archive/web/app/api/tokens/route.ts:82` already uses. It is also
 * strictly better than the guess: the token belongs to the person who minted
 * it rather than to whichever owner row sorted first.
 *
 * THE `no_owner` BRANCH WENT WITH THE QUERY. It guarded a guess at WHO minted;
 * the mint is now attributed to `authz.account.userId`, the seat that actually
 * passed `requireRole(..., 'api_access')` — the Owner, or a seat the Owner gave
 * API access (TEAM-INVITES §3.2). Nothing about the attribution needs an owner
 * row to exist, so there is nothing left for that branch to protect.
 */

export async function handleTokenRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: TokenRouteDeps,
): Promise<boolean> {
  const { store, readJson, workspaceFrom, requireRole } = deps;
  const path = url.pathname;
  const method = req.method ?? 'GET';

  if (path === '/api/tokens' && method === 'GET') {
    const ws = workspaceFrom(url, null);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    // A READ, so `member` — matching `.archive/web/app/api/tokens/route.ts:40`
    // exactly. Seeing which credentials exist is how a member knows what to
    // ask the owner to revoke.
    const authz = await requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    // `PublicApiToken` — the digest is not in this type and so cannot be in
    // this body.
    // QA-132: revoked rows too, marked, for the "Expired or revoked" fold (as the archived route).
    json(res, 200, { tokens: await listApiTokens(store, ws, { includeRevoked: true }) });
    return true;
  }

  if (path === '/api/tokens' && method === 'POST') {
    // CVL-990 F1, as `.archive/web/app/api/tokens/route.ts`: a credential never mints one. A request that presents an
    // Authorization header (any scheme) is refused before the body or the cookie is read.
    if ((req.headers.authorization ?? '').trim() !== '') {
      json(res, 403, {
        error: 'a token cannot create a token: sign in and send this without an Authorization header',
        code: 'token_cannot_mint',
      });
      return true;
    }
    const body = await readJson(req);
    const ws = workspaceFrom(url, body);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    // MINTING IS AN OWNER ACTION — `.archive/web/app/api/tokens/route.ts:55`.
    // Checked BEFORE any field validation, so a refusal reveals nothing about
    // a workspace the caller has no role in, and long before `mintApiToken`:
    // the plaintext exists exactly once, in the success response, and a
    // refusal must never be the thing that creates it.
    const authz = await requireRole(req, ws, 'api_access');
    if (!authz.ok) return refuse(res, authz);

    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (name.length === 0 || name.length > MAX_TOKEN_NAME) {
      json(res, 400, {
        error: 'bad_name',
        detail: `A token needs a name of 1 to ${MAX_TOKEN_NAME} characters. An unnamed token is one nobody dares revoke.`,
      });
      return true;
    }

    const asked = Array.isArray(body?.scopes) ? body.scopes : [];
    // VALIDATED AGAINST THE VOCABULARY BEFORE THE MINT, so an unknown scope is
    // a named refusal rather than a database constraint error the owner cannot
    // read. `mintApiToken` asserts this too — this is the message, not the gate.
    const unknown = asked.filter((s: unknown) => typeof s !== 'string' || !API_SCOPES.includes(s as ApiScope));
    if (asked.length === 0 || unknown.length > 0) {
      json(res, 400, {
        error: 'bad_scopes',
        detail:
          asked.length === 0
            ? 'A token with no scopes can read nothing. Tick at least one.'
            : `No scope called ${unknown.join(', ')}.`,
        available: API_SCOPES,
      });
      return true;
    }

    const days = typeof body?.expires_in_days === 'number' ? body.expires_in_days : DEFAULT_TOKEN_DAYS;
    if (!Number.isInteger(days) || days < 1 || days > MAX_TOKEN_DAYS) {
      json(res, 400, { error: 'bad_expiry', detail: `Expiry is 1 to ${MAX_TOKEN_DAYS} days.` });
      return true;
    }

    const minted = await mintApiToken(store, {
      workspaceId: ws,
      createdBy: authz.account.userId,
      name,
      scopes: asked as ApiScope[],
      expiresInDays: days,
    });
    // THE ONLY TIME THE PLAINTEXT EXISTS. Not logged here, not recoverable
    // after this response, and the row beside it carries no way to derive it.
    json(res, 201, { token: minted.token, row: minted.row });
    return true;
  }

  // Two spellings of one revoke. `DELETE /api/tokens/:id?ws=` is what the
  // dashboard sends, because that is the route production serves
  // (`.archive/web/app/api/tokens/[id]/route.ts`); `POST /api/tokens/revoke`
  // stays for the callers that already speak it.
  const deleteId = method === 'DELETE' ? /^\/api\/tokens\/([^/]+)$/.exec(path)?.[1] : undefined;
  if ((path === '/api/tokens/revoke' && method === 'POST') || deleteId !== undefined) {
    const body = deleteId !== undefined ? null : await readJson(req);
    const ws = workspaceFrom(url, body);
    const id = deleteId ?? (typeof body?.id === 'string' ? body.id : '');
    if (!ws || id.length === 0) {
      json(res, 400, { error: 'bad_request' });
      return true;
    }
    // The same spelling of the same decision as
    // `.archive/web/app/api/tokens/[id]/route.ts:40` DELETE — both now the
    // API access right (TEAM-INVITES §3.2).
    const authz = await requireRole(req, ws, 'api_access');
    if (!authz.ok) return refuse(res, authz);
    const revoked = await revokeApiToken(store, ws, id);
    // Scoped to the workspace inside the statement, so an id from another
    // tenant answers not_found rather than revoking somebody else's token.
    json(res, revoked ? 200 : 404, revoked ? { revoked: true } : { error: 'not_found' });
    return true;
  }

  return false;
}
