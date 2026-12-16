const ISO8601_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * Shared from/to parsing for the analytics routes. Returns canonical UTC ISO
 * (occurred_at is stored canonically and compared as strings), or null when
 * the param is absent.
 */
export function parseWindowParam(
  value: string | null,
): { ok: true; iso: string | null } | { ok: false } {
  if (value === null || value === '') return { ok: true, iso: null };
  if (!ISO8601_RE.test(value) || Number.isNaN(Date.parse(value))) return { ok: false };
  return { ok: true, iso: new Date(value).toISOString() };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Agent Surface S12 — a plain YYYY-MM-DD is the whole UTC day, the same rule
 * the MCP door applies (`lib/mcp/door-shape.ts` checkArguments): `from` is its
 * first instant, `to` its last. A day that is not on the calendar (2026-09-31)
 * is passed through unchanged, so the timestamp check refuses it.
 */
function wholeDay(value: string | null, edge: 'start' | 'end'): string | null {
  if (value === null || !DAY_RE.test(value)) return value;
  const t = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== value) return value;
  return edge === 'start' ? `${value}T00:00:00.000Z` : `${value}T23:59:59.999Z`;
}

export type ParsedWindow =
  | { ok: true; from: string | null; to: string }
  | { ok: false; error: string };

/**
 * Full window parsing for the analytics routes: `from` optional (null = all
 * time), `to` optional (defaults to now). Garbage in either is a 400, and so
 * is a window that runs backwards — it used to answer all zeros, silently.
 */
export function parseWindow(fromRaw: string | null, toRaw: string | null): ParsedWindow {
  const from = parseWindowParam(wholeDay(fromRaw, 'start'));
  if (!from.ok) return { ok: false, error: 'from must be an ISO8601 timestamp or a date like 2026-08-01' };
  const toEffective = toRaw === null || toRaw === '' ? new Date().toISOString() : wholeDay(toRaw, 'end');
  const to = parseWindowParam(toEffective);
  if (!to.ok) return { ok: false, error: 'to must be an ISO8601 timestamp or a date like 2026-08-01' };
  if (from.iso !== null && from.iso > to.iso!) {
    return { ok: false, error: `the window runs backwards: from ${from.iso} is after to ${to.iso}.` };
  }
  return { ok: true, from: from.iso, to: to.iso! };
}
