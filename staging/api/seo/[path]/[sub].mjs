/**
 * THE SEO SERVICE, TWO SEGMENTS DEEP.
 *
 * `[[...path]].mjs` matches ONE segment on this platform — measured 2026-08-23
 * (`scripts/archive-routes.mjs`, "nativeRoutePattern") and measured again
 * 2026-09-02 on production: `/api/seo/audit` reached the wrapper and
 * `/api/seo/crawl/stream` answered the platform's own 404 before any code of
 * ours ran. The crawl stream is the first two-segment SEO route, so this is
 * the file the platform needs to see — beside `[path].mjs`, the one-segment
 * wrapper, which was `[[...path]].mjs` until the platform refused to deploy
 * the two together ("conflicting paths or names", 2026-09-02). Same shape as
 * `connect/[provider].mjs` + `connect/[provider]/[action].mjs`. Same handler,
 * same gates: the session, the workspace door, the same-origin check on
 * writes — nothing here is a second door.
 */
export { default, setSeoDelegateForTesting } from '../[path].mjs';
