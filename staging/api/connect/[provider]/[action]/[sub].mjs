export { default, setConnectDelegateForTesting } from '../../[provider].mjs';

/**
 * THREE-SEGMENT `/connect/**`, delegated to the vendored connect-server.
 *
 * WHY IT EXISTS — the same measurement that produced `[action].mjs`, one segment
 * deeper. `connect/[provider].mjs` matches exactly ONE segment and
 * `[provider]/[action].mjs` exactly TWO (the platform rule measured in
 * `_lib/archive-router.mjs`), and the `/connect/:path*` rewrite cannot cover the
 * rest because a rewrite to a GENERATED file is silently dropped. So every
 * three-segment connect path 404'd while one- and two-segment paths answered.
 *
 * MEASURED against the local Gen 2 harness on 2026-08-29, signed in as the
 * workspace owner:
 *
 *   /connect/billing                  200  (1 segment)
 *   /connect/billing/ledger           200  (2 segments)
 *   /connect/install/detect           200  (2 segments)
 *   /connect/destinations             200  (1 segment)
 *   /connect/destinations/slack/start 404  {"error":"no such function"}
 *
 * What that 404 costs: `destination-routes.ts` serves the whole Slack connect
 * flow from `/connect/destinations/slack/start` and
 * `/connect/destinations/slack/channels`, so the Destinations room could list
 * and test destinations but could never ADD a Slack one — the card would offer
 * a button that answered "no such function".
 *
 * IT IS A RE-EXPORT, NOT A COPY, for the reason `[action].mjs` states at
 * length: `[provider].mjs` already carries the whole door — session, workspace
 * check, same-origin, and the `/connect/local-token` and `/auth/*` refusals —
 * and `upstreamUrl()` already strips the `/api/connect` mount from a path of
 * ANY depth. A second copy of that logic is a second answer to "who may read
 * this", and the two would drift. Sharing the module also shares
 * `setConnectDelegateForTesting`, so the wrapper tests exercise one delegate
 * seam rather than three.
 *
 * IT IS HAND-WRITTEN AND COMMITTED, which is what keeps the generator off it:
 * `planGeneration` skips any archived route already claimed by a native file,
 * and the cleaner only deletes what the previous build's manifest recorded.
 */
