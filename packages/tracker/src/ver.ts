/**
 * T3 (SPEED-SCALE-BUILD, tracking tag) — content-hashed URLs for the files the tag loads.
 *
 * `packages/tracker/build-tag.mjs` defines `__CVL_V__` per artifact as `{ '/rec.js': '<hash>', … }`,
 * holding only the files that artifact loads, so a URL changes exactly when the file's bytes do.
 * `staging/vercel.json` sends `immutable` only for that exact hash (`scripts/tests/tag-versions.test.ts`).
 * A build without the define (tests, ad-hoc esbuild) hits the ReferenceError and gets the plain URL.
 */
declare const __CVL_V__: Record<string, string>;

export function ver(file: string): string {
  try {
    const v = __CVL_V__[file];
    return v ? '?v=' + v : '';
  } catch {
    return '';
  }
}
