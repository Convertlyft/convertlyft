export interface IngestBody {
  event_key: string;
  /** Optional when a valid email or external_id identifies the visitor. */
  visitor_id: string | null;
  workspace_key: string;
  occurred_at: string;
  properties: Record<string, unknown>;
  event_id: string;
  /** Optional identified-visitor email (server-sent ecommerce events). */
  email?: string;
  /** S8: optional non-email external identity (customer's own user id). */
  external_id?: string;
  /** S8: optional user traits, shallow-merged into visitors.traits (capped). */
  traits?: Record<string, unknown>;
  /** Errors room Task 5: the owner's "Mark this device as mine" token. Read by the route, never stored. */
  device_mark?: string;
}

/** S5 payload caps: hard 400s naming the violated cap. Single source of truth
 *  in @convertlyft/db so the tracker's client-side pre-check (CVL-51 S8)
 *  cannot drift from the server enforcement. Imported for local use + re-exported. */
import { hasControlChars, hasControlCharsDeep, PROPERTIES_MAX_BYTES, PROPERTIES_MAX_KEYS } from '@convertlyft/db';
export { PROPERTIES_MAX_BYTES, PROPERTIES_MAX_KEYS };

/** S8 trait caps: excess keys are dropped, the remainder merges, still 202. */
export const TRAITS_MAX_KEYS = 32;
export const TRAITS_MAX_BYTES = 4096;

/** Enforce the trait caps: keys in object order until both caps are met. */
export function capTraits(traits: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [key, value] of Object.entries(traits)) {
    if (count >= TRAITS_MAX_KEYS) break;
    const candidate = { ...out, [key]: value };
    if (JSON.stringify(candidate).length > TRAITS_MAX_BYTES) continue;
    out[key] = value;
    count++;
  }
  return out;
}

export interface FieldError {
  field: string;
  message: string;
}

// Accept any RFC 9562 version nibble (v1–v8); variant nibble stays [89ab].
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO8601_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
/** `<uuid>.<uuid>.<base64url signature>` (packages/db/src/device-marks.ts), with room to spare. */
const DEVICE_MARK_RE = /^[A-Za-z0-9._-]{1,200}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * CVL-25 / M4. `typeof value === 'string'` admits every C0 control character,
 * and a NUL cannot be stored in a text or jsonb column — so a single byte in
 * any of these fields was an unhandled 500 on the most exposed endpoint in the
 * product (the public key is in every customer's page source). A 400 naming
 * the field is what the boundary already promises for everything else it
 * refuses.
 */
const CONTROL_MESSAGE = 'must not contain control characters';

function requireString(errors: FieldError[], value: unknown, field: string, maxLength?: number): void {
  if (typeof value !== 'string' || value.length === 0) {
    errors.push({ field, message: 'must be a non-empty string' });
    return;
  }
  if (hasControlChars(value)) errors.push({ field, message: CONTROL_MESSAGE });
  else if (maxLength !== undefined && value.length > maxLength) errors.push({ field, message: `must be at most ${maxLength} characters` });
}

/** CVL-462 row 23 (NV-14): a workspace key is far shorter; an unbounded one was kept, as sent, ahead of its lookup. */
export const WORKSPACE_KEY_MAX = 256;

/** CVL-986 (security probe, 23 Nov): an event key is a name; past 200 only the 2 MB body cap bounded it. The same cap as
 *  an event meaning's key (migration 0328). */
export const EVENT_KEY_MAX = 200;

/** Every property the SQL casts, and the cast (549-ingest-cast-props.test.ts finds new casts). */
export const CAST_PROPERTIES: Readonly<Record<string, 'int' | 'number' | 'boolean' | 'read-guarded'>> = {
  depth: 'int',
  lcp: 'number', fcp: 'number', ttfb: 'number', inp: 'number', cls: 'number',
  // Stored as sent on purpose (promoteRevenue, the golden corpus); every read casts it only
  // after jsonb_typeof(...) = 'number'.
  revenue: 'read-guarded',
  // CVL-474: a checkout's cart value, cast only after jsonb_typeof(...) = 'number' (apps/web/shop-journey-sql.mjs).
  value: 'read-guarded',
  // CVL-461 S5: the app's own fix_funnel event's page count. A site's own events may use the name for anything, so
  // it is stored as sent; its one read casts only 1 to 6 digits (packages/db/src/fix-funnel.ts).
  fixed: 'read-guarded',
  // CVL-498: the server's own bot score (recomputed above from the mask; a client's is dropped). Its one read, the
  // likely_bot backfill (packages/db/src/likely-bot-backfill.ts), casts it only after jsonb_typeof(...) = 'number'.
  _bs: 'read-guarded',
  // CVL-691: the browser's version, stored as sent. Its one read (packages/db/src/old-browser-bots.ts) casts only 1 to
  // 4 leading digits, so a longer one is no version, never a failed run.
  browser_version: 'read-guarded',
  viewport_h: 'number', status: 'number', max_scroll: 'number', long_task_ms: 'number',
  slowest_resource_ms: 'number', resource_count: 'number', resource_bytes: 'number', ms_since_accept: 'number',
  eligible: 'boolean', control: 'boolean',
};

/**
 * CVL-475: `status` is cast for these event keys only. Its one read (packages/db/src/behavior.ts) is a resource_error's
 * HTTP status, after jsonb_typeof = 'number'; another event's status is its own (crawl_finished says "done") and is
 * stored as sent. A static set: ingest is the hot path.
 */
export const STATUS_CAST_EVENTS: ReadonlySet<string> = new Set(['resource_error']);

/** Would `(properties->>k)::<kind>` succeed? int: a whole number Postgres int4 holds. */
function castable(v: unknown, kind: 'int' | 'number' | 'boolean' | 'read-guarded'): boolean {
  if (kind === 'read-guarded') return true;
  if (kind === 'boolean') return typeof v === 'boolean';
  if (kind === 'int') return (Number.isInteger(v) && Math.abs(v as number) <= 2_147_483_647) || (typeof v === 'string' && /^-?\d{1,9}$/.test(v));
  // Reads take these through float8 (percentile_cont, ::numeric::float8), so the magnitude is bounded
  // too: a 400-digit string casts to numeric and then overflows double precision.
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d{1,15}(\.\d{1,15})?$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) && (n === 0 || (Math.abs(n) >= 1e-9 && Math.abs(n) < 1e15));
}

/** properties.spot's coordinates, cast to float8 by the to-do crop (packages/db/src/element-crop.ts). */
export const SPOT_CAST_KEYS = ['px', 'py', 'vw'] as const;

/**
 * Boundary validation for POST /api/ingest. Returns either a typed body or a
 * per-field error list; rejected payloads are never written.
 */
export function validateIngestBody(
  body: unknown,
): { value: IngestBody; errors: [] } | { value: null; errors: FieldError[] } {
  if (!isPlainObject(body)) {
    return { value: null, errors: [{ field: 'body', message: 'must be a JSON object' }] };
  }
  const errors: FieldError[] = [];

  requireString(errors, body.event_key, 'event_key', EVENT_KEY_MAX);
  requireString(errors, body.workspace_key, 'workspace_key', WORKSPACE_KEY_MAX);

  // email is optional; when present it must be a string containing '@'.
  // Normalized to trim().toLowerCase() so storage, lookup, and the
  // email:<email> placeholder all use one canonical form — the unique index
  // is case-sensitive, so unnormalized emails would split identities.
  let hasEmail = false;
  let canonicalEmail: string | null = null;
  if (body.email !== undefined && body.email !== null) {
    if (typeof body.email !== 'string') {
      errors.push({ field: 'email', message: 'must be a string' });
    } else {
      const normalized = body.email.trim().toLowerCase();
      if (!normalized.includes('@') || hasControlChars(normalized)) {
        errors.push({ field: 'email', message: 'must be a valid email address' });
      } else {
        hasEmail = true;
        canonicalEmail = normalized;
      }
    }
  }

  // S8: external_id — optional non-email identity, trimmed, 1-255 chars.
  let externalId: string | null = null;
  if (body.external_id !== undefined && body.external_id !== null) {
    if (typeof body.external_id !== 'string' || body.external_id.trim().length === 0 || body.external_id.trim().length > 255 || hasControlChars(body.external_id)) {
      errors.push({ field: 'external_id', message: 'must be a non-empty string (max 255 chars)' });
    } else {
      externalId = body.external_id.trim();
    }
  }

  // S8: traits — optional plain object (caps applied at the route).
  let traits: Record<string, unknown> | null = null;
  if (body.traits !== undefined && body.traits !== null) {
    if (!isPlainObject(body.traits)) {
      errors.push({ field: 'traits', message: 'must be a JSON object' });
    } else if (hasControlCharsDeep(body.traits)) {
      errors.push({ field: 'traits', message: CONTROL_MESSAGE });
    } else {
      traits = body.traits;
    }
  }

  // visitor_id is required UNLESS a valid email or external_id identifies
  // the visitor.
  if (body.visitor_id === undefined || body.visitor_id === null) {
    if (!hasEmail && externalId === null) {
      errors.push({ field: 'visitor_id', message: 'required unless email or external_id is provided' });
    }
  } else {
    requireString(errors, body.visitor_id, 'visitor_id');
  }

  if (typeof body.occurred_at !== 'string' || !ISO8601_RE.test(body.occurred_at) || Number.isNaN(Date.parse(body.occurred_at))) {
    errors.push({ field: 'occurred_at', message: 'must be an ISO8601 timestamp string' });
  }

  if (!isPlainObject(body.properties)) {
    errors.push({ field: 'properties', message: 'must be a JSON object' });
  } else {
    // S5 caps — reject before anything is written or enriched.
    if (Object.keys(body.properties).length > PROPERTIES_MAX_KEYS) {
      errors.push({ field: 'properties', message: `must have at most ${PROPERTIES_MAX_KEYS} top-level keys` });
    } else if (JSON.stringify(body.properties).length > PROPERTIES_MAX_BYTES) {
      errors.push({ field: 'properties', message: `must serialize to at most ${PROPERTIES_MAX_BYTES} bytes (16 KB)` });
    } else if (hasControlCharsDeep(body.properties)) {
      // Walked, not stringified: JSON.stringify escapes control characters
      // into harmless text, so a scan of the serialized form finds nothing
      // while jsonb still refuses the value (M4).
      errors.push({ field: 'properties', message: CONTROL_MESSAGE });
    }
  }

  if (typeof body.event_id !== 'string' || !UUID_RE.test(body.event_id)) {
    errors.push({ field: 'event_id', message: 'must be a UUID string' });
  }

  if (errors.length > 0) return { value: null, errors };

  // CVL-336 A3 — exception frames are normalized AT THE BOUNDARY so the JS
  // fingerprint (template-literal rendering) and the SQL regroup (`->>` text
  // rendering) read byte-identical values. Without this, a JSON `line: 5.0`
  // renders "5" in JS and "5.0" in SQL, and the read-time fingerprint stops
  // matching the stored group — the exact silent divergence the shared
  // issueCulprit contract forbids. Best-effort: a malformed frames array is
  // left as-is (the readers are already total over arbitrary jsonb).
  //
  // `in_app` is coerced STRICTLY (Errors room §14): only a literal `true` is
  // evidence that a frame is the site's own code. `"yes"` stored as-is crashed
  // a `::bool` cast on read, and reading it as truthy would file a stranger's
  // payload under "your code".
  try {
    const props = body.properties as Record<string, unknown> | undefined;
    const exc = props?.exception as Record<string, unknown> | undefined;
    if (exc && Array.isArray(exc.frames)) {
      exc.frames = (exc.frames as Array<Record<string, unknown>>).map((f) =>
        f && typeof f === 'object'
          ? {
              ...f,
              ...(f.fn !== undefined ? { fn: String(f.fn) } : {}),
              ...(f.file !== undefined ? { file: String(f.file) } : {}),
              ...(f.line !== undefined
                ? { line: Number.isFinite(Number(f.line)) ? Math.trunc(Number(f.line)) : 0 }
                : {}),
              in_app: f.in_app === true,
            }
          : f,
      );
    }
  } catch {
    /* leave properties untouched */
  }

  // CVL-400 (CF-03): the rollup writer and the read SQL cast these properties. One value of the
  // wrong shape ("x" for depth) threw on every retry of the rollup slice and froze the site's
  // reports. A value that would not cast is DROPPED, like a bad device mark: the event still counts.
  try {
    const props = body.properties as Record<string, unknown>;
    for (const [key, kind] of Object.entries(CAST_PROPERTIES)) {
      if (Object.hasOwn(props, key) && !castable(props[key], kind) && (key !== 'status' || STATUS_CAST_EVENTS.has(body.event_key as string))) delete props[key];
    }
    const spot = props.spot;
    if (spot && typeof spot === 'object' && !Array.isArray(spot)) {
      for (const key of SPOT_CAST_KEYS) {
        if (Object.hasOwn(spot, key) && !castable((spot as Record<string, unknown>)[key], 'number')) delete (spot as Record<string, unknown>)[key];
      }
    }
  } catch {
    /* leave properties untouched */
  }

  // Errors room Task 5 (§9.4): the device mark rides top-level, like identity — never inside
  // properties, which are stored. Its shape is the only check here (the route verifies the
  // signature); a mark that does not fit is DROPPED, never a 400: it can only ever take the owner
  // out of the counts, so a bad one costs the mark and not the event.
  const deviceMark =
    typeof body.device_mark === 'string' && DEVICE_MARK_RE.test(body.device_mark) ? body.device_mark : null;

  // Normalize: visitor_id null when identified by email only; email kept
  // top-level (never inside properties).
  return {
    value: {
      event_key: body.event_key as string,
      visitor_id: (body.visitor_id as string | undefined) ?? null,
      workspace_key: body.workspace_key as string,
      occurred_at: body.occurred_at as string,
      properties: body.properties as Record<string, unknown>,
      event_id: body.event_id as string,
      ...(canonicalEmail !== null ? { email: canonicalEmail } : {}),
      ...(externalId !== null ? { external_id: externalId } : {}),
      ...(traits !== null ? { traits } : {}),
      ...(deviceMark !== null ? { device_mark: deviceMark } : {}),
    },
    errors: [],
  };
}

/**
 * A SESSION ID IS THE ID, NOT THE COOKIE (MVP launch S6). The tag's session
 * cookie holds `<sid>.<last>.<mint>` (two parts in older tags); a sender that
 * read the cookie and posted its whole value would otherwise open a second
 * session beside the one the tag opened. Only that exact shape is touched —
 * anything else is returned as sent. See tests/432-ingest-session-id.test.ts.
 */
const SESSION_COOKIE_VALUE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.\d+){1,2}$/i;

export function bareSessionId(sent: string): string {
  return SESSION_COOKIE_VALUE.exec(sent)?.[1] ?? sent;
}
