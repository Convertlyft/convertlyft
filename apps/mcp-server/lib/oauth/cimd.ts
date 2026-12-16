/**
 * CLIENT ID METADATA DOCUMENTS (MCP authorization 2025-11-25;
 * draft-ietf-oauth-client-id-metadata-document) — Agent Surface S2 / P2.
 *
 * A client may skip registration and use an https URL as its `client_id`. The
 * URL serves a JSON document describing the client; this server fetches it,
 * requires it to name itself by that SAME URL, and applies the registration
 * rules (`validateRegistration`) to it. Its return addresses are then kept only
 * on the document's own host or this computer (CVL-1004, documentReturnAllowed).
 * Automatic registration stays as the fallback for clients that do not do this.
 *
 * THE FETCH IS AN OUTBOUND REQUEST TO AN ADDRESS A STRANGER CHOSE, made by an
 * unauthenticated GET. So:
 *   - https only, a real path, no credentials, no dot segments, no fragment;
 *     a private / loopback / link-local / metadata host is refused before any
 *     request (`isBlockedHostname`), and `pinnedFetch` judges the address the
 *     socket ACTUALLY connects to, which is what stops DNS rebinding;
 *   - redirects are never followed (pinnedFetch returns a 3xx as itself, and a
 *     3xx is a refusal here);
 *   - the body is capped at 64 KB while it streams, and the whole fetch gives
 *     up after 5 seconds.
 *
 * THE CACHE is per process (a Map), with a lifetime from Cache-Control bounded
 * to 5 min .. 24 h, and at most CACHE_MAX entries. A serverless instance that
 * starts cold fetches again; that is one small request per instance per client,
 * and keeps a stale document from outliving the client's own say-so by more
 * than a day. Only successes are cached.
 *
 * THE ROW. Authorization codes reference `oauth_clients` by foreign key, so a
 * fetched client is written there under its URL. The row is a copy for that
 * key and for the token endpoint's label — never what authorizes a sign-in:
 * the authorization endpoint always goes through the document (or its cache).
 */
import type { PgDriver } from '../../../../packages/db/src/driver';
import { pinnedFetch } from '../../../../packages/operator/src/pinned-fetch';
import { isBlockedHostname } from '../../../../packages/operator/src/ssrf-guard';
import { MAX_URI, validateRegistration, type OauthClient } from './clients';
import { documentReturnAllowed } from './client-identity';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export const CIMD_MAX_BYTES = 64 * 1024;
export const CIMD_TIMEOUT_MS = 5_000;
export const CIMD_MIN_TTL_MS = 5 * 60_000;
export const CIMD_MAX_TTL_MS = 24 * 60 * 60_000;
const CACHE_MAX = 256;

/** Does this `client_id` claim to be a URL? Such an id is never looked up as a
 *  registration — it is a document or it is refused. */
export function isUrlClientId(clientId: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(clientId);
}

/** Why this URL cannot be a client id, or null if it can. */
export function cimdUrlProblem(raw: string): string | null {
  if (raw.length > MAX_URI) return 'the client_id URL is too long';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'the client_id is not a valid URL';
  }
  if (url.protocol !== 'https:') return 'a client_id URL must use https';
  if (url.username !== '' || url.password !== '') return 'a client_id URL must not carry credentials';
  if (raw.includes('#')) return 'a client_id URL must not have a fragment';
  // Checked on the RAW string: `new URL` has already resolved them away.
  if (/\/\.{1,2}(\/|\?|$)/.test(raw.replace(/^https:\/\/[^/]*/i, ''))) {
    return 'a client_id URL must not contain . or .. path segments';
  }
  if (url.pathname === '/' || url.pathname === '') return 'a client_id URL must have a path';
  if (isBlockedHostname(url.hostname)) return `${url.hostname} is not a public address`;
  return null;
}

export type LoadResult =
  | { ok: true; client: OauthClient; ttlMs: number }
  | { ok: false; description: string };

function ttlFrom(cacheControl: string | null): number {
  const maxAge = /(?:^|,)\s*max-age\s*=\s*(\d+)/i.exec(cacheControl ?? '');
  const ms = maxAge ? Number(maxAge[1]) * 1000 : 0;
  return Math.min(CIMD_MAX_TTL_MS, Math.max(CIMD_MIN_TTL_MS, ms));
}

async function readCapped(res: Response, cap: number): Promise<string | null> {
  if (Number(res.headers.get('content-length') ?? 0) > cap) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Fetch and judge one document. No cache, no database. */
export async function loadClientDocument(
  clientId: string,
  fetchImpl: FetchLike = pinnedFetch,
  opts: { timeoutMs?: number } = {},
): Promise<LoadResult> {
  const problem = cimdUrlProblem(clientId);
  if (problem) return { ok: false, description: problem };

  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(new Error('timeout'));
    }, opts.timeoutMs ?? CIMD_TIMEOUT_MS);
  });
  let text: string | null;
  let ttlMs: number;
  try {
    const res = await Promise.race([
      fetchImpl(clientId, { method: 'GET', redirect: 'manual', headers: { accept: 'application/json' }, signal: ac.signal }),
      timeout,
    ]);
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, description: `the client's metadata document answered ${res.status}, not 200 (redirects are not followed)` };
    }
    ttlMs = ttlFrom(res.headers.get('cache-control'));
    text = await Promise.race([readCapped(res, CIMD_MAX_BYTES), timeout]);
  } catch (err) {
    return {
      ok: false,
      description: ac.signal.aborted
        ? 'the client metadata document did not answer in time'
        : `the client metadata document could not be fetched (${(err as Error).message})`,
    };
  } finally {
    clearTimeout(timer);
  }
  if (text === null) return { ok: false, description: `the client metadata document is larger than ${CIMD_MAX_BYTES / 1024} KB` };

  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, description: 'the client metadata document is not JSON' };
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return { ok: false, description: 'the client metadata document is not a JSON object' };
  }
  const raw = doc as Record<string, unknown>;
  if (raw.client_id !== clientId) {
    return { ok: false, description: 'the client metadata document names a different client_id than the URL it was fetched from' };
  }
  if ('client_secret' in raw || 'client_secret_expires_at' in raw) {
    return { ok: false, description: 'a client metadata document must not carry a client secret' };
  }
  // A document may PREFER another method (ChatGPT's says private_key_jwt) and
  // still list "none" among the methods it can do. This server advertises only
  // "none", so such a client is a public client here, PKCE still required. A
  // document that cannot do "none" is still refused by validateRegistration.
  const supported = raw.token_endpoint_auth_methods_supported;
  const canDoNone = Array.isArray(supported) && supported.includes('none');
  const judged = validateRegistration(canDoNone ? { ...raw, token_endpoint_auth_method: 'none' } : raw);
  if (!judged.ok) return { ok: false, description: judged.description };
  // CVL-1004: the code goes back only to the document's own host or to this computer (documentReturnAllowed). Any
  // other address is dropped here, so a request naming it gets the same answer as an address the app never listed.
  const host = new URL(clientId).host;
  const redirectUris = judged.client.redirect_uris.filter((uri) => documentReturnAllowed(host, uri));
  if (redirectUris.length === 0) {
    return { ok: false, description: `the client metadata document names no return address on its own host, ${host}, or on this computer` };
  }
  return { ok: true, client: { ...judged.client, client_id: clientId, redirect_uris: redirectUris }, ttlMs };
}

const cache = new Map<string, { client: OauthClient; until: number }>();

export function clearClientDocumentCache(): void {
  cache.clear();
}

/** The client a URL `client_id` names: from the cache, or fetched, judged and
 *  written to `oauth_clients` (see THE ROW above). */
export async function resolveDocumentClient(
  db: PgDriver,
  clientId: string,
  fetchImpl: FetchLike = pinnedFetch,
): Promise<{ ok: true; client: OauthClient } | { ok: false; description: string }> {
  const hit = cache.get(clientId);
  if (hit && hit.until > Date.now()) return { ok: true, client: hit.client };
  cache.delete(clientId);

  const loaded = await loadClientDocument(clientId, fetchImpl);
  if (!loaded.ok) return loaded;
  await upsertDocumentClient(db, loaded.client);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(clientId, { client: loaded.client, until: Date.now() + loaded.ttlMs });
  return { ok: true, client: loaded.client };
}

/** Unlike a registration, a document can CHANGE under the same id, so every
 *  field is refreshed on conflict. */
async function upsertDocumentClient(db: PgDriver, client: OauthClient): Promise<void> {
  await db.exec(
    `insert into oauth_clients
       (client_id, client_name, redirect_uris, grant_types, response_types,
        token_endpoint_auth_method, scope, client_uri, software_id, software_version,
        created_at, last_registered_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())
     on conflict (client_id) do update set client_name        = excluded.client_name,
                                           redirect_uris      = excluded.redirect_uris,
                                           grant_types        = excluded.grant_types,
                                           response_types     = excluded.response_types,
                                           scope              = excluded.scope,
                                           client_uri         = excluded.client_uri,
                                           software_id        = excluded.software_id,
                                           software_version   = excluded.software_version,
                                           last_registered_at = excluded.last_registered_at`,
    [
      client.client_id,
      client.client_name,
      client.redirect_uris,
      client.grant_types,
      client.response_types,
      client.token_endpoint_auth_method,
      client.scope,
      client.client_uri,
      client.software_id,
      client.software_version,
    ],
  );
}
