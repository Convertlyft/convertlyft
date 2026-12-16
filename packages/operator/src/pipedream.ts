/**
 * Connect S1 (CVL-123) — the Pipedream Connect seam.
 *
 * Same shape as lib/email-provider and lib/auth-provider: one interface, a
 * real implementation configured from env AT CALL TIME, an "unconfigured"
 * implementation when the env is absent, and a globalThis-pinned injection
 * point so tests never touch the network.
 *
 * Three operations, exactly — mint a connect token (the URL a person consents
 * at), list a workspace's connected accounts, delete one. OAuth credentials
 * live at Pipedream and never pass through here: the widest thing this module
 * ever returns is an account id and an app slug.
 *
 * Raw fetch against Pipedream's REST API rather than their SDK — the same
 * choice email-provider makes against Resend, for the same reason.
 *
 * Secrets discipline: PIPEDREAM_CLIENT_SECRET and the minted OAuth access
 * token are read, sent to api.pipedream.com, and NEVER logged, thrown, or
 * embedded in an error message. Errors carry HTTP status codes only.
 */

// Enforces that discipline at build time, the capture-storage precedent: this
// module holds the client secret and the platform bearer, so an accidental
// import from a client component must be a build failure, not a bundled
// secret. Tests resolve it to the empty module (vitest.config.ts alias).
import { vendorUrl } from './vendor-endpoints';
import {
  buildProxyPath,
  vendorErrorToken,
  type GoogleApiRequest,
  type GoogleTransport,
} from './google-transport';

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
  /**
   * S2 (CVL-124): fresh provider credentials via include_credentials — read
   * by lib/connect-vault ONLY, which is server-only and meters every success.
   * Failures throw PipedreamRetrievalError (status + error NAME, no values);
   * anything else that escapes is an unrecognised shape the vault maps to
   * `unavailable`.
   */
  getAccountCredentials(accountId: string): Promise<Record<string, unknown>>;
}

/**
 * A credentials retrieval the API refused, carrying exactly what the vault's
 * closed mapping classifies on: the HTTP status and the error's NAME as
 * Pipedream spelled it (error/code/message field, truncated). Never a
 * credential value — error bodies describe failures, and extraction stops at
 * the first short string.
 */
export class PipedreamRetrievalError extends Error {
  constructor(
    public readonly status: number,
    /** The error name from the response body; '' when the body named none. */
    public readonly code: string,
  ) {
    super(`Pipedream credentials retrieval responded ${status}${code ? ` (${code})` : ''}`);
    this.name = 'PipedreamRetrievalError';
  }
}

/** First error-name string in a Pipedream error body, else ''. */
function extractErrorCode(bodyText: string): string {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    for (const key of ['error', 'code', 'message'] as const) {
      const value = parsed[key];
      if (typeof value === 'string' && value) return value.slice(0, 200);
      if (value && typeof value === 'object') {
        const nested = (value as Record<string, unknown>).code ??
          (value as Record<string, unknown>).message;
        if (typeof nested === 'string' && nested) return nested.slice(0, 200);
      }
    }
  } catch {
    // Not JSON — an HTML error page names nothing.
  }
  return '';
}

/** The base lives in lib/vendor-endpoints (CVL-87). */
const API = vendorUrl('pipedream', '');

/** Which Pipedream environment this deployment mints and reconciles in. */
export function pipedreamEnvironment(): 'development' | 'production' {
  return process.env.PIPEDREAM_ENV === 'production' ? 'production' : 'development';
}

interface PipedreamConfig {
  clientId: string;
  clientSecret: string;
  projectId: string;
}

function readConfig(): PipedreamConfig | null {
  const clientId = process.env.PIPEDREAM_CLIENT_ID;
  const clientSecret = process.env.PIPEDREAM_CLIENT_SECRET;
  const projectId = process.env.PIPEDREAM_PROJECT_ID;
  if (!clientId || !clientSecret || !projectId) return null;
  return { clientId, clientSecret, projectId };
}

/** client_credentials access token, cached until shortly before expiry.
 *  Pinned on globalThis for the same reason lib/rate-limit's map is: vitest
 *  resets the module registry between files, and two module instances each
 *  minting their own token would double the OAuth traffic for nothing. */
const TOKEN_KEY = '__convertlyftPipedreamToken__';
const g = globalThis as Record<string, unknown>;

const TOKEN_TIMEOUT_MS = 15_000;

interface CachedToken {
  token: string;
  /** ms epoch after which the cached token is not to be used. */
  goodUntil: number;
}

async function accessToken(config: PipedreamConfig): Promise<string> {
  const cached = g[TOKEN_KEY] as CachedToken | undefined;
  if (cached && Date.now() < cached.goodUntil) return cached.token;
  const res = await fetch(`${API}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }),
    // CVL-87: bounded because the contract canary mints this token BEFORE any
    // of its probes run, and every probe is bounded (contract-canary's
    // TIMEOUT_MS) precisely so a hung vendor cannot hang the nightly sweep. An
    // unbounded call in front of them would stall the whole sweep — Google,
    // DataForSEO and the model roster included — on the runner's own cap.
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Pipedream token endpoint responded ${res.status}`);
  // Parsed defensively so the module's own rule holds on EVERY throw here, not
  // just the status one above: a bare `await res.json()` on a malformed 200
  // throws V8's SyntaxError, which quotes the first characters of the input it
  // choked on — and the input is the token endpoint's response body. The
  // contract canary prints that message to a CI log (lib/contract-canary's
  // pipedream.auth probe). Status codes and names only, never a value.
  const body = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    expires_in?: unknown;
  } | null;
  if (typeof body?.access_token !== 'string' || !body.access_token) {
    throw new Error('Pipedream token endpoint responded 200 with no usable access_token');
  }
  const token = body.access_token;
  const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : 0;
  g[TOKEN_KEY] = {
    token,
    // A minute of slack so a token never expires mid-request.
    goodUntil: Date.now() + Math.max(0, expiresIn - 60) * 1000,
  } satisfies CachedToken;
  return token;
}

/**
 * CVL-87 — the platform bearer and project id the contract canary needs to
 * probe Pipedream for real. `null` when this deployment holds no Pipedream
 * credentials, which the canary reports as SKIPPED rather than healthy.
 *
 * Reuses the cached mint above rather than growing a second one. The token
 * is returned for an authorization header only: like every other value in
 * this module it is never logged, thrown, or embedded in an error.
 */
export async function pipedreamPlatformAuth(): Promise<{
  token: string;
  projectId: string;
} | null> {
  const config = readConfig();
  if (!config) return null;
  return { token: await accessToken(config), projectId: config.projectId };
}

function realClient(config: PipedreamConfig): PipedreamClient {
  async function connectFetch(path: string, init?: RequestInit): Promise<Response> {
    const token = await accessToken(config);
    return fetch(`${API}/connect/${config.projectId}${path}`, {
      signal: AbortSignal.timeout(30_000), // CVL-462: a default bound; a caller's own signal wins
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        // Which of the project's two account pools this call addresses.
        'x-pd-environment': pipedreamEnvironment(),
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
          // `healthy !== false`: absent maps to true. Live-verified
          // 2026-08-12 against the dev project's accounts list (external
          // user demo_owner): every account carried a literal `healthy`
          // field, so absence is an API anomaly, not the normal shape —
          // the default stands on that evidence.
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

    async getAccountCredentials(accountId) {
      const path = `/accounts/${encodeURIComponent(accountId)}?include_credentials=true`;
      let res = await connectFetch(path);
      if (res.status === 401) {
        // A 401 here can be OUR side: the cached client_credentials bearer
        // went stale (revoked, or expired despite the slack). Invalidate the
        // cache, re-mint, retry ONCE — only the post-fresh-token outcome may
        // reach the vault's classifier, so a platform-token hiccup never
        // reads as the customer revoking us. A re-mint failure throws
        // accessToken's own plain Error, which the vault maps to unavailable.
        delete g[TOKEN_KEY];
        res = await connectFetch(path);
      }
      if (!res.ok) {
        throw new PipedreamRetrievalError(res.status, extractErrorCode(await res.text()));
      }
      // Live-verified 2026-08-12 (dev project, demo_owner): the single-account
      // GET serves the account at TOP LEVEL — unlike the list, which wraps in
      // `data` — so both spellings are read.
      const body = (await res.json().catch(() => null)) as {
        credentials?: unknown;
        data?: { credentials?: unknown };
      } | null;
      const credentials = body?.data?.credentials ?? body?.credentials;
      if (!credentials || typeof credentials !== 'object') {
        // HTTP 200 with the credentials field ABSENT — recorded live
        // 2026-08-12 as what Pipedream's own managed OAuth client answers to
        // include_credentials (no error, the field is silently omitted).
        // Named here so the vault can classify it: it is the pre-BYO
        // signature, and it flips the row to needs_reauth.
        throw new PipedreamRetrievalError(res.status, 'missing_credentials');
      }
      return credentials as Record<string, unknown>;
    },
  };
}

/** No credentials in the environment (local dev, tests): every operation
 *  refuses in our own words, and the routes translate that into their typed
 *  errors — a card that says retry, never a stack trace. */
const unconfiguredClient: PipedreamClient = {
  async mintConnectToken() {
    throw new Error('Pipedream is not configured (PIPEDREAM_CLIENT_ID/SECRET/PROJECT_ID)');
  },
  async listAccounts() {
    throw new Error('Pipedream is not configured (PIPEDREAM_CLIENT_ID/SECRET/PROJECT_ID)');
  },
  async deleteAccount() {
    throw new Error('Pipedream is not configured (PIPEDREAM_CLIENT_ID/SECRET/PROJECT_ID)');
  },
  async getAccountCredentials() {
    throw new Error('Pipedream is not configured (PIPEDREAM_CLIENT_ID/SECRET/PROJECT_ID)');
  },
};

const CLIENT_KEY = '__convertlyftPipedreamClient__';

/** Test seam: inject a client (pass null to restore selection by env). */
export function setPipedreamClientForTesting(client: PipedreamClient | null): void {
  if (client) g[CLIENT_KEY] = client;
  else delete g[CLIENT_KEY];
}

/**
 * CVL-292 — is there a broker at all on this deployment?
 *
 * `getPipedreamClient()` answers with `unconfiguredClient` when the three
 * variables are absent, and every one of its methods throws — so a brokered
 * provider's `POST /connect/{provider}/link` answers `502 mint_failed`, every
 * time, for as long as the deployment stays that way. The channels payload
 * asks this so a card does not offer a Connect button that cannot work.
 *
 * Read from the environment on every call, deliberately: the answer must flip
 * the moment the variables are set, with no deploy and no cache to explain.
 * A test seam injecting a client counts as configured — that is what the seam
 * is for.
 */
export function isPipedreamConfigured(): boolean {
  return Boolean(g[CLIENT_KEY]) || readConfig() !== null;
}

export function getPipedreamClient(): PipedreamClient {
  const injected = g[CLIENT_KEY] as PipedreamClient | undefined;
  if (injected) return injected;
  const config = readConfig();
  return config ? realClient(config) : unconfiguredClient;
}

/** CVL-1013: a refused call's text: Google's JSON error.message, the proxy's own (`error` as a string, or `message`),
 *  else the body with tags and spacing folded; at most 300 characters. Raw: it can name the property. */
export function upstreamText(body: string): string {
  try {
    const j = JSON.parse(body) as { error?: { message?: unknown } | unknown; message?: unknown };
    const said = typeof j.error === 'string' ? j.error
      : typeof (j.error as { message?: unknown } | undefined)?.message === 'string' ? (j.error as { message: string }).message
      : typeof j.message === 'string' ? j.message : null;
    if (said !== null) return said.slice(0, 300);
  } catch {
    // Not JSON: the page's text below.
  }
  return body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}

/**
 * SEO S3 (CVL-91) — the PRIMARY Google transport: the Pipedream Connect Proxy.
 * Pipedream forwards the request to the decoded upstream URL with the tenant's
 * OAuth credentials injected server-side, so this needs NO BYO OAuth client and
 * does NOT use include_credentials — it works live today (owner amendment
 * 2026-08-12). external_user_id is the workspace id (the same identity mint and
 * reconcile use); account_id is the bound Pipedream account.
 *
 * A separate export, deliberately NOT a PipedreamClient method: the interface's
 * fakes must not have to grow a proxy stub, and this transport carries the
 * platform bearer that lives only in this module.
 */
export function pipedreamProxyTransport(
  externalUserId: string,
  accountId: string,
): GoogleTransport {
  const config = readConfig();
  return {
    async send<T>(req: GoogleApiRequest): Promise<T> {
      if (!config) {
        throw new Error('Pipedream is not configured (PIPEDREAM_CLIENT_ID/SECRET/PROJECT_ID)');
      }
      const token = await accessToken(config);
      const url =
        `${API}/${buildProxyPath(config.projectId, req.url)}` +
        `?external_user_id=${encodeURIComponent(externalUserId)}` +
        `&account_id=${encodeURIComponent(accountId)}`;
      // Per-request upstream headers ride Pipedream's x-pd-proxy- prefix
      // (documented forwarding contract): the proxy strips the prefix and
      // sends the rest to Google. Spread FIRST so a request can never
      // override our platform bearer or environment pin.
      const forwarded: Record<string, string> = {};
      for (const [name, value] of Object.entries(req.headers ?? {})) {
        forwarded[`x-pd-proxy-${name}`] = value;
      }
      const res = await fetch(url, {
        method: req.method,
        signal: req.signal ?? AbortSignal.timeout(30_000), // CVL-462: the caller's abort wins; never unbounded
        headers: {
          ...forwarded,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-pd-environment': pipedreamEnvironment(),
        },
        body: req.method === 'GET' ? undefined : JSON.stringify(req.data ?? {}),
      });
      // Status + the vendor error NAME only — the proxy body is Google's,
      // never one of our secrets, and the discipline is uniform: exceptions
      // carry codes and bare tokens, not payloads.
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const token = vendorErrorToken(body);
        // CVL-1013: what the upstream said rides on `upstream`, raw and short, never in the message; the caller masks
        // it before it is logged or stored (Google's refusal names the property).
        throw Object.assign(new Error(`Pipedream proxy responded ${res.status}${token ? ` (${token})` : ''}`), { upstream: upstreamText(body) });
      }
      return (await res.json()) as T;
    },
  };
}
