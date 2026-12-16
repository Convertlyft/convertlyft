// Cursor paging and sort as URL state (the server's cursor is a base64url offset).
export const PAGE_SIZE = 50;

export function offsetOf(cursor) {
  if (!cursor) return 0;
  try {
    const n = Number(atob(String(cursor).replace(/-/g, '+').replace(/_/g, '/')));
    return Number.isInteger(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function cursorFor(offset) {
  if (offset <= 0) return undefined;
  return btoa(String(offset)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The cursor `step` pages away from this one (−1 = previous). */
export function cursorAt(cursor, step) {
  return cursorFor(offsetOf(cursor) + step * PAGE_SIZE);
}

/** Footer props for a page of rows. */
export function pageOf(cursor, shown, next) {
  const offset = offsetOf(cursor);
  return { offset, shown, hasPrev: offset > 0, hasNext: Boolean(next) };
}

/** `sort=volume` → { key: 'volume', dir: 'desc' } (the server's default direction per key). */
export function sortParam(value, fallback) {
  const key = String(value || fallback).split(':')[0];
  return { key, dir: key === 'position' || key === 'keyword' || key === 'difficulty' ? 'asc' : 'desc' };
}
