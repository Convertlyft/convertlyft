/**
 * CVL-388 S20-3 / QA-046 — how an error is named outside its own page, in ONE place: the Errors room's rows,
 * What to do's to-do titles (S9-4, Pane 3: errorWhere) and the Monday report all say where an error happens the
 * same way.
 *
 * Pure: no imports, so the browser bundle can use it.
 *
 *   errorPlace: "in theme.min.js" (the file of its top frame on the site, build hash and minified function
 *   dropped, as error-join.ts reads it), else "on /checkouts/cn/abc" (the page it happened on most), else null.
 */

/** Longer than this is not said whole (a to-do title, a row): null instead. */
export const WHERE_MAX = 40;

/** The file of a culprit ("fn (/a/b/theme.min.js?v=1)" → "theme.min.js"), build hash blanked; null when none or too long. */
export function errorWhere(culprit: string | null | undefined): string | null {
  const key = joinKey(culprit ?? null);
  if (!key) return null;
  const file = key.split(/[?#]/)[0]!.split('/').filter(Boolean).pop();
  return file && file.length <= WHERE_MAX ? file : null;
}

export function errorPlace(it: { culprit?: string | null; page?: string | null }): string | null {
  const file = errorWhere(it.culprit);
  if (file) return `in ${file}`;
  return it.page ? `on ${it.page}` : null;
}

/** The file inside "fn (file)", with build hashes (16+ letters and digits, at least one digit) blanked. */
export function joinKey(culprit: string | null): string | null {
  const file = /\(([^()]+)\)\s*$/.exec(culprit ?? '')?.[1]?.trim();
  if (!file) return null;
  return file.replace(/[0-9a-z]{16,}/gi, (t) => (/\d/.test(t) ? '*' : t));
}
