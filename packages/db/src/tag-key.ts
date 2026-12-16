/**
 * CVL-500: WHAT COUNTS AS A REAL TAG KEY — one rule for every reader that says "another site's key".
 *
 * A workspace's public key is `pk_` and 32 lower-case hex characters (the shape shopify-pixel.ts and diff-guard.ts
 * already pin). The homepage reader (install-detect.ts findTag) reads any run of word characters after
 * `data-workspace-key=`, and answers key null when it found the tracker's address but no attribute. Only a key of
 * the real shape that differs from this workspace's proves the tag is another site's; anything else — no key, a
 * key cut short, a malformed one — says nothing about whose it is.
 */
export const TAG_KEY_RE = /^pk_[0-9a-f]{32}$/;

/** True for a key of the real shape; false for null, a cut-short or malformed key, or anything not a string. */
export const isRealTagKey = (key: unknown): key is string => typeof key === 'string' && TAG_KEY_RE.test(key);
