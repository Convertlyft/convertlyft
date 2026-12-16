/**
 * The findings an expectation can change (EXPECTED_NOINDEX.issues in apps/web/seo-audit-issue-types.mjs; a test holds
 * them equal). Its own module, importing nothing: the white-label report bundle (report-page.js) reads it, and
 * issue-page-types.js pulls the room's owner words, which carry our marks (seo-white-label-build.test.ts).
 */
export const EXPECTABLE_ISSUES = Object.freeze(['blocked-by-directive', 'meta-robots-none']);
