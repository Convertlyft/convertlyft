/**
 * `limit` / `cursor` / `truncated` for the behaviour lists (MCP/API backlog
 * 2026-10-10, item 7). These reads used to cut to a fixed few rows and say so
 * only in a count ("8 of 22 shown"), with no way to ask for the rest. Now every
 * list carries `truncated`, and when it is true `next_cursor` is the argument
 * that returns the next rows of the SAME ordering.
 *
 * The cursor is the offset as a string. It is opaque on purpose — send it back
 * as given — and it is only meaningful with the same window and filters.
 */

export class BadCursor extends Error {}

export interface Page<T> {
  rows: T[];
  /** Rows the read found before paging. */
  total: number;
  /** More rows follow this page. */
  truncated: boolean;
  /** Pass as `cursor` for the next page; null on the last one. */
  next_cursor: string | null;
}

/** The offset a cursor names. Throws BadCursor on anything but a non-negative integer string. */
export function readCursor(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 0;
  if (typeof raw !== 'string' || !/^\d{1,7}$/.test(raw)) throw new BadCursor('cursor');
  return Number(raw);
}

/** A bounded page size: never above `ceiling`, never below 1. */
export function pageSize(raw: unknown, fallback: number, ceiling: number): number {
  const asked = typeof raw === 'number' && Number.isFinite(raw) ? Math.trunc(raw) : fallback;
  return Math.max(1, Math.min(asked, ceiling));
}

/** One page of an already-ordered list. */
export function paginate<T>(all: readonly T[], args: Record<string, unknown>, fallback: number, ceiling: number): Page<T> {
  const offset = readCursor(args.cursor);
  const size = pageSize(args.limit, fallback, ceiling);
  const rows = all.slice(offset, offset + size);
  const end = offset + rows.length;
  const truncated = end < all.length;
  return { rows, total: all.length, truncated, next_cursor: truncated ? String(end) : null };
}

