import {
  markNeedsReauth,
  recordConnectionUsage,
  touchConnectionOk,
  type ConnectEnvironment,
  type ConnectionRow,
  type PgDriver,
} from './connections-store.ts';
import { randomUUID } from 'node:crypto';
import { GITHUB_TIMEOUT_MS, GitHubTokenError, getInstallationToken } from './github-app-client.ts';
import { vendorUrl } from './vendor-endpoints.ts';
import type { VaultCredentialsResult } from './vault.ts';

/**
 * CVL-15 — NATIVE custody: the credentials we mint ourselves.
 *
 * WHY GITHUB IS NOT ON THE VAULT (owner decision, 2026-08-13). Pipedream
 * brokers OAuth tokens. A GitHub App installation token is minted from OUR
 * app's private key via a signed JWT — not an OAuth flow, so the vault has
 * nothing to hold. The consent difference is the reason it is worth the extra
 * path: an OAuth `repo` scope grants read/write on every repository that person
 * can reach, while a GitHub App installation is per-repository with
 * `contents:write` + `pull_requests:write` only, and is visible and revocable
 * in the customer's own GitHub settings.
 *
 * SAME POSTURE, DIFFERENT ROUTE. No token at rest: the private key lives in the
 * server secret store, an installation token is minted per call, lives about an
 * hour, and is never written to a row and never logged. `connections` has no
 * token column and this module writes none.
 *
 * THE RETURN TYPE DOES NOT CHANGE. Five outcomes, the same five
 * `vaultCredentials` has always had, so `proposal-adapter` and every operator
 * caller stay untouched — CVL-122 story 15: a vault swap is one module.
 */

/** Providers whose credentials we mint rather than broker. Deliberately NOT
 *  added to `CONNECT_PROVIDERS`: that list is what reconciliation walks and
 *  asks Pipedream about, and a native provider must never appear in a
 *  Pipedream question. */
export const NATIVE_PROVIDERS = ['github'] as const;
export type NativeProvider = (typeof NATIVE_PROVIDERS)[number];

export function isNativeProvider(value: unknown): value is NativeProvider {
  return typeof value === 'string' && (NATIVE_PROVIDERS as readonly string[]).includes(value);
}

/** Just enough of an environment to read two names from — injected so a test
 *  needs neither `process.env` nor a cast to `ProcessEnv`. */
export type EnvSource = Readonly<Record<string, string | undefined>>;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * reusing a credential across two products is how one revocation takes out
 * both. Base64 because a PEM carries newlines that survive an env var badly.
 *
 * Null when unconfigured, which is OUR outage and not the customer's: the
 * caller answers `unavailable`, never `needs_reauth`. Nothing here throws, and
 * nothing here logs the key.
 */
export function githubAppEnv(env: EnvSource = process.env): { appId: string; privateKeyPem: string } | null {
  const appId = env.CONVERTLYFT_GITHUB_APP_ID;
  const encoded = env.CONVERTLYFT_GITHUB_PRIVATE_KEY_BASE64;
  if (!appId || !encoded) return null;
  const privateKeyPem = Buffer.from(encoded, 'base64').toString('utf8');
  if (!privateKeyPem.includes('PRIVATE KEY')) return null;
  return { appId, privateKeyPem };
}

interface CachedToken {
  token: string;
  /** Epoch ms. The cache serves until `SKEW_MS` before this. */
  expiresAtMs: number;
}

/**
 * In-memory only, and pinned on globalThis for the reason `lib/rate-limit`'s
 * map is: vitest resets the module registry between test files inside one
 * fork, and a module-level Map would be a different Map per file. A process
 * restart simply mints again — the whole point of a token nobody persists.
 */
const CACHE_KEY = '__cvlInstallationTokens';
function cache(): Map<string, CachedToken> {
  const g = globalThis as unknown as Record<string, Map<string, CachedToken> | undefined>;
  return (g[CACHE_KEY] ??= new Map());
}

/** Re-mint a minute early. A token that expires between our check and
 *  GitHub's read is a 401 the caller cannot distinguish from a revocation. */
const SKEW_MS = 60_000;

/** 100 per page, so this is 1,000 repositories — far past any real
 *  installation, and a bound rather than a `while (true)` against a vendor. */
const MAX_REPO_PAGES = 10;

export function resetInstallationTokenCacheForTesting(): void {
  cache().clear();
}

export interface MintOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  env?: EnvSource;
}

export type MintResult =
  | { ok: true; token: string }
  /** The installation is gone or refuses us — the owner reconnects. */
  | { ok: false; reason: 'revoked' }
  /** Anything else, including "we are not configured". Never `revoked`. */
  | { ok: false; reason: 'unavailable' };

/**
 * An installation token for `installationId`, from cache when one is still
 * comfortably alive.
 *
 * 404 (this App cannot see that installation) and 403 (the owner suspended it)
 * are the OWNER'S OWN ACTION, answered as `revoked`.
 *
 * 401 IS NOT. GitHub answers 401 when the App JWT itself is rejected — a
 * rotated, stale or wrong private key — which is our outage, not theirs.
 * Round one classified it as `revoked`, so one bad key would have told every
 * connected workspace at once that they had revoked something they had not,
 * which is the exact failure this module's header says it refuses.
 * `githubAppEnv` cannot catch that case: a stale key is still a syntactically
 * valid PEM, so the only place the difference shows is here, in the status.
 *
 * EVERYTHING ELSE is `unavailable` too — a 429 or a 502 is GitHub having a bad
 * afternoon. Same rule, and the same reasoning, as `connect-vault`'s
 * `isAuthClassError`.
 */
export async function mintInstallationToken(
  installationId: string,
  opts: MintOptions = {},
): Promise<MintResult> {
  const nowMs = opts.now ? opts.now() * 1000 : Date.now();
  const hit = cache().get(installationId);
  if (hit && hit.expiresAtMs - SKEW_MS > nowMs) return { ok: true, token: hit.token };

  const app = githubAppEnv(opts.env);
  if (!app) {
    // Our own misconfiguration. Named in the log WITHOUT the variable's value
    // — the names are the actionable part and the value never belongs here.
    console.error('[connect-native] no GitHub App configured (CONVERTLYFT_GITHUB_APP_ID / _PRIVATE_KEY_BASE64)');
    return { ok: false, reason: 'unavailable' };
  }

  let minted;
  try {
    minted = await getInstallationToken(
      { ...app, installationId },
      opts.fetchImpl ?? fetch,
      opts.now ?? (() => Math.floor(Date.now() / 1000)),
    );
  } catch (error) {
    if (error instanceof GitHubTokenError && (error.status === 403 || error.status === 404)) {
      return { ok: false, reason: 'revoked' };
    }
    // Status only. `GitHubTokenError.body` is GitHub's error JSON and holds no
    // credential — the exchange failed, so no token exists — but a log is the
    // one place this module refuses to put anything it did not have to.
    console.error(
      '[connect-native] installation token unavailable',
      error instanceof GitHubTokenError ? error.status : 'no status',
    );
    return { ok: false, reason: 'unavailable' };
  }

  const expiresAtMs = Date.parse(minted.expiresAt);
  cache().set(installationId, {
    token: minted.token,
    // An unparseable expiry is treated as already expired rather than as
    // forever: `NaN - SKEW > now` is false, so the next call re-mints. The
    // opposite default would cache a dead token for the life of the process.
    expiresAtMs: Number.isNaN(expiresAtMs) ? 0 : expiresAtMs,
  });
  return { ok: true, token: minted.token };
}

/**
 * The repositories this installation may touch — the card's "choose which one
 * belongs to this site" step, on the native path.
 *
 * WE DO NOT CHOOSE, AND WE CANNOT WIDEN. The list is whatever the owner picked
 * on GitHub's own screen; this App can see nothing outside it, and an owner who
 * changes their mind changes it there, not here. `label` is `owner/name`, which
 * is also the `full_name` the `installation_repositories` webhook uses — one
 * string, so a removal can be matched against a selection without a mapping.
 *
 * Paginated: an agency installation across forty repositories would otherwise
 * show the first thirty and silently lose the rest, which reads as "we cannot
 * see your repository" to the one person whose repo is number thirty-one.
 */
export async function listInstallationRepositories(
  installationId: string,
  opts: MintOptions = {},
): Promise<Array<{ id: string; label: string }>> {
  const minted = await mintInstallationToken(installationId, opts);
  if (!minted.ok) throw new Error(`installation repositories unavailable: ${minted.reason}`);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const out: Array<{ id: string; label: string }> = [];
  for (let page = 1; page <= MAX_REPO_PAGES; page++) {
    const res = await fetchImpl(vendorUrl('github', `/installation/repositories?per_page=100&page=${page}`), {
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${minted.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!res.ok) throw new Error(`installation repositories unavailable: ${res.status}`);
    const body = (await res.json()) as { repositories?: Array<{ full_name?: string }> };
    const names = (body.repositories ?? [])
      .map((repo) => repo.full_name)
      .filter((name): name is string => typeof name === 'string');
    for (const name of names) out.push({ id: name, label: name });
    if (names.length < 100) break;
  }
  return out;
}

/**
 * The native half of `vaultCredentials`. Same five outcomes, decided from the
 * row the caller already read.
 *
 * `needs_selection` when no repository is picked is the conservative rule the
 * Pipedream path uses for the same reason: an operator opening a pull request
 * against the wrong repository is the bug this status exists to prevent.
 */
export async function nativeCredentials(
  db: PgDriver,
  workspaceId: string,
  provider: NativeProvider,
  environment: ConnectEnvironment,
  row: ConnectionRow,
  opts: MintOptions = {},
): Promise<VaultCredentialsResult> {
  // Falsy, not just null: '' names nothing an operator could act on either.
  if (!row.asset_ref) return { status: 'needs_selection' };
  if (!row.account_ref) {
    // A connected native row is always bound — `bindNativeConnection` is the
    // only writer of connected here — so an unbound one is corrupt state.
    console.error('[connect-native] connected row without an installation', provider, workspaceId);
    return { status: 'unavailable' };
  }

  const minted = await mintInstallationToken(row.account_ref, opts);
  if (!minted.ok) {
    if (minted.reason === 'unavailable') return { status: 'unavailable' };
    await markNeedsReauth(db, workspaceId, provider, environment);
    return { status: 'needs_reauth' };
  }

  const retrievalId = randomUUID();
  await touchConnectionOk(db, workspaceId, provider, environment);
  await recordConnectionUsage(db, workspaceId, provider, 'retrieval', retrievalId);
  return {
    status: 'credentials',
    // Opaque to every caller, exactly as the Pipedream path's is. Nothing
    // downstream may branch on the shape of this object.
    credentials: { installation_token: minted.token },
    asset_ref: row.asset_ref,
    retrieval_id: retrievalId,
  };
}
