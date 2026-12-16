/**
 * ONE PAGE OF A LIST, SAID AS ONE (backlog 1, 7, 115).
 *
 * Every list a tool hands back whole was a size risk: 46 competitors, 200 site
 * pages (~22k tokens), an audit's every page. A list is now `limit` rows from
 * `cursor`, with `truncated` saying more exist and `next_cursor` the handle for
 * them. The cursor is the room's own (base64url of an offset,
 * `apps/web/seo-room-reads.mjs` decodeCursor), so one handle works on both.
 *
 * `next_cursor`, not `next`: the door appends its own `next` hints to every
 * answer, and a cursor under that key is overwritten.
 */
export const encodeCursor = (offset: number): string => Buffer.from(String(offset)).toString('base64url');

export function decodeCursor(c: unknown): number {
  if (typeof c !== 'string' || c === '') return 0;
  const n = Number(Buffer.from(c, 'base64url').toString());
  return Number.isInteger(n) && n >= 0 && n < 1_000_000 ? n : 0;
}

/** A positive whole `limit` within [1, max], or the default. */
export function readLimit(value: unknown, fallback: number, max: number): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(1, Math.min(Math.trunc(n), max)) : fallback;
}

export interface Slice<T> { rows: T[]; total: number; truncated: boolean; next_cursor: string | null }

/** `limit` rows of `all` from the cursor's offset. */
export function slice<T>(all: readonly T[], args: Record<string, unknown>, fallback: number, max: number): Slice<T> {
  const limit = readLimit(args.limit, fallback, max);
  const offset = decodeCursor(args.cursor);
  const rows = all.slice(offset, offset + limit);
  const more = offset + rows.length < all.length;
  return { rows, total: all.length, truncated: more, next_cursor: more ? encodeCursor(offset + rows.length) : null };
}

/**
 * CVL-900: the longest page, of at most `max` rows, whose answer is within `budget`. `size(n)` is the answer's size with
 * its first n rows and grows with n. Never under one row: an answer that is over with a single row is the door's to
 * refuse whole, as it always has.
 */
export function fitPage(max: number, size: (n: number) => number, budget: number): number {
  if (max <= 1 || size(max) <= budget) return max;
  let lo = 1;
  let hi = max - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (size(mid) <= budget) lo = mid; else hi = mid - 1;
  }
  return lo;
}

