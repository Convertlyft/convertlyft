import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

/**
 * The two workspace keys, and the one asymmetry between them (CVL-25 / H3).
 *
 * The PUBLIC key is not a secret. It ships inside the tracker snippet in every
 * customer's page source, it can only write events, and the dashboard has to
 * render it — so it is stored as issued.
 *
 * The SECRET key is a full-tenant credential: every report, the live event
 * stream, revenue, identified visitors. It is therefore stored as
 * `sk_` + sha256(key), the same way a password is: the prefix stays plaintext
 * so the column remains self-describing and the lookup can tell the two key
 * shapes apart, and the digest is what the row actually holds. A read of the
 * `workspaces` table no longer hands anybody a working credential.
 *
 * The plaintext exists in exactly two places and both are momentary: the 201
 * body of POST /api/workspaces, and the 200 body of the rotation route. There
 * is no third, and no way to recover one — which is why rotation exists.
 */

export const PUBLIC_KEY_PREFIX = 'pk_';
export const SECRET_KEY_PREFIX = 'sk_';

/** Mint a fresh key of either kind. */
export function newKey(prefix: typeof PUBLIC_KEY_PREFIX | typeof SECRET_KEY_PREFIX): string {
  return prefix + randomUUID().replaceAll('-', '');
}

/** What the `secret_key` column holds for a given plaintext key. */
export function hashSecretKey(key: string): string {
  return SECRET_KEY_PREFIX + createHash('sha256').update(key, 'utf8').digest('hex');
}

/** Does this string have the shape of a secret key a caller would present?
 *  (The stored digest form has the same prefix and is deliberately NOT
 *  accepted as a key — hashing it again does not match anything.) */
export function looksLikeSecretKey(key: string): boolean {
  return key.startsWith(SECRET_KEY_PREFIX);
}

/** Constant-time comparison of two stored-form digests. The digest is not the
 *  secret, but comparing it in constant time costs nothing and keeps the
 *  verification honest if the storage form ever changes. */
export function secretKeyMatches(storedForm: string, presentedForm: string): boolean {
  const stored = Buffer.from(storedForm, 'utf8');
  const presented = Buffer.from(presentedForm, 'utf8');
  return stored.length === presented.length && timingSafeEqual(stored, presented);
}
