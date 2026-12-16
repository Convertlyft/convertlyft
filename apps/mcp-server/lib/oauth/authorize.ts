/**
 * THE AUTHORIZATION ENDPOINT — the browser half of the flow.
 *
 * GET renders the consent screen. POST is the press. Nothing is written to the
 * database until the press, and what the press writes is one authorization
 * code bound to one workspace.
 *
 * THE GRANT IS ALWAYS A WORKSPACE, NEVER AN ACCOUNT. An owner of three
 * workspaces who connects Claude connects it to ONE of them, chosen on the
 * screen, and the credential that comes out is bound to that workspace by
 * `api_tokens.workspace_id` — the same binding a personal access token has, and
 * the same one `resolvePrincipal` refuses to let a caller talk their way out of
 * with a `workspace_id` query parameter. There is no "all my workspaces" grant
 * and there is no way to ask for one.
 *
 * THE ROLE RULE IS APPLIED AT THE GRANT AND AGAIN AT EVERY CALL. A member's
 * consent cannot mint a write scope (`splitByRole` here), and a credential
 * whose creator is LATER demoted to member cannot exercise one either
 * (`principal.ts`). Two checks, because they answer different questions: this
 * one is about what was granted, that one is about what is still true.
 */
import { isWriteScope, type ApiScope } from '../../../../packages/db/src/api-tokens';
import { signedInRecently } from '../../../../packages/db/src/account-session';
import { can, getMembership, listWorkspacesForUser } from '../../../../packages/db/src/members';
import { provisionWorkspace } from '../../../../packages/db/src/workspace-provision';
import { anonymousRedirectAllowed, findClient, type OauthClient } from './clients';
import { isUrlClientId, resolveDocumentClient } from './cimd';
import { clientIdentity, signInLabel, type ClientIdentity } from './client-identity';
import {
  consentPage,
  noticePage,
  openConsent,
  sealConsent,
  splitByRole,
  CONSENT_TTL_MS,
  type ConsentWorkspace,
  type PendingConsent,
} from './consent';
import { mintAuthorizationCode } from './codes';
import { AUTHORIZE_PATH } from './metadata';
import { authorizationResponse, oauthGrantable, OAUTH_BOARD_OPT_IN_SCOPE, OAUTH_NOTES_OPT_IN_SCOPE, OAUTH_OPT_IN_SCOPE, OAUTH_OPT_IN_SCOPES, OAUTH_PAGES_OPT_IN_SCOPE, OAUTH_SEO_OPT_IN_SCOPE, parseAuthorizeRequest, resolveRedirectUri } from './request';
import type { OauthDeps } from './routes';
import { ACCOUNT_COOKIE_NAME } from './session';
import {
  callerIp,
  needsSecondFactor,
  NO_API_ACCESS_DETAIL,
  NO_API_ACCESS_TITLE,
  NO_FRAME,
  NO_STORE,
  SECOND_FACTOR_DETAIL,
  spendClientWrite,
} from './routes';

function html(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...NO_STORE, ...NO_FRAME },
  });
}

/** Where a signed-out browser comes back to after signing in. Readable by the
 *  page (not HttpOnly): it carries only this endpoint's own path and query —
 *  a client id, a redirect it registered, a PKCE challenge and a state —
 *  nothing that grants anything. Ten minutes, the consent screen's own life. */
export const OAUTH_NEXT_COOKIE = 'cvl_oauth_next';
export function oauthNextCookie(next: string): string {
  return `${OAUTH_NEXT_COOKIE}=${encodeURIComponent(next)}; Path=/; Max-Age=600; SameSite=Lax; Secure`;
}

/**
 * H3 (SPEED-SCALE-BUILD): a connection is a 90-day credential, so — as for a
 * personal token — the sign-in behind it must be from the last 15 minutes, or a
 * stolen cookie mints itself a token that outlives the session. An older one is
 * sent to sign in again and comes back to `back`. The account cookie is expired
 * here first: the app shows its sign-in only to a browser with no account, and
 * the old sign-in is exactly what is being replaced.
 */
export function signInAgain(deps: OauthDeps, back: string, app: string | null = null): Response {
  const signIn = new URL('/app', deps.appOrigin);
  signIn.searchParams.set('next', back);
  if (app !== null) signIn.searchParams.set('app', app);
  const headers = new Headers({ location: signIn.toString(), ...NO_STORE });
  headers.append('set-cookie', `${ACCOUNT_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0`);
  headers.append('set-cookie', oauthNextCookie(back));
  return new Response(null, { status: 302, headers });
}

/** The consent screen's own address for a pending request, rebuilt from the
 *  signed blob so a press that needs a fresh sign-in comes back to it. */
function authorizePath(pending: PendingConsent): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: pending.clientId,
    redirect_uri: pending.redirectUri,
    code_challenge: pending.codeChallenge,
    code_challenge_method: 'S256',
    scope: pending.scopes.join(' '),
  });
  if (pending.state !== null) q.set('state', pending.state);
  if (pending.resource !== null) q.set('resource', pending.resource);
  return `${AUTHORIZE_PATH}?${q.toString()}`;
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location, ...NO_STORE } });
}

/**
 * The client a request names. A URL client_id is a metadata document
 * (cimd.ts), never a registration lookup, and is named by its host (F8).
 */
async function loadClient(
  deps: OauthDeps,
  clientId: string | null,
  /** Given on the GET: a document never seen before is a new row and a fetch,
   *  so it is counted like a registration (2026-10-10 audit). */
  ip?: string,
): Promise<{ client: OauthClient | null; clientHost: string | null } | { refused: Response }> {
  if (clientId !== null && isUrlClientId(clientId)) {
    if (ip !== undefined && (await findClient(deps.db, clientId)) === null) {
      const retryAfter = await spendClientWrite(deps.db, ip);
      if (retryAfter !== null) {
        return {
          refused: new Response(
            noticePage('Too many new apps from this address', `Nothing has been granted. Try again in ${retryAfter} seconds.`),
            { status: 429, headers: { 'content-type': 'text/html; charset=utf-8', 'retry-after': String(retryAfter), ...NO_STORE, ...NO_FRAME } },
          ),
        };
      }
    }
    const doc = await resolveDocumentClient(deps.db, clientId, deps.fetchClientMetadata);
    if (!doc.ok) {
      return {
        refused: html(
          400,
          noticePage(
            'That app could not be verified',
            `The app identified itself by the address ${clientId}, but ${doc.description}. Nothing has been granted.`,
          ),
        ),
      };
    }
    return { client: doc.client, clientHost: new URL(clientId).host };
  }
  if (clientId !== null && clientId !== '') {
    const client = await findClient(deps.db, clientId);
    // A registration from before 2026-10-10 may still name an unchecked https
    // host. Refused here, before any screen, for GET and POST alike.
    if (client !== null && !client.redirect_uris.every(anonymousRedirectAllowed)) {
      return {
        refused: html(
          400,
          noticePage(
            'That app could not be verified',
            'It registered a return address this server cannot check. Nothing has been granted. If you are the developer, identify the app with a client metadata document.',
          ),
        ),
      };
    }
    return { client, clientHost: null };
  }
  return { client: null, clientHost: null };
}

/** F4: each workspace with its site address, for the domain under its name. */
export async function consentWorkspaces(deps: OauthDeps, userId: string, pinned: string | null): Promise<ConsentWorkspace[]> {
  const all = await listWorkspacesForUser(deps.db, userId);
  const mine = pinned === null ? all : all.filter((w) => w.workspace_id === pinned);
  if (mine.length === 0) return [];
  const sites = await deps.db.query<{ id: string; site_url: string | null }>(
    'select id, site_url from workspaces where id = any($1::uuid[])',
    [mine.map((w) => w.workspace_id)],
  );
  const siteOf = new Map(sites.map((s) => [s.id, s.site_url]));
  return mine.map((w) => ({ workspace_id: w.workspace_id, name: w.name, role: w.role, site_url: siteOf.get(w.workspace_id) ?? null }));
}

/**
 * F6: a typed site address, or null. Stored, never fetched here — but held to
 * the same shape the app's own "Add your site" takes: a web address with a
 * dotted host name, not an IP, not this machine.
 */
export function siteAddress(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 200 || /\s/.test(trimmed)) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /^[0-9.]+$/.test(host) || host.endsWith('.localhost')) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

const SITE_ERROR = 'That is not a web address we can use. Try one like example.com.';

export async function authorizeGet(req: Request, deps: OauthDeps): Promise<Response> {
  const url = new URL(req.url);
  const origin = url.origin;
  const params = url.searchParams;

  // CLIENT AND REDIRECT FIRST, AND THEIR FAILURES ARE RENDERED. RFC 6749
  // §4.1.2.1: a bad client id or an unregistered redirect MUST NOT be
  // automatically redirected to. Doing so is what turns an authorization
  // server into an open redirector.
  const clientId = params.get('client_id');
  const loaded = await loadClient(deps, clientId, callerIp(req));
  if ('refused' in loaded) return loaded.refused;
  const { client, clientHost } = loaded;
  if (client === null) {
    return html(
      400,
      noticePage(
        'That app is not registered here',
        clientId === null || clientId === ''
          ? 'The request named no client at all, so there is nothing to ask you about. Nothing has been granted.'
          : 'The request named a client this server has never registered. Nothing has been granted. If you are the developer, register the client first — the address is in /.well-known/oauth-authorization-server.',
      ),
    );
  }

  const resolved = resolveRedirectUri(client, params.get('redirect_uri'));
  if ('kind' in resolved) return html(resolved.status, noticePage(resolved.title, resolved.detail));

  const verdict = parseAuthorizeRequest(params, client, resolved.redirectUri, origin, deps.resourceOrigin ?? origin);
  if (verdict.kind === 'redirect') {
    return redirect(
      authorizationResponse(verdict.redirectUri, origin, verdict.state, {
        error: verdict.error,
        error_description: verdict.description,
      }),
    );
  }
  if (verdict.kind === 'render') return html(verdict.status, noticePage(verdict.title, verdict.detail));
  const request = verdict.request;
  const identity = clientIdentity({ clientName: client.client_name, clientHost, redirectUri: request.redirectUri });

  // NOBODY SIGNED IN — sent to sign in, carrying the whole authorization
  // request so the press lands where it started. Losing it here means the
  // client has to begin again, and the person has to press twice for one
  // decision.
  const account = await deps.readAccount(req);
  if (account === null) {
    // The sign-in page is the app. The request to come back to rides in a
    // short-lived cookie (and ?next for a page that reads it), because the
    // Google and GitHub round trips drop any query string we put on /app.
    // Only this endpoint's own path is ever written into it, and both readers
    // check that prefix again before following it.
    const signIn = new URL('/app', deps.appOrigin);
    signIn.searchParams.set('next', `${url.pathname}${url.search}`);
    // F1: the sign-in page says which app it is for — only a CHECKED name
    // (client-identity.ts). An unverified app's own name is never sent.
    const app = signInLabel(identity);
    if (app !== null) signIn.searchParams.set('app', app);
    return new Response(null, {
      status: 302,
      headers: {
        location: signIn.toString(),
        'set-cookie': oauthNextCookie(`${url.pathname}${url.search}`),
        ...NO_STORE,
      },
    });
  }
  // H3: an old sign-in is asked again BEFORE the screen, not only at the press.
  if (!signedInRecently(account)) return signInAgain(deps, `${url.pathname}${url.search}`, signInLabel(identity));

  const workspaces = await consentWorkspaces(deps, account.userId, request.pinnedWorkspaceId);

  if (request.pinnedWorkspaceId !== null && workspaces.length === 0) {
    // The client named a workspace this account is not in. Reported to the
    // client rather than rendered: it asked for something specific and the
    // answer is no, which is a thing its own error surface should say.
    return redirect(
      authorizationResponse(request.redirectUri, origin, request.state, {
        error: 'access_denied',
        error_description: 'the signed-in account is not a member of the workspace this request named',
      }),
    );
  }

  // An account in no workspace — every brand-new person — gets the same screen
  // with "Add your site" in place of the list (F6), and comes back to it.
  const pending = { ...request, userId: account.userId, exp: Date.now() + CONSENT_TTL_MS };
  return html(200, renderConsent(deps, origin, pending, identity, workspaces, account.email));
}

function renderConsent(
  deps: OauthDeps,
  origin: string,
  pending: PendingConsent,
  identity: ClientIdentity,
  workspaces: ConsentWorkspace[],
  email: string,
  siteError: string | null = null,
): string {
  return consentPage(
    {
      origin,
      identity,
      redirectUri: pending.redirectUri,
      pending,
      workspaces,
      token: sealConsent(pending, deps.signingKey),
      email,
      siteError,
    },
    isWriteScope,
  );
}

/**
 * F6, the press of "Add your site". The signed blob and the account check have
 * already run, so this is the person the page was shown to. It creates a
 * workspace ONLY for an account that has none (`provisionWorkspace` is
 * idempotent on the account), so a reload, a second press or a forged post
 * from somebody with a workspace creates nothing.
 */
async function addSite(
  deps: OauthDeps,
  origin: string,
  pending: PendingConsent,
  account: { userId: string; email: string },
  rawSite: string,
): Promise<Response> {
  const loaded = await loadClient(deps, pending.clientId);
  if ('refused' in loaded) return loaded.refused;
  if (loaded.client === null) {
    return html(400, noticePage('That app is not registered here', 'Nothing has been granted. Start the connection again from the app that asked.'));
  }
  const identity = clientIdentity({ clientName: loaded.client.client_name, clientHost: loaded.clientHost, redirectUri: pending.redirectUri });
  const fresh = { ...pending, exp: Date.now() + CONSENT_TTL_MS };
  const siteUrl = siteAddress(rawSite);
  if (siteUrl === null) {
    const current = await consentWorkspaces(deps, account.userId, null);
    return html(400, renderConsent(deps, origin, fresh, identity, current, account.email, current.length === 0 ? SITE_ERROR : null));
  }
  const created = await provisionWorkspace(deps.db, { userId: account.userId, name: new URL(siteUrl).hostname, siteUrl });
  const workspaces = await consentWorkspaces(deps, account.userId, null);
  // The new one first, so it is the row that is picked.
  workspaces.sort((a, b) => Number(b.workspace_id === created.workspace_id) - Number(a.workspace_id === created.workspace_id));
  return html(200, renderConsent(deps, origin, fresh, identity, workspaces, account.email));
}

export async function authorizePost(req: Request, deps: OauthDeps): Promise<Response> {
  const origin = new URL(req.url).origin;
  // A cross-site POST is refused before the body is read, as on the device page (device.ts).
  // Defence in depth: the signed consent blob below, SameSite=Lax and no-frame already stop a
  // forged grant. Absent Origin is allowed (some browsers omit it on same-origin form posts).
  const from = req.headers.get('origin');
  if (from !== null && from !== origin) {
    return html(403, noticePage('That form came from another site', 'Nothing has been granted. Start the connection again from the app that asked.'));
  }
  // CVL-990 F1, as `POST /api/tokens`: a credential never mints one. This press authenticates by the account cookie, so
  // one that also presents an Authorization header (any scheme, lib/principal.ts authorizationPresented) grants nothing.
  if ((req.headers.get('authorization') ?? '').trim().length > 0) {
    return html(403, noticePage('This request carried a token', 'A token cannot create a token: sign in and send this without an Authorization header. Nothing has been granted.'));
  }
  const form = new URLSearchParams(await req.text());

  const pending = openConsent(form.get('consent') ?? '', deps.signingKey);
  if (pending === null) {
    // One answer for "forged", "edited" and "expired". The difference is not
    // the presser's business, and the remedy is the same in all three: start
    // the connection again.
    return html(
      400,
      noticePage(
        'That consent form is no longer valid',
        'It may have expired, or this server may have restarted since it was shown. Nothing has been granted. Start the connection again from the app that asked.',
      ),
    );
  }

  // THE COOKIE IS RE-READ AND MUST MATCH THE ACCOUNT THE FORM WAS ISSUED TO.
  // This is what makes the signed blob a CSRF defence and not just tamper
  // protection: a blob can only be obtained by the account it names, so a form
  // submitted with somebody else's session grants nothing.
  const account = await deps.readAccount(req);
  if (account === null || account.userId !== pending.userId) {
    return html(
      400,
      noticePage(
        'That form was shown to a different account',
        'Nothing has been granted. Sign in as the account that started this and try again.',
      ),
    );
  }

  const deny = () =>
    redirect(
      authorizationResponse(pending.redirectUri, origin, pending.state, {
        error: 'access_denied',
        error_description: 'the person signed in declined this request',
      }),
    );
  if (form.get('decision') === 'add_site' && pending.pinnedWorkspaceId === null) {
    return addSite(deps, origin, pending, account, form.get('site_url') ?? '');
  }
  if (form.get('decision') !== 'allow') return deny();
  // The client is re-judged at the press too, so a blob issued before a
  // refusal rule existed cannot outlive it.
  const judged = await loadClient(deps, pending.clientId);
  if ('refused' in judged) return judged.refused;

  const workspaceId = form.get('workspace_id') ?? '';
  if (pending.pinnedWorkspaceId !== null && workspaceId !== pending.pinnedWorkspaceId) {
    return deny();
  }
  // MEMBERSHIP RE-CHECKED AGAINST THE DATABASE, never taken from the form. The
  // form is a list this server rendered, but it arrives back over the wire and
  // a workspace id in a POST body is a caller-supplied string like any other.
  const seat = await getMembership(deps.db, workspaceId, account.userId);
  if (seat === null) return deny();
  // The API access right, as `POST /api/tokens` and the device route require.
  if (!can(seat, 'api_access')) return html(403, noticePage(NO_API_ACCESS_TITLE, NO_API_ACCESS_DETAIL));
  if (needsSecondFactor(deps, account, seat.role)) {
    return html(403, noticePage('Two-step sign-in comes first', SECOND_FACTOR_DETAIL));
  }
  // H3 again at the press: the screen may have been shown inside the window
  // and pressed after it.
  if (!signedInRecently(account)) return signInAgain(deps, authorizePath(pending));

  // Reads as shown, plus the one write the person may tick (OAUTH_OPT_IN_SCOPE).
  // `oauthGrantable` is applied again here so a forged blob carrying another
  // write still grants none.
  const asked: ApiScope[] = [
    ...pending.scopes.filter((s) => oauthGrantable(s) && !OAUTH_OPT_IN_SCOPES.includes(s)),
    ...(form.get('allow_crawl') === '1' ? [OAUTH_OPT_IN_SCOPE] : []),
    ...(form.get('allow_seo') === '1' ? [OAUTH_SEO_OPT_IN_SCOPE] : []),
    ...(form.get('allow_pages') === '1' ? [OAUTH_PAGES_OPT_IN_SCOPE] : []),
    ...(form.get('allow_board') === '1' ? [OAUTH_BOARD_OPT_IN_SCOPE] : []),
    ...(form.get('allow_notes') === '1' ? [OAUTH_NOTES_OPT_IN_SCOPE] : []),
  ];
  const granted: ApiScope[] = splitByRole(asked, seat, isWriteScope).granted;
  if (granted.length === 0) {
    // A member consenting to a write-only request. Refused rather than minted
    // empty: `mintApiToken` refuses a scopeless token because "a token with no
    // scope can read nothing", and a credential that can do nothing is worse
    // than a refusal — it looks connected and answers 403 forever.
    return redirect(
      authorizationResponse(pending.redirectUri, origin, pending.state, {
        error: 'access_denied',
        error_description:
          'every scope this request asked for is a write that this account does not have the right to make in that workspace',
      }),
    );
  }

  const code = await mintAuthorizationCode(deps.db, {
    clientId: pending.clientId,
    workspaceId,
    userId: account.userId,
    scopes: granted,
    redirectUri: pending.redirectUri,
    codeChallenge: pending.codeChallenge,
    resource: pending.resource,
  });

  return redirect(authorizationResponse(pending.redirectUri, origin, pending.state, { code }));
}
