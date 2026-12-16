/**
 * "MARK THIS DEVICE AS MINE" (docs/design/errors-room-2026-09-25.md §9.4, Q10; Task 5).
 *
 * WHY A TOKEN ON THE CUSTOMER'S OWN ORIGIN. The ingest route recognised the owner by our session
 * cookie, and that cookie never rides a cross-site request: the tag sends with
 * `credentials: sameOrigin ? 'include' : 'omit'` (tracker.ts:334). So the owner's own visits to their
 * [removed when published: a note that named a real site or a private business detail]
 * signed token the owner opens once on a device (`https://<site>/#cvl_mark=<token>`); the tag keeps
 * it in that origin's localStorage — which is what makes it work in iPhone Safari, where a
 * third-party cookie would not — and sends it with every event.
 *
 * THE TOKEN is `<workspaceId>.<markId>.<HMAC-SHA256('device-mark:' + workspaceId.markId)>`, base64url.
 * The purpose prefix is load-bearing: the fallback secret is shared with other signers, and without it
 * anything that ever signed "<uuid>.<uuid>" under that secret would be a device mark. It carries no
 * expiry: a mark lives until the owner revokes it, and revocation is a row — the signature proves we
 * minted it, the row proves it still stands. The row's verdict is remembered per instance for up to
 * 60 seconds (a marked device sends every event), so a revocation made by another instance lands
 * within a minute; one made by this instance lands at once.
 *
 * THE SECRET is `CVL_DEVICE_MARK_SECRET`, else `CONNECT_STATE_SECRET`, read at call time. With
 * neither set nothing is minted and nothing verifies: a mark can only ever take a visitor out of the
 * counts, so failing closed means counting the owner, never hiding a customer.
 *
 * No IP addresses: recognition is the mark, a preview host, or the cookie (§9.4) — never where a
 * request came from.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PgDriver } from './driver';
import { collapseWhitespace } from './text-guards';

export interface DeviceMark { id: string; label: string; createdAt: string; lastSeenAt: string | null }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LABEL = 60;
const UNNAMED = 'Unnamed device';
/** A marked device sends every event; its row is written at most this often. */
const LAST_SEEN_THROTTLE_MS = 5 * 60_000;
/** How long this instance trusts a mark's row: a batch is up to 100 events, each asking. Only marks whose
 *  signature verified are ever remembered, so the map holds nothing a stranger can grow. */
const VERDICT_TTL_MS = 60_000;
const verdicts = new Map<string, { at: number; live: boolean }>();

const ISO = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const COLUMNS = `id, label, ${ISO('created_at')} AS "createdAt", ${ISO('last_seen_at')} AS "lastSeenAt"`;

/** The signing secret, or null when this deployment has none. Pass `process.env` (the default). */
export function deviceMarkSecret(env: Record<string, string | undefined> = process.env): string | null {
  return env.CVL_DEVICE_MARK_SECRET || env.CONNECT_STATE_SECRET || null;
}

const signature = (workspaceId: string, markId: string, secret: string): string =>
  createHmac('sha256', secret).update(`device-mark:${workspaceId}.${markId}`).digest('base64url');

export function signDeviceMark(workspaceId: string, markId: string, secret: string): string {
  return `${workspaceId}.${markId}.${signature(workspaceId, markId, secret)}`;
}

/** The claim a token carries, or null — one null for every failure, and a constant-time compare. */
export function readDeviceMarkToken(token: string, secret: string): { workspaceId: string; markId: string } | null {
  if (typeof token !== 'string' || !secret) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [workspaceId, markId, sig] = parts as [string, string, string];
  if (!UUID_RE.test(workspaceId) || !UUID_RE.test(markId)) return null;
  const expected = Buffer.from(signature(workspaceId, markId, secret));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return { workspaceId, markId };
}

export async function createDeviceMark(
  driver: PgDriver,
  workspaceId: string,
  input: { label: unknown; createdBy: string | null; secret: string; at?: string },
): Promise<{ mark: DeviceMark; token: string }> {
  const label = collapseWhitespace(typeof input.label === 'string' ? input.label : '').slice(0, MAX_LABEL).trim() || UNNAMED;
  const [mark] = await driver.query<DeviceMark>(
    `INSERT INTO device_marks (workspace_id, label, created_by, created_at)
     VALUES ($1, $2, $3, COALESCE($4::timestamptz, now()))
     RETURNING ${COLUMNS}`,
    [workspaceId, label, input.createdBy, input.at ?? null],
  );
  return { mark: mark!, token: signDeviceMark(workspaceId, mark!.id, input.secret) };
}

/** The workspace's standing marks, newest first. A revoked mark is gone from the list. */
export async function listDeviceMarks(driver: PgDriver, workspaceId: string): Promise<DeviceMark[]> {
  return driver.query<DeviceMark>(
    `SELECT ${COLUMNS} FROM device_marks
      WHERE workspace_id = $1 AND revoked_at IS NULL
      ORDER BY created_at DESC, id`,
    [workspaceId],
  );
}

/** True when this call revoked a standing mark of this workspace. */
export async function revokeDeviceMark(driver: PgDriver, workspaceId: string, id: string, at: string): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  const rows = await driver.query(
    `UPDATE device_marks SET revoked_at = $3
      WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NULL
      RETURNING id`,
    [id, workspaceId, at],
  );
  verdicts.delete(id);
  return rows.length === 1;
}

/**
 * Is this event from a device the workspace's owner marked? Signed by us, for THIS workspace, and not
 * revoked. A yes moves the mark's last-seen time, at most once per five minutes — and only when the
 * row is read, which is at most once a minute per instance. The token itself is never logged or stored.
 */
export async function verifyDeviceMark(
  driver: PgDriver,
  workspaceId: string,
  token: string,
  opts: { secret?: string | null; at?: string } = {},
): Promise<boolean> {
  const secret = opts.secret === undefined ? deviceMarkSecret() : opts.secret;
  if (!secret) return false;
  const claim = readDeviceMarkToken(token, secret);
  if (!claim || claim.workspaceId !== workspaceId) return false;
  const at = opts.at ?? new Date().toISOString();
  const nowMs = Date.parse(at);
  const known = verdicts.get(claim.markId);
  if (known && nowMs >= known.at && nowMs - known.at < VERDICT_TTL_MS) return known.live;
  const staleBefore = new Date(nowMs - LAST_SEEN_THROTTLE_MS).toISOString();
  const [mark] = await driver.query<{ stale: boolean }>(
    `SELECT (last_seen_at IS NULL OR last_seen_at <= $3::timestamptz) AS stale
       FROM device_marks WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NULL`,
    [claim.markId, workspaceId, staleBefore],
  );
  verdicts.set(claim.markId, { at: nowMs, live: mark !== undefined });
  if (!mark) return false;
  if (mark.stale) {
    await driver.exec(
      `UPDATE device_marks SET last_seen_at = $3
        WHERE id = $1 AND workspace_id = $2 AND (last_seen_at IS NULL OR last_seen_at < $3::timestamptz)`,
      [claim.markId, workspaceId, at],
    );
  }
  return true;
}
