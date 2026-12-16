import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { PgDriver } from './driver';
import { assertScopes, isWriteScope, mintApiToken, CONNECTED_APP_SUFFIX, MAX_TOKEN_NAME, type ApiScope } from './api-tokens';
import { can, rightForWriteScope, type Membership } from './members';

/**
 * CVL-175 — RFC 8628 device authorization grant. Our own PAT, so a headless
 * agent depends on nothing from Supabase: request a code, print it, poll
 * until a human approves on a signed-in device, redeem exactly once.
 */

/** No 0/O, 1/I/L — the glyphs RFC 8628 §6.1 singles out as ambiguous when a
 *  human is copying an 8-character code by eye from one screen to another. */
export const USER_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

const DEVICE_CODE_TTL_SECONDS = 600;
const DEFAULT_INTERVAL_SECONDS = 5;
const INTERVAL_WIDEN_SECONDS = 5;

export interface DeviceCodeRow {
  id: string;
  device_code: string;
  user_code: string;
  client_id: string;
  requested_scopes: ApiScope[];
  status: 'pending' | 'approved' | 'denied';
  workspace_id: string | null;
  approved_by: string | null;
  granted_scopes: ApiScope[] | null;
  redeemed_at: string | null;
  last_polled_at: string | null;
  interval_seconds: number;
  expires_at: string;
  created_at: string;
}

function randomUserCode(): string {
  const raw = Array.from({ length: 8 }, () => USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)]).join('');
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export interface RequestDeviceCodeInput {
  clientId: string;
  scopes: readonly string[];
}

export interface RequestDeviceCodeResult {
  deviceCode: string;
  userCode: string;
  expiresIn: number;
  interval: number;
}

/**
 * CVL-244 — the caller's fault, distinguishable from ours.
 *
 * `POST /api/tokens/device/code` is unauthenticated (RFC 8628 step 1), and it
 * used to answer with whatever the thrown Error said. For the errors we write
 * on purpose that is right and is the API contract — `unknown scope: foo` is
 * exactly what a client integrating against this needs to read. For anything
 * the driver throws it is not: it put Postgres's own words, naming our
 * constraints, in front of an anonymous caller.
 *
 * A marker class rather than string-matching the message, because a message is
 * a sentence someone will reword and a class is not. Searched first: there is
 * no error class anywhere in `packages/db`; `apps/web/lib` has four of exactly
 * this shape (`DataForSeoError`, `GitHubTokenError`, `InvalidPropertyRefError`,
 * `PipedreamRetrievalError`), so this is that pattern, not a new one.
 */
export class InvalidDeviceCodeRequest extends Error {}

/**
 * We could not mint, and it is nobody's fault but ours.
 *
 * A second class rather than a bare `Error`, because "the database is down" and
 * "the code space is crowded" reach the route identically otherwise, and they
 * have opposite responses: one is a page, the other is a sweep or a wider
 * alphabet. Declining to reuse `InvalidDeviceCodeRequest` is not the same as
 * having a type.
 */
export class DeviceCodeMintExhausted extends Error {}

/**
 * How many `user_code` candidates a single request may draw.
 *
 * The space is 31^8 over the ambiguity-free alphabet, so a collision is
 * vanishingly rare today and the loop will essentially always exit on its first
 * pass. It exists because "vanishingly rare" is a statement about the number of
 * LIVE rows, and CVL-239 had to add a sweep precisely because that number had
 * no ceiling. Five draws turns a 1-in-a-lot failure into a 1-in-a-lot^5 one at
 * the cost of nothing on the happy path.
 */
const USER_CODE_ATTEMPTS = 5;

/** Long enough for any honest agent name and version; short enough that an
 *  unauthenticated caller cannot post a megabyte into a text column. */
const MAX_CLIENT_ID_LENGTH = 200;

/** The device_code is the poller's bearer secret, so the table holds only its
 *  SHA-256 — a read of the table is not a list of live codes (audit 2026-10-10).
 *  32 random bytes need no salt or slow hash. */
function deviceCodeDigest(deviceCode: string): string {
  return createHash('sha256').update(deviceCode).digest('hex');
}

export async function requestDeviceCode(
  db: PgDriver,
  input: RequestDeviceCodeInput,
): Promise<RequestDeviceCodeResult> {
  let scopes: ApiScope[];
  try {
    scopes = assertScopes(input.scopes);
  } catch (error) {
    // assertScopes is shared with mintApiToken and keeps throwing a plain
    // Error; re-typed here rather than changed there, so no other caller moves.
    throw new InvalidDeviceCodeRequest(error instanceof Error ? error.message : 'invalid scopes');
  }
  const clientId = input.clientId.trim();
  if (clientId.length === 0) {
    throw new InvalidDeviceCodeRequest(
      'a device code needs a client_id — the approval screen has nothing to name without it',
    );
  }
  // CVL-244, raised by a critic reviewing the first version of this fix.
  // `client_id` is caller-chosen, unauthenticated, written straight into a text
  // column and shown to a human on the approval screen. A NUL byte is not
  // storable in a Postgres text value, so a client_id carrying one passed every
  // guard here and became a 500 the caller could produce on demand -- an
  // anonymous 5xx-rate injector against anything alarming on this route, and one
  // log line per request with it. Control characters have no honest reading on an
  // approval screen either. Refused as the caller's error, which is what it is;
  // the length cap is the same argument about the same unauthenticated write.
  if (/[\u0000-\u001f\u007f]/.test(clientId)) {
    throw new InvalidDeviceCodeRequest('client_id may not contain control characters');
  }
  if (clientId.length > MAX_CLIENT_ID_LENGTH) {
    throw new InvalidDeviceCodeRequest(`client_id may not exceed ${MAX_CLIENT_ID_LENGTH} characters`);
  }

  const deviceCode = randomBytes(32).toString('hex');
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + DEVICE_CODE_TTL_SECONDS * 1000);

  for (let attempt = 0; attempt < USER_CODE_ATTEMPTS; attempt += 1) {
    const userCode = randomUserCode();
    // ON CONFLICT rather than catching a unique violation: it is race-safe
    // where a SELECT-then-INSERT is not, and it needs no driver-specific error
    // code, which is the kind of detail that is right on `pg` and wrong on
    // pglite. Only `user_code` is named — a `device_code` collision is 32 random
    // bytes and would be a genuine emergency rather than something to retry
    // past, so it is still allowed to throw.
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO device_codes
         (id, device_code, user_code, client_id, requested_scopes, interval_seconds, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (user_code) DO NOTHING
       RETURNING id`,
      [randomUUID(), deviceCodeDigest(deviceCode), userCode, clientId, scopes, DEFAULT_INTERVAL_SECONDS, expiresAt.toISOString(), createdAt.toISOString()],
    );
    if (inserted.length > 0) {
      return { deviceCode, userCode, expiresIn: DEVICE_CODE_TTL_SECONDS, interval: DEFAULT_INTERVAL_SECONDS };
    }
  }

  // NOT an InvalidDeviceCodeRequest: the request was fine and we could not
  // serve it, so blaming the caller would be the misdiagnosis this ticket
  // exists to stop. Its OWN type, not a bare Error, so the route can answer a
  // crowded code space (transient — try again) differently from a database that
  // is down (not transient — and a different alarm).
  throw new DeviceCodeMintExhausted(
    `could not mint an unused user_code in ${USER_CODE_ATTEMPTS} attempts`,
  );
}

/**
 * CVL-239 — how long an expired row is kept before it is deleted.
 *
 * Not zero, and the reason is a sentence the caller reads: `pollDeviceCode`
 * answers `expired_token` for a row that exists and `invalid_grant` for one
 * that does not. Deleting at the instant of expiry would turn "your code ran
 * out, ask for another" into "that code was never valid" for any client that
 * polled a few minutes late. A day covers the gap between a code's ten-minute
 * life and a sweep that runs once a night.
 */
export const DEVICE_CODE_SWEEP_GRACE_HOURS = 24;

/** The one place the deletion boundary is computed — the sweep and the count
 *  must never be able to disagree about which rows are past it. */
function sweepCutoff(now: Date): string {
  return new Date(now.getTime() - DEVICE_CODE_SWEEP_GRACE_HOURS * 3_600_000).toISOString();
}

/**
 * How many rows the sweep WOULD remove. Separate function rather than a flag,
 * for the reason `countExpiredReplays` is: one function that sometimes deletes
 * and sometimes does not is how a dry run eventually deletes something.
 */
export async function countExpiredDeviceCodes(db: PgDriver, now: Date = new Date()): Promise<number> {
  const rows = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM device_codes WHERE expires_at < $1::timestamptz`,
    [sweepCutoff(now)],
  );
  return rows[0]?.n ?? 0;
}

/**
 * Delete device codes whose life ended more than the grace window ago.
 *
 * Expiry was already enforced at READ time (`findPending`, `pollDeviceCode`),
 * so this changes no authorization decision — an expired row was inert. What
 * it changes is that it was also permanent: `device_codes` had no DELETE
 * anywhere in the repository, so every anonymous call to RFC 8628 step 1 left
 * a row behind forever, and `user_code` is a small human-readable space that
 * gets harder to mint into as live rows accumulate.
 *
 * Status is deliberately not in the WHERE clause. An approved-but-unredeemed
 * code that expired two days ago is exactly as dead as a pending one, and the
 * minted PAT — the thing worth keeping — lives in `api_tokens`, not here.
 */
export async function sweepExpiredDeviceCodes(db: PgDriver, now: Date = new Date()): Promise<number> {
  const rows = await db.query<{ n: number }>(
    `WITH gone AS (DELETE FROM device_codes WHERE expires_at < $1::timestamptz RETURNING 1)
     SELECT count(*)::int AS n FROM gone`,
    [sweepCutoff(now)],
  );
  return rows[0]?.n ?? 0;
}

export interface PendingDeviceCode {
  clientId: string;
  requestedScopes: ApiScope[];
  expired: boolean;
}

/** Read-only: what the approval screen shows before the tap. Never mutates —
 *  a page reload must not count as a poll or move the state machine. */
export async function findPendingDeviceCode(db: PgDriver, userCode: string): Promise<PendingDeviceCode | null> {
  const rows = await db.query<DeviceCodeRow>(`SELECT * FROM device_codes WHERE user_code = $1`, [userCode]);
  const row = rows[0];
  if (!row || row.status !== 'pending') return null;
  return {
    clientId: row.client_id,
    requestedScopes: row.requested_scopes,
    expired: Date.parse(row.expires_at) <= Date.now(),
  };
}

export type DecideDeviceCodeFailure =
  | 'not_found'
  | 'expired'
  | 'already_decided'
  /** Every requested scope was a write scope and the approving human is not
   *  an owner — there is nothing left to grant. Left `pending`, not
   *  `approved`-with-an-empty-grant, so a higher-role approver can still act
   *  on the same code instead of it being silently burned. */
  | 'no_grantable_scope';

export interface ApproveDeviceCodeInput {
  userCode: string;
  workspaceId: string;
  approvedBy: string;
  /** The approving human's seat, read at the moment of the tap. Scopes are
   *  clamped to it here, once — CVL-175: "approval mints a PAT whose scopes
   *  never exceed the approving human's role", which since TEAM-INVITES Q29
   *  means their rights: a write scope survives only if the seat holds the
   *  right that scope belongs to. */
  seat: Membership;
  /** Agent Surface S16: the write scopes the approver TICKED on the approval
   *  page, which shows each requested write as an opt-in that is off unless
   *  ticked (the consent screen's rule). Absent = none. Reads are never
   *  narrowed here. Only DEVICE_GRANTABLE_WRITES can be ticked at all. */
  allowWrites?: readonly ApiScope[];
}

export type ApproveDeviceCodeResult =
  | { ok: true; grantedScopes: ApiScope[] }
  | { ok: false; reason: DecideDeviceCodeFailure };

/**
 * The one row a decision may act on.
 *
 * `workspaceId`, when given, is the TENANCY PREDICATE and it is deliberately
 * two-armed:
 *
 *   `workspace_id IS NULL` — an unbound code. RFC 8628 step 1 is anonymous and
 *   mints the row before any workspace is known, so every code is unbound for
 *   the whole window in which a human can act on it. It belongs to nobody yet;
 *   refusing here would refuse the entire flow.
 *
 *   `workspace_id = $2` — a bound code. Binding happens at the decision
 *   (`approveDeviceCode` has always written it, `denyDeviceCode` now does too),
 *   and from that instant the row is one tenant's. Anyone else is answered
 *   exactly as they would be for a `user_code` that never existed — the
 *   anti-oracle shape `pollDeviceCode` uses below for "no such code"/"wrong
 *   client", and `.archive/web/app/api/tokens/[id]/route.ts` uses for a
 *   cross-tenant revoke.
 *
 * Omitting it keeps the old unscoped lookup, which is what `approveDeviceCode`
 * still does. Not an oversight and not a second rule: approve's refusal for a
 * foreign row is already `already_decided` and it mutates nothing, so the only
 * thing scoping it would change is the WORD in that refusal. That is a real
 * (small) oracle and it is recorded rather than fixed here, because this change
 * is the deny defect and nothing else.
 */
async function findPending(
  db: PgDriver,
  userCode: string,
  workspaceId?: string,
): Promise<{ ok: true; row: DeviceCodeRow } | { ok: false; reason: 'not_found' | 'expired' }> {
  const rows = await db.query<DeviceCodeRow>(
    `SELECT * FROM device_codes
      WHERE user_code = $1
        AND ($2::uuid IS NULL OR workspace_id IS NULL OR workspace_id = $2::uuid)`,
    [userCode, workspaceId ?? null],
  );
  const row = rows[0];
  if (!row) return { ok: false, reason: 'not_found' };
  if (Date.parse(row.expires_at) <= Date.now()) return { ok: false, reason: 'expired' };
  return { ok: true, row };
}

/**
 * The writes a device approval can grant: the OAuth door's ceiling (crawl:run,
 * seo:write, pages:write, and since CVL-887 board:write and memory:write: the web
 * consent screen's five boxes, in its order). The requester controls the code the approver sees, so a device
 * asking for changes:write or operator:run gets the reads only, whoever
 * approves (2026-10-10 audit).
 */
export const DEVICE_GRANTABLE_WRITES: readonly ApiScope[] = ['crawl:run', 'seo:write', 'pages:write', 'board:write', 'memory:write'];

export async function approveDeviceCode(
  db: PgDriver,
  input: ApproveDeviceCodeInput,
): Promise<ApproveDeviceCodeResult> {
  const found = await findPending(db, input.userCode);
  if (!found.ok) return found;

  const grantedScopes = found.row.requested_scopes.filter((scope) => {
    if (!isWriteScope(scope)) return true;
    if (!DEVICE_GRANTABLE_WRITES.includes(scope) || !(input.allowWrites ?? []).includes(scope)) return false;
    const needed = rightForWriteScope(scope);
    return needed === 'owner' ? input.seat.role === 'owner' : can(input.seat, needed);
  });
  if (grantedScopes.length === 0) return { ok: false, reason: 'no_grantable_scope' };

  // The WHERE re-checks status at UPDATE time, not the SELECT above — same
  // reason pollDeviceCode's redeem step is atomic: two concurrent decisions
  // (an approve racing a deny, or two approvals) can otherwise both read
  // 'pending' and the second write silently overwrites the first's decision.
  const claimed = await db.query<{ id: string }>(
    `UPDATE device_codes SET status = 'approved', workspace_id = $2, approved_by = $3, granted_scopes = $4
     WHERE id = $1 AND status = 'pending'
     RETURNING id`,
    [found.row.id, input.workspaceId, input.approvedBy, grantedScopes],
  );
  if (claimed.length === 0) return { ok: false, reason: 'already_decided' };
  return { ok: true, grantedScopes };
}

export interface DenyDeviceCodeInput {
  userCode: string;
  /**
   * The workspace the denying human is acting in — `authz.workspaceId` at the
   * route, the same value `approveDeviceCode` has always been handed.
   *
   * Required, not optional. Before this it did not exist at all: the deny route
   * called `authorizeSessionWorkspace(req, 'member')`, which proves the caller
   * belongs to THEIR OWN session workspace, and then looked the row up by
   * `user_code` alone and updated by id. The check passed and named nothing the
   * write touched. An optional argument would have left that call site
   * compiling unchanged, which is the one outcome this signature exists to
   * prevent.
   */
  workspaceId: string;
}

export async function denyDeviceCode(
  db: PgDriver,
  input: DenyDeviceCodeInput,
): Promise<{ ok: true } | { ok: false; reason: 'not_found' | 'expired' | 'already_decided' }> {
  const found = await findPending(db, input.userCode, input.workspaceId);
  if (!found.ok) return found;
  // The tenancy predicate is repeated in the UPDATE for the reason the status
  // check is: the SELECT above is a read of a row that another request may
  // bind between the two statements (an approve from a different workspace
  // racing this deny). Checked only at read time it would be a boundary that
  // holds except exactly when two people act at once.
  //
  // `workspace_id = $2` is written, not merely matched, so a denial is
  // attributed the way an approval is — and so a second deny from a different
  // tenant meets `not_found` rather than an `already_decided` that confirms the
  // code is real.
  const claimed = await db.query<{ id: string }>(
    `UPDATE device_codes SET status = 'denied', workspace_id = $2
      WHERE id = $1 AND status = 'pending'
        AND (workspace_id IS NULL OR workspace_id = $2)
     RETURNING id`,
    [found.row.id, input.workspaceId],
  );
  if (claimed.length === 0) return { ok: false, reason: 'already_decided' };
  return { ok: true };
}

export type PollDeviceCodeResult =
  | { kind: 'authorization_pending'; interval: number }
  | { kind: 'slow_down'; interval: number }
  | { kind: 'access_denied' }
  | { kind: 'expired_token' }
  | { kind: 'invalid_grant' }
  | { kind: 'ok'; token: string; scopes: ApiScope[]; workspaceId: string };

export async function pollDeviceCode(
  db: PgDriver,
  deviceCode: string,
  clientId: string,
): Promise<PollDeviceCodeResult> {
  const rows = await db.query<DeviceCodeRow>(`SELECT * FROM device_codes WHERE device_code = $1`, [deviceCodeDigest(deviceCode)]);
  const row = rows[0];
  // One answer for "no such code" and "wrong client" — same as verifyApiToken's
  // "unknown" merge, the difference is not the caller's business.
  if (!row || row.client_id !== clientId) return { kind: 'invalid_grant' };

  const now = new Date();
  if (Date.parse(row.expires_at) <= now.getTime()) return { kind: 'expired_token' };
  if (row.status === 'denied') return { kind: 'access_denied' };

  if (row.status === 'pending') {
    const last = row.last_polled_at ? Date.parse(row.last_polled_at) : null;
    const tooFast = last !== null && now.getTime() - last < row.interval_seconds * 1000;
    const interval = tooFast ? row.interval_seconds + INTERVAL_WIDEN_SECONDS : row.interval_seconds;
    await db.exec(`UPDATE device_codes SET last_polled_at = $2, interval_seconds = $3 WHERE id = $1`, [
      row.id,
      now.toISOString(),
      interval,
    ]);
    return tooFast ? { kind: 'slow_down', interval } : { kind: 'authorization_pending', interval };
  }

  // status === 'approved'. One statement claims redemption atomically — the
  // WHERE re-checks redeemed_at IS NULL against the CURRENT row, not the SELECT
  // above, so two concurrent polls can never both win: only the update that
  // commits first actually clears the guard, and the second's WHERE then
  // excludes the row it already changed. This is the "cannot be redeemed
  // twice" criterion, not a courtesy — the same pattern events-store.ts's
  // event_ids ledger uses for the same reason.
  const claimed = await db.query<Pick<DeviceCodeRow, 'granted_scopes' | 'workspace_id' | 'approved_by'>>(
    `UPDATE device_codes SET redeemed_at = $2
     WHERE id = $1 AND status = 'approved' AND redeemed_at IS NULL
     RETURNING granted_scopes, workspace_id, approved_by`,
    [row.id, now.toISOString()],
  );
  if (claimed.length === 0) return { kind: 'invalid_grant' };
  const claim = claimed[0]!;
  // Belt and suspenders: approveDeviceCode refuses to write an empty grant,
  // but redemption never trusts that guard alone — mintApiToken's own
  // assertScopes throws on an empty array, and a throw here would 500 the
  // request AFTER redeemed_at is already committed, burning the code with no
  // PAT ever minted.
  if (claim.granted_scopes === null || claim.granted_scopes.length === 0) {
    return { kind: 'invalid_grant' };
  }

  const minted = await mintApiToken(db, {
    workspaceId: claim.workspace_id!,
    createdBy: claim.approved_by!,
    // Named as a connected app (S16), so it is listed — and revocable — on
    // the Connected apps page the approval screen points to. "Device:" says
    // the name is the device's own claim; nothing checked it.
    name: `Device: ${row.client_id}`.slice(0, MAX_TOKEN_NAME - CONNECTED_APP_SUFFIX.length) + CONNECTED_APP_SUFFIX,
    scopes: claim.granted_scopes!,
    // 0258: the device's client_id, kept on the token and copied onto its audit rows.
    clientId: row.client_id,
  });
  return { kind: 'ok', token: minted.token, scopes: claim.granted_scopes!, workspaceId: claim.workspace_id! };
}
