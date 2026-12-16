/**
 * PRODUCT SWITCHES — whole features the owner has turned off without deleting them.
 *
 * GITHUB_CONNECTOR (owner ruling 2026-10-14: "we don't have draft pull requests — remove GitHub as
 * an option from the connector"). Off: no surface offers to connect GitHub, open a draft pull
 * request, or hand out the "Change the website's code" right. The code behind it stays dormant —
 * routes answer 404, tables and stored rows (connections, rights) are untouched — so turning this
 * back to `true` is the whole of bringing it back. Signing in WITH a GitHub account is a separate
 * door (auth) and is not affected.
 *
 * Guarded by apps/web/tests/no-github-surface.test.ts.
 */
export const GITHUB_CONNECTOR = false;
