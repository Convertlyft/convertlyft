export { default, setConnectDelegateForTesting } from '../[provider].mjs';

/**
 * TWO-SEGMENT `/connect/**`, delegated to the vendored connect-server.
 *
 * WHY IT EXISTS. `connect/[provider].mjs` matches exactly ONE segment (the
 * platform rule measured in `_lib/archive-router.mjs`), and the `/connect/:path*`
 * rewrite cannot cover the rest because a rewrite to a GENERATED file is
 * silently dropped. So every two-segment connect path 404'd on the live site
 * while every one-segment path answered — measured on production 2026-08-24:
 *
 *   /connect/channels        401  (1 segment, reached [provider].mjs)
 *   /connect/board           401  (1 segment)
 *   /connect/github/install  404  (2 segments)
 *   /connect/github/scan     404
 *   /connect/board/status    404
 *   /connect/heatmap/request 404
 *
 * What the owner saw: GSC, GMB, GitHub and GitLab gone from the Connections
 * page. The dashboard reads those cards from `/connect/google_search_console/data`,
 * `/connect/google_business_profile/data` and `/connect/github/*` — all two
 * segments, all 404, and a card with no data simply does not render.
 *
 * IT DELEGATES TO THE VENDORED CONNECT-SERVER, NOT THE ARCHIVED ROUTES. The
 * archived `app/api/connect/**` handlers are an older copy; `apps/connect-server`
 * is the current CVL-317 implementation and owns the vault, the role gate, the
 * board, alerts, funnels, insights and heatmap requests. Because this file
 * claims these URLs as a native override, the generator writes no archived twin
 * underneath it — which is the point, not a side effect.
 *
 * IT IS A RE-EXPORT, NOT A COPY. `[provider].mjs` already carries the whole
 * door — session, workspace check, same-origin, and the `/connect/local-token`
 * and `/auth/*` refusals. It injects NO credential: the delegate resolves the
 * caller's role itself (`docs/DESIGN.md` §7.2). Its `upstreamUrl()`
 * already strips the `/api/connect` mount from a path of ANY depth. It also
 * already special-cases `/connect/github/webhook` and `/connect/github/callback`,
 * two-segment paths it could never actually reach until this file existed. A
 * second copy of that logic is a second answer to "who may read this", and the
 * two would drift. Sharing the module also shares `setConnectDelegateForTesting`,
 * so `staging/tests/wrappers.test.mjs` exercises one delegate seam, not two.
 *
 * DEPTH IS 2 AND ONLY 2, MEASURED. Nothing in `apps/web/src` calls a
 * three-segment `/connect/**` path (17 distinct paths, max depth 2), and
 * nothing in `apps/connect-server` serves one (30 route literals, max depth 2).
 * `scripts/tests/420-vercel-rewrite-destinations.test.ts` derives the dashboard's
 * call list from source, so a future lane adding `/connect/x/y/z` fails there
 * instead of 404ing in production.
 */
