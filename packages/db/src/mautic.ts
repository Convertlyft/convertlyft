/**
 * The Mautic seam — every write Convertlyft makes to the lifecycle platform.
 *
 * Mautic (self-hosted, mautic.convertlyft.example) owns marketing lifecycle:
 * onboarding drips, re-engagement, points. It does NOT own the daily digest,
 * which stays in digest-store/digest-email because it is per-tenant computed
 * product data, not a campaign.
 *
 * NOTHING GOES DIRECT. Callers never hold a Mautic URL or a credential; they
 * hold this interface. The owner's tenancy decision (2026-08-23) was "single
 * instance now, tenant-ready later", and the only thing that makes "later"
 * cheap is that the estate has exactly one place to change. A second caller
 * with its own fetch() is how a per-client shard becomes a rewrite.
 *
 * EVERY CONTACT CARRIES ITS TENANT. `upsertContact` will not accept a contact
 * without a `tenant`, and stamps `cvl_workspace_id` from it. A person with no
 * workspace yet (the waitlist) passes NO_WORKSPACE explicitly, so "this
 * contact belongs to nobody" is a decision somebody wrote down rather than a
 * field that happened to be empty.
 *
 * MULTI-WORKSPACE IS A TAG, NOT A FIELD. Mautic dedupes contacts by email, so
 * one address is one contact no matter how many workspaces it belongs to, and
 * a single `cvl_workspace_id` would silently lose every membership but the
 * last one written. The field holds the primary (earliest-joined) workspace
 * for copy and reporting; `ws:<id>` tags carry all of them, and segments are
 * built on the tags.
 *
 * NOTHING HERE THROWS. Same contract as email-provider: a bad morning at the
 * CRM must not be able to fail a cron that also does other work. Every call
 * returns a result the caller logs.
 *
 * READ AT CALL TIME. `getMauticClient()` reads the environment on every call
 * rather than closing over it at import, because the cron process and any web
 * caller load this module at different points in their lifecycle.
 */

/** The contact belongs to no workspace yet — a waitlist signup. Explicit so
 *  the absence is legible in the caller, not inferred from an empty string. */
export const NO_WORKSPACE = '__none__';

/** Contact fields Convertlyft owns in Mautic. Mautic's own alias rules: lower
 *  case, no leading digit. Prefixed so a hand-made field never collides. */
export const CVL_FIELDS = [
  { alias: 'cvl_workspace_id', label: 'CVL Workspace ID', type: 'text' },
  { alias: 'cvl_workspace_name', label: 'CVL Workspace', type: 'text' },
  { alias: 'cvl_role', label: 'CVL Role', type: 'text' },
  { alias: 'cvl_lifecycle', label: 'CVL Lifecycle', type: 'text' },
  { alias: 'cvl_joined_at', label: 'CVL Joined At', type: 'datetime' },
  { alias: 'cvl_digest_subscribed', label: 'CVL Digest Subscribed', type: 'text' },
  { alias: 'cvl_last_event_at', label: 'CVL Last Event At', type: 'datetime' },
  // CVL-388 S22: the Getting started switch (email_prefs). 'no' keeps the person out of the drips.
  { alias: 'cvl_getting_started', label: 'CVL Getting Started Emails', type: 'text' },
] as const;

export type CvlFieldAlias = (typeof CVL_FIELDS)[number]['alias'];

/** Where a contact is in the lifecycle. Measured from our own tables, never
 *  guessed: `waitlist` has a waitlist row and no membership; `member` has a
 *  membership. Nothing here claims paid or churned — we do not store either
 *  yet, and a segment built on a field we invent is a segment built on air. */
export type CvlLifecycle = 'waitlist' | 'member';

export interface MauticTenant {
  /** Workspace id, or NO_WORKSPACE. */
  workspaceId: string;
  workspaceName: string | null;
}

export interface MauticContactInput {
  email: string;
  firstname?: string | null;
  lastname?: string | null;
  tenant: MauticTenant;
  lifecycle: CvlLifecycle;
  role?: string | null;
  joinedAt?: string | null;
  /** Newest event ANY of this person's workspaces has sent us — the honest
   *  churn signal, and the only one we actually hold. */
  lastEventAt?: string | null;
  digestSubscribed?: boolean;
  /** CVL-388 S22: the Getting started switch, on if any of their sites has it on. */
  gettingStarted?: boolean;
  /** Every workspace this address belongs to; rendered as `ws:<id>` tags. */
  allWorkspaceIds?: string[];
}

export type MauticResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface MauticClient {
  upsertContact(input: MauticContactInput): Promise<MauticResult<{ id: number }>>;
  /** Create any of CVL_FIELDS the instance does not have yet. Idempotent. */
  ensureFields(): Promise<MauticResult<{ created: string[] }>>;
  /**
   * Any Mautic GET, for callers that only read (the MCP server's list tools).
   *
   * READ ONLY, and that is the point: it exists so reading does not become the
   * reason somebody adds a second fetch() elsewhere in the estate, which is
   * how the one-place-to-change property above gets lost. Writes stay named
   * methods so each one can carry its own tenant rule.
   */
  get<T = unknown>(path: string): Promise<MauticResult<T>>;
  /**
   * Any Mautic POST, for setup that creates objects the product does not own
   * at runtime (segments and email drafts, via scripts/mautic-journeys).
   *
   * Deliberately NOT how contacts are written: `upsertContact` exists so the
   * tenant stamp cannot be forgotten, and a caller reaching for this to write
   * a contact is a caller routing around that. Setup objects carry no tenant,
   * which is why they are allowed through the generic door.
   */
  post<T = unknown>(path: string, body: unknown): Promise<MauticResult<T>>;
  /**
   * Any Mautic PATCH, for setup that edits an object it already created.
   *
   * PATCH and not PUT: Mautic's `PUT /{entity}/{id}/edit` REPLACES the row and
   * blanks every field the body omits, so pushing a new `customHtml` with PUT
   * would also clear the subject, the from-address and the publish state of a
   * live email. PATCH updates only what it is sent.
   */
  patch<T = unknown>(path: string, body: unknown): Promise<MauticResult<T>>;
  /**
   * GDPR erase (admin A10, scripts/gdpr.ts): the ids of every contact whose
   * address is exactly `email`. Mautic's search is a prefix/wildcard match,
   * so the answer is filtered on the stored address before it is returned.
   */
  findContactIdsByEmail(email: string): Promise<MauticResult<number[]>>;
  /** GDPR erase: remove one contact (`DELETE /contacts/{id}/delete`). */
  deleteContact(id: number): Promise<MauticResult<{ id: number }>>;
}

/**
 * Mautic datetime fields take `Y-m-d H:i:s`, not ISO-8601 — an ISO string is
 * accepted and stored as garbage, which is worse than a rejection because the
 * segment filter that later reads it simply matches nobody.
 */
export function mauticDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : at.toISOString().slice(0, 19).replace('T', ' ');
}

function baseUrl(): string | null {
  const raw = process.env.MAUTIC_URL;
  return raw ? raw.replace(/\/$/, '') : null;
}

/**
 * Basic auth, deliberately, over the OAuth2 flow Mautic also offers.
 *
 * One server-to-server caller on a TLS-only origin, with credentials already
 * held in the same file as every other secret the cron reads: a token refresh
 * loop would add a second failure mode and a token store to protect, and buy
 * nothing this caller can use. Revisit if a browser or a third party ever
 * needs to call Mautic on a user's behalf, which is what OAuth is actually for.
 */
function authHeader(): string | null {
  const user = process.env.MAUTIC_ADMIN_USER;
  const pass = process.env.MAUTIC_ADMIN_PASSWORD;
  if (!user || !pass) return null;
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
}

/**
 * CVL-990 item 7 (owner 30 Nov): link.convertlyft.example's Caddy opens Mautic's /api to a request that carries this
 * shared secret as X-Mautic-Gate (and strips it before Mautic), because the jobs that erase a contact leave through
 * Railway's SHARED egress, so their address cannot be the key. Unset or empty: no header, the request as before.
 */
function gateHeader(): Record<string, string> {
  const gate = process.env.MAUTIC_GATE_SECRET;
  return gate ? { 'x-mautic-gate': gate } : {};
}

/** Mautic answers 200 with an `errors` array as readily as it answers 4xx, so
 *  the body is checked as well as the status. */
async function call<T>(
  path: string,
  init: { method: string; body?: unknown },
): Promise<MauticResult<T>> {
  const url = baseUrl();
  const auth = authHeader();
  if (!url || !auth) {
    return { ok: false, error: 'MAUTIC_URL / MAUTIC_ADMIN_USER / MAUTIC_ADMIN_PASSWORD are not set' };
  }
  let res: Response;
  try {
    res = await fetch(`${url}/api${path}`, {
      method: init.method,
      signal: AbortSignal.timeout(10_000), // CVL-400
      headers: {
        authorization: auth,
        accept: 'application/json',
        ...gateHeader(),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch (cause) {
    return { ok: false, error: `we could not reach Mautic: ${String(cause)}` };
  }
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, error: `Mautic answered ${res.status} with a non-JSON body: ${text.slice(0, 200)}` };
  }
  const errors = (body as { errors?: Array<{ message?: string }> }).errors;
  if (errors?.length) {
    return { ok: false, error: `Mautic rejected ${init.method} ${path}: ${errors.map((e) => e.message ?? '?').join('; ')}` };
  }
  if (!res.ok) {
    return { ok: false, error: `Mautic answered ${res.status} to ${init.method} ${path}` };
  }
  return { ok: true, value: body as T };
}

export function getMauticClient(): MauticClient | null {
  if (!baseUrl() || !authHeader()) return null;
  return {
    async get<T = unknown>(path: string) {
      if (!path.startsWith('/')) return { ok: false as const, error: `path must start with "/" (got "${path}")` };
      return call<T>(path, { method: 'GET' });
    },

    async post<T = unknown>(path: string, body: unknown) {
      if (!path.startsWith('/')) return { ok: false as const, error: `path must start with "/" (got "${path}")` };
      return call<T>(path, { method: 'POST', body });
    },

    async patch<T = unknown>(path: string, body: unknown) {
      if (!path.startsWith('/')) return { ok: false as const, error: `path must start with "/" (got "${path}")` };
      return call<T>(path, { method: 'PATCH', body });
    },

    async findContactIdsByEmail(email) {
      const wanted = email.trim().toLowerCase();
      const res = await call<{ contacts?: Record<string, { id?: number; fields?: { all?: { email?: string } } }> | unknown[] }>(
        `/contacts?search=${encodeURIComponent(`email:${wanted}`)}&limit=100&minimal=false`,
        { method: 'GET' },
      );
      if (!res.ok) return res;
      // An empty result comes back as [] rather than {}.
      const list = Array.isArray(res.value.contacts) ? [] : Object.values(res.value.contacts ?? {});
      const ids = list
        .filter((c) => (c.fields?.all?.email ?? '').trim().toLowerCase() === wanted)
        .map((c) => c.id)
        .filter((id): id is number => typeof id === 'number');
      return { ok: true, value: ids };
    },

    async deleteContact(id) {
      if (!Number.isInteger(id) || id <= 0) return { ok: false as const, error: `not a contact id: ${id}` };
      const res = await call<unknown>(`/contacts/${id}/delete`, { method: 'DELETE' });
      if (!res.ok) return res;
      return { ok: true, value: { id } };
    },

    async ensureFields() {
      const existing = await call<{ fields?: Record<string, { alias: string }> }>(
        '/fields/contact?limit=500',
        { method: 'GET' },
      );
      if (!existing.ok) return existing;
      const have = new Set(Object.values(existing.value.fields ?? {}).map((f) => f.alias));
      const created: string[] = [];
      for (const field of CVL_FIELDS) {
        if (have.has(field.alias)) continue;
        const made = await call<unknown>('/fields/contact/new', {
          method: 'POST',
          body: { label: field.label, alias: field.alias, type: field.type, isPublished: true },
        });
        if (!made.ok) return made;
        created.push(field.alias);
      }
      return { ok: true, value: { created } };
    },

    async upsertContact(input) {
      // Mautic dedupes on email, so POST /contacts/new is an upsert and the
      // sync needs no state of its own — a re-run overwrites rather than
      // duplicating. Verified against the live instance 2026-08-23.
      const tags = (input.allWorkspaceIds ?? [])
        .filter((id) => id !== NO_WORKSPACE)
        .map((id) => `ws:${id}`);
      tags.push(`cvl:${input.lifecycle}`);
      const res = await call<{ contact?: { id?: number } }>('/contacts/new', {
        method: 'POST',
        body: {
          email: input.email,
          ...(input.firstname ? { firstname: input.firstname } : {}),
          ...(input.lastname ? { lastname: input.lastname } : {}),
          cvl_workspace_id: input.tenant.workspaceId,
          cvl_workspace_name: input.tenant.workspaceName ?? '',
          cvl_role: input.role ?? '',
          cvl_lifecycle: input.lifecycle,
          cvl_joined_at: mauticDateTime(input.joinedAt),
          cvl_last_event_at: mauticDateTime(input.lastEventAt),
          cvl_digest_subscribed: input.digestSubscribed === false ? 'no' : 'yes',
          cvl_getting_started: input.gettingStarted === false ? 'no' : 'yes',
          tags,
        },
      });
      if (!res.ok) return res;
      const id = res.value.contact?.id;
      if (typeof id !== 'number') {
        return { ok: false, error: `Mautic accepted ${input.email} but returned no contact id` };
      }
      return { ok: true, value: { id } };
    },
  };
}
