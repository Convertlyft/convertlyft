/**
 * THE AUTHORIZATION REQUEST, PARSED AND JUDGED — with no database and no
 * browser.
 *
 * Pure on purpose. Everything this file decides is decided from the query
 * string and the registered client, so the policy can be read in one place and
 * tested without a Postgres. `authorize.ts` does the I/O and the HTML; it makes
 * none of these decisions.
 *
 * THE ORDER OF THE CHECKS IS THE SECURITY PROPERTY, and RFC 6749 §4.1.2.1 is
 * why:
 *
 *   "If the request fails due to a missing, invalid, or mismatching
 *    redirection URI, or if the client identifier is missing or invalid, the
 *    authorization server SHOULD inform the resource owner of the error and
 *    MUST NOT automatically redirect the user-agent to the invalid
 *    redirection URI."
 *
 * So `client_id` and `redirect_uri` are settled FIRST and their failures are
 * rendered, never redirected — redirecting them is how an authorization server
 * becomes an open redirector. Everything after that point has a proven
 * redirect target and is reported to the client there, because a client that
 * asked for the wrong `response_type` needs to read that in its own callback,
 * not from a page nobody is looking at.
 */
import { API_SCOPES, isWriteScope, type ApiScope } from '../../../../packages/db/src/api-tokens';
import { MCP_PATH, validateResource } from '../resource';
import { redirectUriAllowed, type OauthClient } from './clients';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a client may ask for when it names no scope at all — which is what
 *  every MCP client in the field does today.
 *
 *  THE READS ONLY. A default that included `operator:run` or `memory:write`
 *  would mean the safest possible request — one that asks for nothing —
 *  produced the most powerful possible credential. Least privilege is the only
 *  defensible default, and a client that wants to write can say so and be shown
 *  saying so on the consent screen. */
export const DEFAULT_SCOPES: readonly ApiScope[] = API_SCOPES.filter((s) => !isWriteScope(s));

/**
 * THE OAUTH GRANT CEILING (owner decision, 2026-10-06): a connected app gets
 * READ scopes, plus — only if the person ticks "Allow starting crawls" on the
 * consent screen — `crawl:run`, and (SEO room rebuild, 2026-10-07) — only if
 * they tick "Allow SEO changes" — `seo:write`, and (page types, PT19) — only if they tick "Allow
 * setting page types" — `pages:write`, and (CVL-399, owner 2026-10-21) — only if they tick "Also allow
 * marking to-dos" — `board:write`, and (CVL-878, owner 2026-11-11) — only if they tick "Also allow saving
 * notes" — `memory:write`. No other write is ever granted through this
 * door, whatever the client asks for; a write it asked for is dropped, not
 * refused, so a client that requests everything it saw advertised still
 * connects, read-only.
 */
export const OAUTH_OPT_IN_SCOPE: ApiScope = 'crawl:run';
/** SEO room rebuild (2026-10-07): the second opt-in — the SEO room's free writes. */
export const OAUTH_SEO_OPT_IN_SCOPE: ApiScope = 'seo:write';
/** Page types (PT19): the third — "Also allow setting page types". */
export const OAUTH_PAGES_OPT_IN_SCOPE: ApiScope = 'pages:write';
/** CVL-399 item 13: the fourth — the owner's marks on What to do (cvl_todo_mark, cvl_todo_add; previews unless
 *  dry_run:false). It writes to Convertlyft's to-do list only, never the site, under the seat's Tasks right. */
export const OAUTH_BOARD_OPT_IN_SCOPE: ApiScope = 'board:write';
/** CVL-878 (owner 2026-11-11): the fifth — a note kept in the site's notes (cvl_remember; a preview unless confirm: true).
 *  It adds a note and can never change or delete one, under the seat's right to spend. */
export const OAUTH_NOTES_OPT_IN_SCOPE: ApiScope = 'memory:write';
/** Every opt-in box, in the consent screen's order. */
export const OAUTH_OPT_IN_SCOPES: readonly ApiScope[] = [OAUTH_OPT_IN_SCOPE, OAUTH_SEO_OPT_IN_SCOPE, OAUTH_PAGES_OPT_IN_SCOPE, OAUTH_BOARD_OPT_IN_SCOPE, OAUTH_NOTES_OPT_IN_SCOPE];
export function oauthGrantable(scope: ApiScope): boolean {
  return !isWriteScope(scope) || OAUTH_OPT_IN_SCOPES.includes(scope);
}

/** The consent screen's own words for each opt-in box (consent.ts). */
export const OPT_IN_LABEL: Partial<Record<ApiScope, string>> = {
  [OAUTH_OPT_IN_SCOPE]: 'Also allow starting crawls',
  [OAUTH_SEO_OPT_IN_SCOPE]: 'Also allow SEO changes',
  [OAUTH_PAGES_OPT_IN_SCOPE]: 'Also allow setting page types',
  [OAUTH_BOARD_OPT_IN_SCOPE]: 'Also allow marking to-dos',
  [OAUTH_NOTES_OPT_IN_SCOPE]: 'Also allow saving notes',
};

const DEVELOPER_URL = 'https://convertlyft.example/app/#/developer';
const AI_APPS_URL = 'https://convertlyft.example/app/#/connected-apps';

/**
 * CVL-388 S29: what to do about a missing permission. A connected app (signed
 * in, token named "… (connected app)") fixes it by connecting again with the
 * box ticked; a permission sign-in can never give needs a personal access
 * token; a token holder mints one that carries it.
 */
export function missingScopeRemedy(missing: readonly ApiScope[], opts: { connectedApp: boolean }): string {
  if (!opts.connectedApp) {
    return `Mint a token carrying ${missing.join(' and ')} at ${DEVELOPER_URL}, then send it as the Authorization bearer. cvl_whoami reports what the current one holds.`;
  }
  if (missing.every((s) => oauthGrantable(s))) {
    const boxes = missing.map((s) => OPT_IN_LABEL[s]).filter(Boolean);
    const tick = boxes.length ? `, ticking "${boxes.join('" and "')}" on the Convertlyft page` : '';
    return `Disconnect this app in AI apps (${AI_APPS_URL}) and connect it again${tick}. cvl_whoami reports what the current connection holds.`;
  }
  return `${missing.filter((s) => !oauthGrantable(s)).join(' and ')} cannot be given to a connected app. Use a personal access token carrying it from ${DEVELOPER_URL}.`;
}

/** RFC 6749 §4.1.2.1 / RFC 8707 §2. Nothing invented. */
export type AuthorizeError =
  | 'invalid_request'
  | 'unsupported_response_type'
  | 'invalid_scope'
  | 'invalid_target'
  | 'access_denied'
  | 'server_error';

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scopes: readonly ApiScope[];
  resource: string | null;
  /** The workspace the RESOURCE pinned, when the client asked for the
   *  workspace-scoped endpoint. Null means the account chooses. */
  pinnedWorkspaceId: string | null;
}

/** A failure that must be RENDERED — the client or its redirect is not
 *  trustworthy enough to send anything to. */
export interface RenderableFailure {
  kind: 'render';
  status: 400;
  title: string;
  detail: string;
}

/** A failure that is reported to the client at its own proven redirect. */
export interface RedirectableFailure {
  kind: 'redirect';
  redirectUri: string;
  state: string | null;
  error: AuthorizeError;
  description: string;
}

export type AuthorizeVerdict =
  | { kind: 'ok'; request: AuthorizeRequest }
  | RenderableFailure
  | RedirectableFailure;

/**
 * Does the requested redirect match this registered one?
 *
 * Exact string, with ONE exception RFC 8252 §7.3 requires: an http loopback
 * redirect matches on ANY PORT, because a native app picks a free port at sign-in
 * time. Same host spelling (127.0.0.1 is not localhost), same path, same query;
 * only the port may differ. Applied to registered clients and metadata-document
 * clients alike (Agent Surface S2 / P2). PKCE is what keeps another local process
 * on another port from using a code it catches.
 */
export function redirectMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  if (!redirectUriAllowed(requested)) return false;
  let reg: URL;
  let req: URL;
  try {
    reg = new URL(registered);
    req = new URL(requested);
  } catch {
    return false;
  }
  if (reg.protocol !== 'http:' || req.protocol !== 'http:') return false;
  const host = reg.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== '[::1]' && host !== 'localhost') return false;
  if (req.username !== '' || req.password !== '') return false;
  reg.port = req.port;
  return reg.href === req.href;
}

/**
 * Which redirect_uri this request is for, or a rendered refusal.
 *
 * EXACT STRING MATCH against the registered list (loopback port aside, see
 * `redirectMatches`) — OAuth 2.1's rule, and the reason `clients.ts` sorts
 * and bounds that list rather than accepting patterns. No prefix match, no "same origin is close enough": every one of
 * those is a way to get a code delivered to a path the client never registered.
 *
 * An OMITTED `redirect_uri` resolves to the single registered one, which RFC
 * 6749 §3.1.2.3 permits and several MCP clients rely on. With more than one
 * registered it is ambiguous, and an ambiguous redirect is refused rather than
 * guessed.
 */
export function resolveRedirectUri(
  client: OauthClient,
  requested: string | null,
): { ok: true; redirectUri: string } | RenderableFailure {
  if (requested === null || requested === '') {
    if (client.redirect_uris.length === 1) return { ok: true, redirectUri: client.redirect_uris[0]! };
    return {
      kind: 'render',
      status: 400,
      title: 'That request did not say where to send you back to',
      detail: `${client.client_name} registered ${client.redirect_uris.length} redirect addresses, so this request has to name the one it wants. Nothing has been granted.`,
    };
  }
  if (client.redirect_uris.some((r) => redirectMatches(r, requested))) return { ok: true, redirectUri: requested };
  return {
    kind: 'render',
    status: 400,
    title: 'That is not an address this app registered',
    detail: `${client.client_name} asked to be sent back to a location it never registered, so this server will not send anything there. Nothing has been granted. If you are the developer, register that address and try again.`,
  };
}

/**
 * Judge everything after the redirect is settled.
 *
 * `client` is already loaded and `redirectUri` already proven, so every failure
 * from here is redirectable.
 */
export function parseAuthorizeRequest(
  params: URLSearchParams,
  client: OauthClient,
  redirectUri: string,
  origin: string,
  /** The MCP door the credential is FOR. On production the authorization
   *  server runs on the app origin (where the account cookie is) and the door
   *  on mcp.convertlyft.example, so a `resource` names the other host. Defaults to
   *  `origin` for the one-host deployment this module was written on. */
  resourceOrigin: string = origin,
): AuthorizeVerdict {
  const state = params.get('state');
  const fail = (error: AuthorizeError, description: string): RedirectableFailure => ({
    kind: 'redirect',
    redirectUri,
    state,
    error,
    description,
  });

  if (params.get('response_type') !== 'code') {
    return fail(
      'unsupported_response_type',
      'this server issues an authorization code and nothing else — response_type must be "code"',
    );
  }

  // PKCE, REQUIRED, S256 ONLY.
  //
  // Not "required for public clients" — required, full stop, because every
  // client here IS a public client. And `plain` is refused rather than absent
  // from the advertisement: a server that advertises S256 and quietly accepts
  // `plain` has an attacker-selectable downgrade, and the whole value of PKCE
  // is that the challenge cannot be derived from anything on the wire.
  const method = params.get('code_challenge_method');
  const challenge = params.get('code_challenge');
  if (challenge === null || challenge === '') {
    return fail('invalid_request', 'code_challenge is required — this server runs PKCE on every authorization');
  }
  if (method !== 'S256') {
    return fail(
      'invalid_request',
      `code_challenge_method must be S256${method === 'plain' ? ' — "plain" is refused, not merely unadvertised' : ''}`,
    );
  }
  // The base64url shape of a sha256 digest: 43 characters, no padding.
  if (!/^[A-Za-z0-9\-_]{43}$/.test(challenge)) {
    return fail('invalid_request', 'code_challenge must be the base64url sha256 of the verifier, unpadded');
  }

  const scopeParam = params.get('scope');
  let scopes: readonly ApiScope[];
  if (scopeParam === null || scopeParam.trim() === '') {
    scopes = DEFAULT_SCOPES;
  } else {
    const asked = scopeParam.trim().split(/\s+/);
    // Judged against the whole vocabulary, not one deployment's advertised
    // list: production's door advertises scopes this package's own table does
    // not demand, and a client asking for what it was shown must connect.
    const unknown = asked.filter((s) => !(API_SCOPES as readonly string[]).includes(s));
    if (unknown.length > 0) {
      // Names them. They are the client's own strings, they are not secret, and
      // "invalid_scope" with no list is a refusal a developer has to bisect.
      const known = (API_SCOPES as readonly string[]).filter((s) => unknown.includes(s));
      const note =
        known.length > 0
          ? ` (${known.join(', ')} exists in the vocabulary but nothing on this deployment requires it)`
          : '';
      return fail('invalid_scope', `this server does not offer ${unknown.join(', ')}${note}`);
    }
    // Deduped and put back in CATALOGUE ORDER, so two clients asking for the
    // same set in a different order produce the same grant and the same
    // consent screen.
    const set = new Set(asked);
    // Reads only (the opt-in write is a checkbox on the screen, not a request
    // field). Asked for nothing readable — say, crawl:run alone — the grant is
    // the default reads, so the credential can at least read what it starts.
    const reads = API_SCOPES.filter((s) => set.has(s) && !isWriteScope(s));
    scopes = reads.length > 0 ? reads : DEFAULT_SCOPES;
  }

  // RFC 8707 resource indicators. The canonical endpoint, or the
  // workspace-scoped one — in which case the workspace is PINNED and the
  // consent screen does not offer a choice, because the client already made it.
  const resource = params.get('resource');
  let pinnedWorkspaceId: string | null = null;
  if (resource !== null && resource !== '') {
    const scopedPrefix = `${resourceOrigin}${MCP_PATH}/w/`;
    if (resource.startsWith(scopedPrefix)) {
      const candidate = resource.slice(scopedPrefix.length);
      if (UUID_RE.test(candidate)) pinnedWorkspaceId = candidate;
    }
    // THE FINAL SAY IS `validateResource`, the same function the MCP door uses
    // on every call. Deriving the pin above and then judging it with a second,
    // local comparison is how two doors come to disagree about which resource
    // identifiers this server answers to.
    if (!validateResource(resource, resourceOrigin, pinnedWorkspaceId).ok) {
      return fail('invalid_target', `this server does not answer to ${resource}`);
    }
  }

  return {
    kind: 'ok',
    request: {
      clientId: client.client_id,
      redirectUri,
      state,
      codeChallenge: challenge,
      scopes,
      resource: resource === '' ? null : resource,
      pinnedWorkspaceId,
    },
  };
}

/**
 * The URL a failure is reported at, or a success is delivered to.
 *
 * `iss` ON EVERY ONE (RFC 9207), success and failure alike, because the AS
 * metadata says `authorization_response_iss_parameter_supported: true` — and a
 * client that trusts that flag and finds no `iss` on a failure has to choose
 * between rejecting a legitimate response and ignoring the check.
 */
export function authorizationResponse(
  redirectUri: string,
  origin: string,
  state: string | null,
  params: Record<string, string>,
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  if (state !== null) url.searchParams.set('state', state);
  url.searchParams.set('iss', origin);
  return url.toString();
}
