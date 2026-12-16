import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * CVL-175's chain — CVL-178 (S7): the window handle.
 *
 * `to` used to default to `now()` PER REQUEST, so a nine-call investigation
 * (the PRD's own measured chain shape) spanned nine different windows while
 * every response honestly echoed its own — technically correct per call,
 * dishonest as a chain. This resolves the window ONCE and hands back an
 * opaque, stateless-decodable handle every later call in the same chain
 * presents instead of re-stating `from`/`to`.
 *
 * Signed HMAC, same shape as lib/session.ts and lib/unsubscribe-token.ts —
 * one secret to provision (CONVERTLYFT_SESSION_SECRET), one signing pattern
 * to audit. THE DOMAIN LABEL IS NOT DECORATION: CVL-25/M1 found that this
 * secret signing two schemes with no label let one scheme's token pass the
 * other's verifier, because their signed messages happened to collide. A
 * third scheme gets its own label from the start.
 */

const GLOBAL_KEY = '__convertlyftWindowHandleSecret__';
const g = globalThis as Record<string, unknown>;

function secret(): string {
  const fromEnv = process.env.CONVERTLYFT_SESSION_SECRET;
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = randomBytes(32).toString('hex');
  return g[GLOBAL_KEY] as string;
}

// v2 (MCP/API backlog item 12): a packed binary payload and a 128-bit tag.
// The v1 JSON-in-base64 handle was ~105 tokens; this one is about a fifth.
const WINDOW_HANDLE_DOMAIN = 'cvl.window.v2|';

/**
 * No queue sits in front of ingest — `insertEvent` writes directly, there is
 * no batch job in between — so this is a clock-skew / in-flight-request
 * safety margin, not a measured processing delay. Round and conservative on
 * purpose; revisit if a real queue is ever added in front of ingest.
 */
export const EXPECTED_LAG_SECONDS = 60;

/**
 * How long one handle is redeemable. Short enough that a leaked handle
 * (a URL in a log, a screenshot) is not a standing credential; long enough
 * that a real multi-call chain — 6-9 calls for a full investigation, per the
 * PRD's own measured shape — never runs it out mid-chain.
 */
const HANDLE_TTL_SECONDS = 1800;

export interface WindowHandlePayload {
  workspaceId: string;
  from: string | null;
  to: string;
  dataCompleteThrough: string;
  expiresAt: string;
}

function signature(encodedPayload: string): string {
  return createHmac('sha256', secret()).update(`${WINDOW_HANDLE_DOMAIN}${encodedPayload}`).digest().subarray(0, 16).toString('base64url');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HAS_FROM = 1;
const UUID_WORKSPACE = 2;

/** Byte 0 flags; the workspace (16 bytes for a UUID, else length + UTF-8); then
 *  from (if any), to, dataCompleteThrough and expiresAt as 6-byte epoch ms. */
function pack(p: WindowHandlePayload): string {
  const uuid = UUID.test(p.workspaceId);
  const ws = uuid ? Buffer.from(p.workspaceId.replace(/-/g, ''), 'hex') : Buffer.from(p.workspaceId, 'utf8');
  const times = [...(p.from === null ? [] : [p.from]), p.to, p.dataCompleteThrough, p.expiresAt].map((iso) => {
    const b = Buffer.alloc(6);
    b.writeUIntBE(Date.parse(iso), 0, 6);
    return b;
  });
  const head = Buffer.from([(p.from === null ? 0 : HAS_FROM) | (uuid ? UUID_WORKSPACE : 0), ...(uuid ? [] : [ws.length])]);
  return Buffer.concat([head, ws, ...times]).toString('base64url');
}

function unpack(encoded: string): WindowHandlePayload | null {
  const b = Buffer.from(encoded, 'base64url');
  if (b.length < 1) return null;
  const flags = b[0]!;
  let at = 1;
  let workspaceId: string;
  if (flags & UUID_WORKSPACE) {
    if (b.length < at + 16) return null;
    const hex = b.subarray(at, at + 16).toString('hex');
    workspaceId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    at += 16;
  } else {
    const len = b[at++];
    if (len === undefined || b.length < at + len) return null;
    workspaceId = b.subarray(at, at + len).toString('utf8');
    at += len;
  }
  const count = flags & HAS_FROM ? 4 : 3;
  if (b.length !== at + count * 6) return null;
  const times = Array.from({ length: count }, (_, i) => new Date(b.readUIntBE(at + i * 6, 6)).toISOString());
  const [from, to, dataCompleteThrough, expiresAt] = flags & HAS_FROM ? times : [null, ...times];
  return { workspaceId, from: from ?? null, to: to!, dataCompleteThrough: dataCompleteThrough!, expiresAt: expiresAt! };
}

/** `to` capped at `now - EXPECTED_LAG_SECONDS` when the window reaches into
 *  the lag margin, otherwise `to` itself — a window safely in the past is
 *  already complete and gets no false ceiling imposed on it. */
export function dataCompleteThroughFor(to: string, at: Date = new Date()): string {
  const lagBoundary = at.getTime() - EXPECTED_LAG_SECONDS * 1000;
  return new Date(Math.min(Date.parse(to), lagBoundary)).toISOString();
}

export interface IssuedWindowHandle {
  handle: string;
  payload: WindowHandlePayload;
}

/**
 * Returns the payload alongside the handle — not just the handle string —
 * so the ISSUING call's own response can report the exact `dataCompleteThrough`
 * embedded in the token it just handed out, rather than computing it a
 * second time against a slightly later `now()`. Two independent computations
 * a few milliseconds apart is exactly the kind of drift this ticket exists
 * to close: a caller that reads the issuing response's figure and later
 * presents the handle must see the SAME number both times.
 */
export function issueWindowHandle(workspaceId: string, from: string | null, to: string): IssuedWindowHandle {
  const now = new Date();
  const payload: WindowHandlePayload = {
    workspaceId,
    from,
    to,
    dataCompleteThrough: dataCompleteThroughFor(to, now),
    expiresAt: new Date(now.getTime() + HANDLE_TTL_SECONDS * 1000).toISOString(),
  };
  const encoded = pack(payload);
  return { handle: `${encoded}.${signature(encoded)}`, payload: unpack(encoded)! };
}

export type WindowHandleFailure = 'malformed' | 'expired' | 'workspace_mismatch';

export type WindowHandleResult =
  | { ok: true; payload: WindowHandlePayload }
  | { ok: false; reason: WindowHandleFailure };

/**
 * `expectedWorkspaceId` is required, not optional-and-checked-by-the-caller:
 * a handle decoded without a workspace check and matched afterward is a
 * cross-tenant read one missed `if` away, the exact shape `resolvePrincipal`'s
 * own `workspaceMismatch` guard exists to close for every other credential.
 */
export function resolveWindowHandle(handle: string, expectedWorkspaceId: string): WindowHandleResult {
  const dot = handle.indexOf('.');
  // A handle is EXACTLY `payload.signature` — a second dot means some other
  // signed value (a session cookie, an unsubscribe token) offered as this
  // scheme, and belongs to malformed even before the signature is checked.
  if (dot <= 0 || handle.indexOf('.', dot + 1) !== -1) return { ok: false, reason: 'malformed' };

  const encoded = handle.slice(0, dot);
  const given = Buffer.from(handle.slice(dot + 1), 'utf8');
  const expected = Buffer.from(signature(encoded), 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: 'malformed' };
  }

  const payload = unpack(encoded);
  if (payload === null) return { ok: false, reason: 'malformed' };

  if (Date.parse(payload.expiresAt) <= Date.now()) return { ok: false, reason: 'expired' };
  if (payload.workspaceId !== expectedWorkspaceId) return { ok: false, reason: 'workspace_mismatch' };
  return { ok: true, payload };
}
