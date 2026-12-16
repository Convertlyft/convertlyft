/**
 * Where an invite link points (CVL-25 / H2). One definition, so the owner's
 * copy button, the signup page and the sign-in page cannot disagree about
 * which parameter carries the token.
 *
 * It lives HERE rather than in packages/db because both auth pages are client
 * components: importing `@convertlyft/db` from one would drag `migrate.ts` and
 * its `node:fs` into the browser bundle and fail `next build`. Nothing in this
 * file touches Node, so it is safe on both sides of that line.
 */

export const INVITE_TOKEN_PARAM = 'invite';

/** The path an owner sends to the person they invited. Relative on purpose:
 *  the origin belongs to whatever host served the page, not to a constant in
 *  the server — a preview deployment hands out a preview link. */
export function invitePath(token: string): string {
  return `/signup?${INVITE_TOKEN_PARAM}=${encodeURIComponent(token)}`;
}
