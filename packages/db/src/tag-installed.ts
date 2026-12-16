/**
 * A CUSTOMER'S TAG GOING LIVE IS THE DOGFOOD WORKSPACE'S LOYALTY.
 *
 * Owner decision 2026-10-11 (funnel mapping Q2, option A): on `Convertlyft
 * [removed when published: a note that named a real site or a private business detail]
 * signed up (Purchase, `signup-conversion.ts`) and then got real traffic
 * [removed when published: a note that named a real site or a private business detail]
 * posted with the dogfood SECRET key, exactly as Purchase does.
 *
 * The moment is a customer workspace's FIRST real event: ingest opens a
 * session (`upsertSession` reports `created` from the read it already makes),
 * it is not the team's own visit, and no other real session exists yet —
 * `isFirstRealSession`, one indexed probe paid only when a session opens.
 * Bots never get that far (ingest's UA filter runs first).
 *
 * The visitor is the owner's sign-up browser (`signup_attributions`), so the
 * event joins the same journey as their sign-up; without one, the owner's
 * account id, as the sign-up conversion falls back to. `event_id` is derived
 * from the customer workspace id and ingest is idempotent on it, so a race of
 * two "first" sessions counts once. Internal owners are skipped with the same
 * two checks the sign-up conversion uses.
 *
 * No key = nothing sent. Never throws: ingest must never fail on this.
 *
 * CVL-783 (owner 7 Nov, option A): the same moment is Google Ads' "Site live (tag installed)" conversion (account
 * 000-000-0000, action 7866982441), uploaded for the ad click the owner signed up from: the click id the tag kept
 * in its first touch (`signup_attributions.first_touch`). Prod only; no credential = nothing sent; the order id is
 * this workspace's event id, so Google keeps one per workspace.
 */
import { createHash } from 'node:crypto';

export const TAG_INSTALLED_EVENT = 'tag_installed';
export const TAG_INSTALLED_KEY_ENV = 'CONVERTLYFT_DOGFOOD_SECRET_KEY';
export const TAG_INSTALLED_USER_AGENT = 'convertlyft-tag-installed';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Db {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}

/** A stable v4-shaped UUID for this workspace's install (ingest dedups on it). */
export function tagInstalledEventId(workspaceId: string): string {
  const h = createHash('sha256').update(`tag_installed:${workspaceId}`).digest('hex');
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function tagInstalledEvent(input: {
  secretKey: string;
  workspaceId: string;
  userId: string;
  anonymousId: string | null;
  occurredAt?: Date;
}): Record<string, unknown> {
  const visitor =
    input.anonymousId && UUID_RE.test(input.anonymousId)
      ? { visitor_id: input.anonymousId }
      : { external_id: input.userId };
  return {
    workspace_key: input.secretKey,
    event_key: TAG_INSTALLED_EVENT,
    event_id: tagInstalledEventId(input.workspaceId),
    occurred_at: (input.occurredAt ?? new Date()).toISOString(),
    ...visitor,
    properties: { milestone: 'tag_installed' },
  };
}

/**
 * Is `sessionId` this workspace's first session that is not the team's own?
 * Asked only when a non-internal session has just opened.
 */
export async function isFirstRealSession(db: Db, workspaceId: string, sessionId: string): Promise<boolean> {
  const rows = await db.query<{ other: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM sessions
                     WHERE workspace_id = $1 AND session_id <> $2 AND is_internal = false) AS other`,
    [workspaceId, sessionId],
  );
  return rows[0]?.other === false;
}

/* [removed when published: a note that named a real site or a private business detail] */
export const ADS_SITE_LIVE = { version: 'v25', customer: '0000000000', action: '7866982441' } as const;
/** Every one must be set on ingest, or nothing is uploaded. Optional: CVL_GOOGLE_ADS_LOGIN_CUSTOMER_ID (a manager). */
export const ADS_SITE_LIVE_ENV = [
  'GOOGLE_ADS_DEVELOPER_TOKEN',
  'CVL_GOOGLE_ADS_CLIENT_ID',
  'CVL_GOOGLE_ADS_CLIENT_SECRET',
  'CVL_GOOGLE_ADS_REFRESH_TOKEN',
] as const;
/** A click id as Google writes it; anything else in the cookie is not sent. */
const CLICK_ID_RE = /^[\w-]{10,512}$/;

export type AdsSiteLiveOutcome = 'uploaded' | 'not_prod' | 'no_credential' | 'no_click' | 'failed';

/** Upload the Site-live conversion for this workspace's ad click. Resolves, never rejects; logs only a failure. */
export async function uploadAdsSiteLive(opts: {
  env: Record<string, string | undefined>;
  workspaceId: string;
  firstTouch: unknown;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  at?: Date;
}): Promise<AdsSiteLiveOutcome> {
  // [removed when published: a note that named a real site or a private business detail]
  if (opts.env.VERCEL_ENV !== 'production') return 'not_prod';
  const [developerToken, clientId, clientSecret, refreshToken] = ADS_SITE_LIVE_ENV.map((k) => opts.env[k]?.trim());
  if (!developerToken || !clientId || !clientSecret || !refreshToken) return 'no_credential';
  const touch = (opts.firstTouch && typeof opts.firstTouch === 'object' ? opts.firstTouch : {}) as Record<string, unknown>;
  const kind = (['gclid', 'gbraid', 'wbraid'] as const).find((k) => typeof touch[k] === 'string' && CLICK_ID_RE.test(touch[k]));
  if (!kind) return 'no_click';
  const doFetch = opts.fetchImpl ?? fetch;
  // One deadline for both calls, so ingest's first-session request waits at most timeoutMs for the upload.
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 3000);
  try {
    const token = await doFetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }).toString(),
      signal,
    });
    const access = token.ok ? ((await token.json().catch(() => null)) as { access_token?: string } | null)?.access_token : undefined;
    if (!access) throw new Error(`Google's token door answered ${token.status}`);
    const login = opts.env.CVL_GOOGLE_ADS_LOGIN_CUSTOMER_ID?.trim();
    const { version, customer, action } = ADS_SITE_LIVE;
    const res = await doFetch(`https://googleads.googleapis.com/${version}/customers/${customer}:uploadClickConversions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${access}`,
        'developer-token': developerToken,
        ...(login ? { 'login-customer-id': login } : {}),
      },
      body: JSON.stringify({
        conversions: [
          {
            conversionAction: `customers/${customer}/conversionActions/${action}`,
            conversionDateTime: `${(opts.at ?? new Date()).toISOString().slice(0, 19).replace('T', ' ')}+00:00`,
            orderId: tagInstalledEventId(opts.workspaceId),
            [kind]: touch[kind],
          },
        ],
        partialFailure: true,
      }),
      signal,
    });
    // Google's message can name the click (a person's ad click): only the status and the code are logged.
    const answer = (await res.json().catch(() => null)) as { partialFailureError?: { code?: number }; error?: { status?: string } } | null;
    const refused = !res.ok
      ? `${res.status} ${answer?.error?.status ?? ''}`.trim()
      : answer?.partialFailureError ? `${res.status}, partial failure code ${answer.partialFailureError.code ?? '?'}` : null;
    if (!refused) return 'uploaded';
    console.error(`Ads Site-live not uploaded: ${refused}`);
    return 'failed';
  } catch (error) {
    // ponytail: logged, not alarmed (the caller's ingest.tag_installed_failed is the dogfood post's); alarm when the credential is live.
    // Only our own errors and the network's reach here (a timeout, a refused token), never Google's text.
    console.error(`Ads Site-live not uploaded: ${error instanceof Error ? error.message : String(error)}`);
    return 'failed';
  }
}

/** The workspace's owner, the browser they signed up in and its first touch, if we have them. */
const OWNER_SQL = `SELECT m.user_id::text AS user_id, sa.anonymous_id, sa.first_touch,
       (public.is_internal_account(m.user_id)
        OR EXISTS (SELECT 1 FROM internal_visitors iv WHERE iv.anonymous_id = sa.anonymous_id)) AS internal
  FROM workspace_members m
  LEFT JOIN signup_attributions sa ON sa.user_id = m.user_id
 WHERE m.workspace_id = $1 AND m.role = 'owner'
 ORDER BY m.created_at ASC
 LIMIT 1`;

export type TagInstalledOutcome = 'sent' | 'no_key' | 'no_owner' | 'internal' | 'failed';

/** POST `tag_installed` to `${origin}/api/ingest`. Resolves, never rejects. */
export async function sendTagInstalled(opts: {
  env: Record<string, string | undefined>;
  origin: string;
  /** The CUSTOMER workspace whose tag just went live. */
  workspaceId: string;
  db: Db;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<TagInstalledOutcome> {
  const secretKey = opts.env[TAG_INSTALLED_KEY_ENV]?.trim();
  if (!secretKey) return 'no_key';
  let ads: Promise<unknown> = Promise.resolve();
  try {
    const owner = (
      await opts.db.query<{ user_id: string; anonymous_id: string | null; first_touch: unknown; internal: boolean }>(OWNER_SQL, [opts.workspaceId])
    )[0];
    if (!owner) return 'no_owner';
    if (owner.internal === true) return 'internal';
    // CVL-783: beside the post, never instead of it; it resolves on its own outcome.
    ads = uploadAdsSiteLive({ env: opts.env, workspaceId: opts.workspaceId, firstTouch: owner.first_touch, fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs });
    const body = tagInstalledEvent({
      secretKey,
      workspaceId: opts.workspaceId,
      userId: owner.user_id,
      anonymousId: owner.anonymous_id,
    });
    const res = await (opts.fetchImpl ?? fetch)(`${opts.origin.replace(/\/+$/, '')}/api/ingest`, {
      method: 'POST',
      // Named, so ingest's bot filter (ua-denylist.ts) never mistakes it for a script.
      headers: { 'content-type': 'application/json', 'user-agent': TAG_INSTALLED_USER_AGENT },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 3000),
    });
    // CVL-504: ingest says when a server's event was not stored (a 2xx all the same).
    const answer = res.ok ? ((await res.json().catch(() => null)) as { stored?: boolean; reason?: string } | null) : null;
    if (res.ok && answer?.stored !== false) return 'sent';
    console.error(`tag_installed not recorded: ${res.ok ? `not stored: ${answer?.reason}` : `ingest answered ${res.status}`}`);
    return 'failed';
  } catch (error) {
    console.error('tag_installed not recorded:', error);
    return 'failed';
  } finally {
    await ads;
  }
}
