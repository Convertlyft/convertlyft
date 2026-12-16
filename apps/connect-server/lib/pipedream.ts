import type { EnvMap } from './config.ts';
import { vendorUrl } from './vendor-endpoints.ts';
import {
  ProxyUpstreamError,
  buildProxyPath,
  vendorErrorToken,
  type GoogleApiRequest,
  type GoogleTransport,
  type ProxyUpstream,
} from './google-transport.ts';

/**
 * The Pipedream Connect seam — ported from the old app's `lib/pipedream.ts`
 * onto this service's conventions: configuration arrives as an `EnvMap`
 * argument (never `process.env` at module scope), the fetch implementation is
 * injectable, and the environment is the caller's — this service's
 * `connectConfig` defaults it to `production`, which is the pool the live
 * accounts actually live in. The old code read PIPEDREAM_ENV and defaulted to
 * `development`; on this machine that variable is ABSENT, and the default
 * would query the empty dev pool and report every connection disconnected.
 *
 * Three account operations — mint a connect token (the URL a person consents
 * at), list a workspace's connected accounts, delete one — plus the proxy
 * transport below. OAuth credentials live at Pipedream and never pass through
 * here: the widest thing the account API ever returns is an account id and an
 * app slug, and this service deliberately never asks for more
 * (include_credentials is NOT called — the proxy is the read path).
 *
 * Secrets discipline: PIPEDREAM_CLIENT_SECRET and the minted platform bearer
 * are read, sent to api.pipedream.com, and NEVER logged, thrown, or embedded
 * in an error message. Errors carry HTTP status codes and vendor error names
 * only.
 */

export interface ConnectTokenResult {
  token: string;
  connect_link_url: string;
  expires_at: string;
}

export interface PipedreamAccount {
  id: string;
  app_slug: string;
  healthy: boolean;
}

export interface PipedreamClient {
  mintConnectToken(externalUserId: string): Promise<ConnectTokenResult>;
  /** NEWEST FIRST — reconciliation binds the first healthy account, so the
   *  ordering is part of this contract, not a display preference. */
  listAccounts(externalUserId: string): Promise<PipedreamAccount[]>;
  /** true = the account is confirmed gone (deleted now, or already absent). */
  deleteAccount(accountId: string): Promise<boolean>;
}

export interface PipedreamDeps {
  env: EnvMap;
  /** Which of the project's two account pools every call addresses. */
  environment: 'development' | 'production';
  fetchImpl?: typeof fetch;
}

interface PipedreamConfig {
  clientId: string;
  clientSecret: string;
  projectId: string;
}

function readConfig(env: EnvMap): PipedreamConfig | null {
  const clientId = env.PIPEDREAM_CLIENT_ID;
  const clientSecret = env.PIPEDREAM_CLIENT_SECRET;
  const projectId = env.PIPEDREAM_PROJECT_ID;
  if (!clientId || !clientSecret || !projectId) return null;
  return { clientId, clientSecret, projectId };
}

/** Is there a broker at all on this deployment? Read from the env on every
 *  call, deliberately: the answer must flip the moment the variables are set,
 *  with no restart and no cache to explain. */
export function pipedreamConfigured(env: EnvMap): boolean {
  return readConfig(env) !== null;
}

/** The base lives in lib/vendor-endpoints. */
const API = vendorUrl('pipedream', '');

/** client_credentials access token, cached until shortly before expiry.
 *  Pinned on globalThis so the token cache survives vitest's module-registry
 *  resets between files — two module instances each minting their own token
 *  would double the OAuth traffic for nothing. Keyed by client id so a test
 *  swapping env never reuses another config's token. */
const TOKEN_KEY = '__cvlPipedreamToken__';
const g = globalThis as Record<string, unknown>;

const TOKEN_TIMEOUT_MS = 15_000;

interface CachedToken {
  token: string;
  /** ms epoch after which the cached token is not to be used. */
  goodUntil: number;
}

function tokenCache(): Map<string, CachedToken> {
  let map = g[TOKEN_KEY] as Map<string, CachedToken> | undefined;
  if (!map) {
    map = new Map();
    g[TOKEN_KEY] = map;
  }
  return map;
}

export function resetPipedreamTokenCacheForTesting(): void {
  tokenCache().clear();
}

async function accessToken(
  config: PipedreamConfig,
  fetchImpl: typeof fetch,
): Promise<string> {
  const cached = tokenCache().get(config.clientId);
  if (cached && Date.now() < cached.goodUntil) return cached.token;
  const res = await fetchImpl(`${API}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Pipedream token endpoint responded ${res.status}`);
  // Parsed defensively: a bare `await res.json()` on a malformed 200 throws
  // V8's SyntaxError quoting the first characters of the body — and the body
  // is the token endpoint's answer. Status codes and names only, never a value.
  const body = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    expires_in?: unknown;
  } | null;
  if (typeof body?.access_token !== 'string' || !body.access_token) {
    throw new Error('Pipedream token endpoint responded 200 with no usable access_token');
  }
  const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : 0;
  tokenCache().set(config.clientId, {
    token: body.access_token,
    // A minute of slack so a token never expires mid-request.
    goodUntil: Date.now() + Math.max(0, expiresIn - 60) * 1000,
  });
  return body.access_token;
}

/** The real client, or null when the three variables are absent — the caller
 *  answers its typed refusal (503 pipedream_not_configured) rather than a
 *  thrown string. */
export function createPipedreamClient(deps: PipedreamDeps): PipedreamClient | null {
  const found = readConfig(deps.env);
  if (!found) return null;
  // THE NARROWING, CARRIED INTO THE CLOSURES BELOW.
  //
  // `connectFetch` is a hoisted function DECLARATION, and TypeScript will not
  // carry a narrowing from an enclosing guard into one — it has to assume a
  // hoisted function could be reached before the guard ran. So inside
  // `connectFetch`, `found` reads as `PipedreamConfig | null` and every use of
  // `.projectId` and `.clientId` was unchecked.
  //
  // NOT a live null dereference, and this comment says so rather than
  // overstating it: the early return above means the closure is only ever
  // CREATED when the config is present, so there is no reachable path today
  // where it runs with null. What was missing is the compiler being able to
  // know that — which is what makes the next edit dangerous rather than this
  // one. Moving `connectFetch` out, or adding a second construction path that
  // skips the guard, would have compiled silently.
  //
  // Re-binding to an explicitly typed const is a real narrowing rather than a
  // `!` assertion: `found` IS `PipedreamConfig` at this line, so this assigns
  // with no assertion and nothing is being promised that the type system has
  // not already proved. The closures then close over a binding whose type has
  // no null in it at all.
  const config: PipedreamConfig = found;
  const fetchImpl = deps.fetchImpl ?? fetch;

  async function connectFetch(path: string, init?: RequestInit): Promise<Response> {
    const token = await accessToken(config, fetchImpl);
    return fetchImpl(`${API}/connect/${config.projectId}${path}`, {
      signal: AbortSignal.timeout(30_000), // CVL-462: a default bound; a caller's own signal wins
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        // THE production pin: which of the project's two account pools this
        // call addresses. Sourced from connectConfig, which defaults to
        // 'production' — the pool the live accounts are in.
        'x-pd-environment': deps.environment,
        ...(init?.headers ?? {}),
      },
    });
  }

  return {
    async mintConnectToken(externalUserId) {
      const res = await connectFetch('/tokens', {
        method: 'POST',
        body: JSON.stringify({ external_user_id: externalUserId }),
      });
      if (!res.ok) throw new Error(`Pipedream token mint responded ${res.status}`);
      const body = (await res.json()) as ConnectTokenResult;
      return {
        token: body.token,
        connect_link_url: body.connect_link_url,
        expires_at: body.expires_at,
      };
    },

    async listAccounts(externalUserId) {
      const res = await connectFetch(
        `/accounts?external_user_id=${encodeURIComponent(externalUserId)}`,
      );
      if (!res.ok) throw new Error(`Pipedream accounts list responded ${res.status}`);
      const body = (await res.json()) as {
        data?: Array<{
          id: string;
          healthy?: boolean;
          created_at?: string;
          app?: { name_slug?: string };
        }>;
      };
      // One page is the whole answer here: the reconciliation invariant keeps
      // each workspace at ≤1 account per provider, so a workspace's pool is a
      // handful of rows, never a paginated crawl.
      return (body.data ?? [])
        .slice()
        .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
        .map((account) => ({
          id: account.id,
          app_slug: account.app?.name_slug ?? '',
          // `healthy !== false`: absent maps to true (live-verified by the old
          // app 2026-08-12: every account carried a literal `healthy` field,
          // so absence is an API anomaly, not the normal shape).
          healthy: account.healthy !== false,
        }));
    },

    async deleteAccount(accountId) {
      const res = await connectFetch(`/accounts/${encodeURIComponent(accountId)}`, {
        method: 'DELETE',
      });
      // 404 = already gone, which is the outcome a delete wanted.
      return res.ok || res.status === 404;
    },
  };
}

/** One proxied request, in the shape `fetch` takes it. `headers` are UPSTREAM
 *  headers; `body` is already serialised. */
export interface ProxyFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** `fetch`, but through the Connect Proxy: the upstream's own status and body
 *  come back untouched, for a caller that has to read them. */
export type ProxyFetch = (upstreamUrl: string, init?: ProxyFetchInit) => Promise<Response>;

/**
 * The Pipedream Connect Proxy, one request at a time. Pipedream forwards the
 * request to the decoded upstream URL with the tenant's OAuth credentials
 * injected server-side — tokens never enter this process's memory.
 * external_user_id is the workspace id (the same identity mint and reconcile
 * use); account_id is the bound Pipedream account (a brokered row's
 * account_ref).
 *
 * S14 SPLIT THIS OUT OF THE TRANSPORT BELOW, and it is the same code: the
 * Google clients want parsed JSON or a typed throw, but the GitHub
 * pull-request client branches on the STATUS (a 404 is "no such file", not a
 * failure), so it needs the Response itself. One place still builds the path,
 * runs the host guard, mints the platform bearer and forwards headers.
 */
export function pipedreamProxyFetch(
  deps: PipedreamDeps,
  externalUserId: string,
  accountId: string,
  upstream: ProxyUpstream = 'google',
): ProxyFetch {
  const config = readConfig(deps.env);
  const fetchImpl = deps.fetchImpl ?? fetch;
  return async (upstreamUrl, init = {}) => {
    if (!config) {
      throw new Error('Pipedream is not configured (PIPEDREAM_CLIENT_ID/SECRET/PROJECT_ID)');
    }
    // The host guard runs FIRST — before the token mint — so a disallowed
    // upstream never causes even one network call.
    const proxyPath = buildProxyPath(config.projectId, upstreamUrl, upstream);
    const token = await accessToken(config, fetchImpl);
    const url =
      `${API}/${proxyPath}` +
      `?external_user_id=${encodeURIComponent(externalUserId)}` +
      `&account_id=${encodeURIComponent(accountId)}`;
    // Per-request upstream headers ride Pipedream's x-pd-proxy- prefix (the
    // documented forwarding contract): the proxy strips the prefix and sends
    // the rest upstream. Spread FIRST so a request can never override our
    // platform bearer or environment pin.
    const forwarded: Record<string, string> = {};
    for (const [name, value] of Object.entries(init.headers ?? {})) {
      forwarded[`x-pd-proxy-${name}`] = value;
    }
    return fetchImpl(url, {
      method: init.method ?? 'GET',
      signal: (init as { signal?: AbortSignal }).signal ?? AbortSignal.timeout(30_000), // CVL-400: never hangs forever; a caller's own signal wins
      headers: {
        ...forwarded,
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-pd-environment': deps.environment,
      },
      body: init.body,
    });
  };
}

/**
 * The PRIMARY Google transport, over the proxy fetch above: parsed JSON, or a
 * typed throw.
 *
 * A separate export, deliberately NOT a PipedreamClient method: the
 * interface's fakes must not have to grow a proxy stub.
 */
export function pipedreamProxyTransport(
  deps: PipedreamDeps,
  externalUserId: string,
  accountId: string,
  upstream: ProxyUpstream = 'google',
): GoogleTransport {
  const proxied = pipedreamProxyFetch(deps, externalUserId, accountId, upstream);
  return {
    async send<T>(req: GoogleApiRequest): Promise<T> {
      const res = await proxied(req.url, {
        method: req.method,
        headers: req.headers,
        ...(req.signal ? { signal: req.signal } : {}),
        body:
          req.method === 'GET' || (req.method === 'PUT' && req.data === undefined)
            ? undefined
            : JSON.stringify(req.data ?? {}),
      });
      // Status + the vendor error NAME only — the proxy body is the vendor's,
      // never one of our secrets, and the discipline is uniform: exceptions
      // carry codes and bare tokens, not payloads.
      if (!res.ok) {
        throw new ProxyUpstreamError(
          res.status,
          vendorErrorToken(await res.text().catch(() => '')),
        );
      }
      // A 204 (sitemaps.submit) has no body to parse.
      if (res.status === 204) return {} as T;
      return (await res.json()) as T;
    },
  };
}

/**
 * The OAuth scopes the person granted on one connected account, as the
 * broker records them (`authorized_scopes` on the account, read 2026-10-14).
 * null when the broker is unconfigured, unreachable, or the field is absent —
 * an unknown, never a guess. Names scopes only; no credential is read.
 *
 * A separate export, like the transport: the PipedreamClient fakes must not
 * have to grow a stub for it.
 */
export async function pipedreamAccountScopes(
  deps: PipedreamDeps,
  accountId: string,
): Promise<string[] | null> {
  const config = readConfig(deps.env);
  if (!config) return null;
  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const token = await accessToken(config, fetchImpl);
    const res = await fetchImpl(`${API}/connect/${config.projectId}/accounts/${encodeURIComponent(accountId)}`, {
      signal: AbortSignal.timeout(10_000), // CVL-400
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-pd-environment': deps.environment,
      },
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as
      | { authorized_scopes?: unknown; data?: { authorized_scopes?: unknown } }
      | null;
    const scopes = body?.authorized_scopes ?? body?.data?.authorized_scopes;
    return Array.isArray(scopes) && scopes.every((x) => typeof x === 'string') ? (scopes as string[]) : null;
  } catch {
    return null;
  }
}
