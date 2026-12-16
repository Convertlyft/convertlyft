/**
 * A COMPLETED SIGN-UP IS THE DOGFOOD WORKSPACE'S CONVERSION.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * stage resolves only a `purchase` event posted with the workspace's SECRET
 * key (stage-rules.ts, `secret_key` rule). Sign-up completes in the app, which
 * carries a different workspace's tag, so the marketing funnel never saw one
 * and its Purchase stage was never stamped (MCP-API backlog, site appendix).
 *
 * Both doors that create an account call this once the account has its own
 * workspace: the OAuth callback (staging/api/_lib/gate.mjs) and the email
 * verify (.archive/web/app/api/auth/verify/route.ts). The visitor is the
 * `cvl_visitor` cookie the marketing tag wrote, so the conversion joins that
 * person's browsing; without one, the account id stands in so it still counts
 * once. The visit is the `cvl_sid` session the tag has open (GRW-2): ingest
 * places an event in a visit by `properties.session_id` and marks that visit
 * converted, so the sign-up lands INSIDE the visit that led to it. `event_id` is derived from the account id, and ingest is idempotent on
 * it, so a retried door cannot count a sign-up twice.
 *
 * No key in the environment (staging, previews, local) = nothing is sent.
 * Never throws: a sign-up must never fail on its own measurement.
 */
import { createHash } from 'node:crypto';

export const SIGNUP_CONVERSION_EVENT = 'purchase';
export const SIGNUP_CONVERSION_KEY_ENV = 'CONVERTLYFT_DOGFOOD_SECRET_KEY';
export const SIGNUP_CONVERSION_USER_AGENT = 'convertlyft-signup';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A stable v4-shaped UUID from a seed: the same seed, the same id (ingest dedups on event_id). */
function v4From(seed: string): string {
  const h = createHash('sha256').update(seed).digest('hex');
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** A stable v4-shaped UUID for this account's sign-up (ingest dedups on it). */
export function signupConversionEventId(userId: string): string {
  return v4From(`signup:${userId}`);
}

export interface SignupConversionInput {
  secretKey: string;
  userId: string;
  anonymousId: string | null;
  /** The tag's open session (signup-stitch.ts sessionIdFrom). Sent only with the visitor it belongs to. */
  sessionId?: string | null;
  provider: 'google' | 'github' | 'email';
  occurredAt?: Date;
}

/** The ingest body: one `purchase`, keyed to the browser when we know it. */
export function signupConversionEvent(input: SignupConversionInput): Record<string, unknown> {
  const known = !!input.anonymousId && UUID_RE.test(input.anonymousId);
  const visitor = known ? { visitor_id: input.anonymousId } : { external_id: input.userId };
  const visit = known && input.sessionId && UUID_RE.test(input.sessionId) ? { session_id: input.sessionId } : {};
  return {
    workspace_key: input.secretKey,
    event_key: SIGNUP_CONVERSION_EVENT,
    event_id: signupConversionEventId(input.userId),
    occurred_at: (input.occurredAt ?? new Date()).toISOString(),
    ...visitor,
    properties: { conversion: 'signup', provider: input.provider, ...visit },
  };
}

export type SignupConversionOutcome = 'sent' | 'no_key' | 'internal' | 'failed';

/**
 * The owner's own sign-ups are not conversions: an internal account (0186
 * `is_internal_account`) or a browser that ever signed in as one
 * (`internal_visitors`). The same two checks the free-scan wall test uses.
 */
const INTERNAL_SQL = `select public.is_internal_account($1::uuid)
    or exists (select 1 from internal_visitors where anonymous_id = $2) as internal`;

/** POST the conversion to `${origin}/api/ingest`. Resolves, never rejects. */
export async function sendSignupConversion(opts: {
  env: Record<string, string | undefined>;
  origin: string;
  userId: string;
  anonymousId: string | null;
  sessionId?: string | null;
  provider: SignupConversionInput['provider'];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Server connection, to leave the owner's own sign-ups out. Absent = not checked. */
  db?: { query<T>(sql: string, params?: unknown[]): Promise<T[]> };
}): Promise<SignupConversionOutcome> {
  const secretKey = opts.env[SIGNUP_CONVERSION_KEY_ENV]?.trim();
  if (!secretKey) return 'no_key';
  if (opts.db) {
    // A failing check never blocks the conversion: an unknown is counted, not dropped.
    const rows = await opts.db.query<{ internal: boolean }>(INTERNAL_SQL, [opts.userId, opts.anonymousId]).catch(() => []);
    if (rows[0]?.internal === true) return 'internal';
  }
  const body = signupConversionEvent({ secretKey, userId: opts.userId, anonymousId: opts.anonymousId, sessionId: opts.sessionId, provider: opts.provider });
  return postToIngest(opts.origin, body, 'signup conversion', opts.fetchImpl, opts.timeoutMs ?? 3000);
}

/** POST one server event to `${origin}/api/ingest`. Resolves, never rejects; `label` names it in the log. */
async function postToIngest(origin: string, body: Record<string, unknown>, label: string, fetchImpl: typeof fetch = fetch, timeoutMs: number): Promise<'sent' | 'failed'> {
  try {
    const res = await fetchImpl(`${origin.replace(/\/+$/, '')}/api/ingest`, {
      method: 'POST',
      // Named, so ingest's bot filter (ua-denylist.ts) never mistakes it for a script.
      headers: { 'content-type': 'application/json', 'user-agent': SIGNUP_CONVERSION_USER_AGENT },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // CVL-504: ingest says when a server's event was not stored (a 2xx all the same).
    const answer = res.ok ? ((await res.json().catch(() => null)) as { stored?: boolean; reason?: string } | null) : null;
    if (res.ok && answer?.stored !== false) return 'sent';
    console.error(`${label} not recorded: ${res.ok ? `not stored: ${answer?.reason}` : `ingest answered ${res.status}`}`);
    return 'failed';
  } catch (error) {
    console.error(`${label} not recorded:`, error);
    return 'failed';
  }
}

/**
 * CRO-1 (owner CRO, 3 Nov 2026; review cro-sitewide-1103 #2, the return half): WHERE A PROVIDER PRESS ENDS.
 *
 * The marketing tag counts the press (Home Page/site/oauth-wait.js `signup_door_pressed`). The provider's callback
 * lands in /app, which carries the App workspace's tag, so the marketing funnel never saw how the trip ended. The
 * callback (staging/api/auth/[provider]/callback.mjs, through gate.mjs recordSigninReturn) now says it, on the same
 * `cvl_visitor` and the visit the tag has open: a new account, an existing one, a team joined through an invite, or an
 * error and one of OUR reason codes.
 * Nothing personal rides: no address, no name, no account id, no text the provider sent. Without the visitor cookie it
 * sends nothing (a return that joins no funnel is noise, and no other id stands in).
 *
 * WHAT IT CAN AND CANNOT PROVE (security review of #2115): the event id is derived from the trip's PKCE verifier, so a
 * replay of the same cookie is one event at ingest. An error return before the GoTrue exchange (cancelled,
 * provider_error, bad_state) cannot be authenticated: a script can forge a verifier and a visitor id, and only the
 * callback's per-sender limits bound how many such events it posts, into our own marketing counts and nothing else.
 * Ingest JOINS the visit the browser has open and never opens one for this event (route.ts, as for the sign-up
 * conversion), so it can only land in a session the marketing workspace already holds. The rule holds only for OUR
 * event (its `emitted_by` marker, in our own workspace): a customer's own `signin_returned` counts exactly as before,
 * and the visit rules every workspace shares (sessions-issues.ts) are untouched.
 */
export const SIGNIN_RETURN_EVENT = 'signin_returned';
/** The marker OUR event carries (properties.emitted_by): ingest's rule for it is scoped to it and to our workspace. */
export const SIGNIN_RETURN_MARK = 'convertlyft_signin_callback';
/** Our sign-in return, by name AND marker: a customer's own event of the same name is never this. */
export function isOwnSigninReturn(eventKey: string, properties: Record<string, unknown> | null | undefined): boolean {
  return eventKey === SIGNIN_RETURN_EVENT && properties?.emitted_by === SIGNIN_RETURN_MARK;
}
/* [removed when published: a note that named a real site or a private business detail]
 *  for our sign-in return to this workspace, so a customer's own `signin_returned` is never touched. */
export const DOGFOOD_PUBLIC_KEY = 'pk_00000000000000000000000000000000';
export const SIGNIN_RETURN_REASONS = ['cancelled', 'provider_error', 'bad_state', 'exchange_failed', 'provision_failed', 'not_allowed', 'invite_wrong_email', 'invite_expired'] as const;
export type SigninReturnReason = (typeof SIGNIN_RETURN_REASONS)[number];
/** joined_team: a claimed invite seat, a person who came to join someone's workspace rather than start their own. */
export type SigninReturnOutcome = 'new_account' | 'existing_account' | 'joined_team' | 'error';

export interface SigninReturnInput {
  secretKey: string;
  /** The trip's PKCE verifier: hashed into the event id, never sent. */
  trip: string;
  anonymousId: string;
  sessionId?: string | null;
  door: 'google' | 'github';
  outcome: SigninReturnOutcome;
  /** Only with an error, and only one of SIGNIN_RETURN_REASONS; anything else is dropped. */
  reason?: SigninReturnReason;
  occurredAt?: Date;
}

/** One id per trip (its verifier), so a replayed callback is one event at ingest. The verifier itself never leaves. */
export function signinReturnEventId(trip: string): string {
  return v4From(`signin-return:${trip}`);
}

/** The ingest body: one `signin_returned` on the marketing visitor, in its open visit when the tag has one. */
export function signinReturnEvent(input: SigninReturnInput): Record<string, unknown> {
  const visit = input.sessionId && UUID_RE.test(input.sessionId) ? { session_id: input.sessionId } : {};
  const known = input.outcome === 'error' && !!input.reason && (SIGNIN_RETURN_REASONS as readonly string[]).includes(input.reason);
  return {
    workspace_key: input.secretKey,
    event_key: SIGNIN_RETURN_EVENT,
    event_id: signinReturnEventId(input.trip),
    occurred_at: (input.occurredAt ?? new Date()).toISOString(),
    visitor_id: input.anonymousId,
    properties: { door: input.door, outcome: input.outcome, ...(known ? { reason: input.reason } : {}), emitted_by: SIGNIN_RETURN_MARK, ...visit },
  };
}

/** POST the return to `${origin}/api/ingest`, held to 1.5 s: it sits in the sign-in redirect. Resolves, never rejects. */
export async function sendSigninReturn(opts: {
  env: Record<string, string | undefined>;
  origin: string;
  /** The trip's PKCE verifier (callback.mjs): the event id is derived from it. No trip, nothing sent. */
  trip: string | null;
  anonymousId: string | null;
  sessionId?: string | null;
  door: SigninReturnInput['door'];
  outcome: SigninReturnOutcome;
  reason?: SigninReturnReason;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Server connection and the account when known, to leave the owner's own out, as the conversion does. */
  db?: { query<T>(sql: string, params?: unknown[]): Promise<T[]> };
  userId?: string | null;
}): Promise<'sent' | 'no_key' | 'no_visitor' | 'no_trip' | 'internal' | 'failed'> {
  const secretKey = opts.env[SIGNUP_CONVERSION_KEY_ENV]?.trim();
  if (!secretKey) return 'no_key';
  if (!opts.anonymousId || !UUID_RE.test(opts.anonymousId)) return 'no_visitor';
  if (!opts.trip) return 'no_trip';
  if (opts.db) {
    // The same two checks as the conversion; with no account yet (an error), the browser alone. A failing check counts.
    const rows = await opts.db.query<{ internal: boolean }>(INTERNAL_SQL, [opts.userId ?? null, opts.anonymousId]).catch(() => []);
    if (rows[0]?.internal === true) return 'internal';
  }
  const body = signinReturnEvent({ secretKey, trip: opts.trip, anonymousId: opts.anonymousId, sessionId: opts.sessionId, door: opts.door, outcome: opts.outcome, reason: opts.reason });
  return postToIngest(opts.origin, body, 'sign-in return', opts.fetchImpl, opts.timeoutMs ?? 1500);
}
