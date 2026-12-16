// APPEND NEW EXPORTS AT THE TAIL. Never insert alphabetically, never reorder,
// never convert to named re-exports. Sixteen tickets touch this file and it is
// the most contended on the board; an insert in the middle conflicts with every
// branch in flight, while a tail append merges clean against all of them.
export * from './text-guards';
export * from './keys';
export * from './schema';
export * from './stage-rules';
export * from './mappings';
export * from './onboarding';
export * from './ua-denylist';
export * from './bot-signals';
export * from './adreview-ip';
export * from './ingest-caps';
export * from './driver';
export * from './migrate';
export * from './db';
export * from './analytics';
export * from './reports';
export * from './behavior';
export * from './heatmap';
export * from './errors';
export * from './vitals';
export * from './digest';
export * from './digest-detectors';
export * from './digest-store';
export * from './digest-email-store';
export * from './digest-action';
// The alerts feature (owner spec "setting of alerts"). The model, the pure
// lifecycle, the evaluator, the suggester and the store — everything the write
// path in connect-server needs to enable, dismiss and snooze a rule.
//
// The EMAIL modules (digest-email-send / -render / -copy / -provider,
// digest-unsubscribe) are deliberately NOT re-exported here: they reach for
// node:crypto and Resend, and `scripts/digest-cron.ts` imports them by direct
// path exactly as it imports `driver`. Keeping them off the package root means
// nothing that pulls in @convertlyft/db drags a mail client with it.
export * from './alerts';
export * from './alert-state';
export * from './alert-evaluate';
export * from './alert-suggest';
export * from './alert-store';
export * from './alert-copy';
export * from './change-markers';
export * from './verdict';
export * from './board';
export * from './connections';
export * from './operator-runs';
export * from './operator-worker';
export * from './operator-budget';
export * from './daily-limit';
export * from './operator-routing';
export * from './operator-pipeline';
export * from './proposals';
export * from './proposal-producers';
export * from './fix-ledger';
export * from './events-store';
export * from './sessions-issues';
export * from './channel-rules';
export * from './attribution';
export * from './session-relabel';
export * from './sessions-search';
export * from './session-timeline';
export * from './heatmap-points';
export * from './conversion-postbacks';
export * from './replay';
export * from './replay-sweep';
export * from './rec-pack';
export * from './seo';
export * from './seo-rank';
// SEO wave 2, P3 — a schedule per market, and the batch days that buy it.
export * from './seo-rank-schedule';
// S20. `seo-cycle` re-exports `capState`/`seoCaps` from `plans`, which is also
// exported below — a named re-export rather than `export *` so the two do not
// collide here.
export {
  LANE_CADENCE,
  SEO_CAP_KINDS,
  SEO_LANES,
  SeoCapError,
  capRefusal,
  draftSeoFixes,
  draftableItems,
  dueLanes,
  laneDue,
  settledIdentities,
  type Cadence,
  type CapRefusal,
  type CycleDraftResult,
  type CycleFixItem,
  type HoldReason,
  type SeoCapKind,
  type SeoLane,
} from './seo-cycle';
// S20 — the caller the cadence never had. `laneDue(lane, null, now)` said a
// new workspace's lanes were due; nothing asked.
export { FIRST_RUN_LANES, carryFirstRunForward, startFirstRuns } from './seo-first-run';
export * from './digest-seo';
export * from './seo-ai-policy';
export * from './seo-rank-intents';
export * from './seo-rank-intent-writes';
export * from './seo-competitors';
export * from './visitors';
export * from './seed';
export * from './stages';
// The workspace's funnels: the seeded stage model AND the owner's named step
// funnels, in one list (0115). `funnel-suggest` composes suggested step
// funnels out of autoconfig's clustering — see both files' headers.
export * from './funnels';
export * from './funnel-main';
export * from './funnel-suggest';
export * from './invites';
export * from './members';
export * from './workspace-people';
export { claimInvite, inviteToWorkspace, lookupInvite, type InviteCard } from './team';
export * from './public-tokens';
export * from './waitlist';
export * from './listener';
export * from './redact-contact-hrefs';
export * from './api-tokens';
export { TOKEN_EXPIRED_MESSAGE, TOKEN_RENEW_URL } from './token-expiry';
export * from './quota-ceilings';
export * from './quota';
export * from './account-session';
export * from './api-audit';
export * from './ai-app-calls';
export * from './seed-demo';
export * from './device-codes';
export * from './receipts';
export * from './seo-backlinks';
export * from './autoconfig';
export * from './agent-memory';
export * from './seo-link-gap';
// The insight engine (CVL insight matrix): stages 1-6 are pure and safe to
// import anywhere, including the browser bundle; stage 7/8 need a driver.
export * from './insight/types';
export * from './insight/math';
export * from './insight/signals';
export * from './insight/rules';
export * from './insight/engine';
export * from './insight/store';
export * from './insight/external';
export * from './mautic';
export * from './mautic-sync';
// Open signup (DESIGN.md 7.3 / D5, D21). The TEMPLATE and the PROVIDER are
// deliberately NOT re-exported, for the same reason the digest's email modules
// are not: nothing that pulls in @convertlyft/db should drag a mail client with
// it. Route handlers import those two by direct path.
export * from './workspace-timezone';
export * from './email-verification';
export * from './workspace-provision';
// S34 — the signup stitch: the tag's two identity cookies, read by shape only,
// and the two writes both sign-in doors make (signup_attributions,
// internal_visitors; migration 0186).
export * from './signup-stitch';
// CVL-567: the free scan email's single-use link to a free account (migration 0540).
export * from './scan-account-link';
// Owner decision 2026-10-11: a customer's first real event is the dogfood
// funnel's Loyalty (`tag_installed`, secret key), like the sign-up's Purchase.
export * from './tag-installed';
// The credit ledger (D4, DESIGN.md §9). `plans` is a LEAF WITH NO IMPORTS —
// the tier table and the prices are safe to reach from either side, the same
// rule `quota-ceilings` keeps. `credit-ledger` needs a driver.
export * from './plans';
export * from './workspace-plan';
export * from './credit-ledger';
// Admin A2 (0254): admin credit grant / clawback with dry run, and the per-grant buckets.
export * from './credit-admin';
// 0255 - admin A3: promo codes, plan overrides (comp, trial), the effective plan.
export * from './promo';
export * from './promo-admin';
export * from './plan-overrides';
// The Errors room's one classifier (docs/design/errors-room-2026-09-25.md §4). A pure leaf: it
// imports only its two dated list files, which import nothing — no driver, no pg.
export * from './error-owner';
// The Errors room's fix brief (docs/design/errors-room-2026-09-25.md §10, Task 14). Pure leaves:
// no driver, no pg, no model call.
export * from './scrub-text';
export * from './fix-brief';
// The Errors room's grouping v2 (docs/design/errors-room-2026-09-25.md §5.2, §6, Task 3). A pure
// leaf: it imports only error-owner.ts's public helpers and its two dated list files.
export * from './error-fingerprint';
// The Errors room's "Stacks with source" (docs/design/errors-room-2026-09-25.md §14, Task 17),
// moved out of `.archive/web/lib/symbolicate.ts`. A pure leaf: no driver, no pg, no network of its
// own — `source-map-fetch.ts` takes `fetch`/`lookup` as injected dependencies for the same reason.
export * from './symbolicate';
export * from './source-map-fetch';
// The Errors room's ingest v2 (docs/design/errors-room-2026-09-25.md §4, §5.1, §6, Task 4): facts,
// prepare and rule matching are pure; the context read and the issue upsert take a driver.
export * from './error-ingest';
// The Errors room's backfill (docs/design/errors-room-2026-09-25.md §4.7, §9.5, Task 6): the classifier
// re-run over every stored error event, driven by scripts/errors-backfill.ts.
export * from './error-backfill';
// The Errors room's lifecycle (docs/design/errors-room-2026-09-25.md §7.1–7.2, Task 9): Sentry's escalation
// arithmetic is a pure leaf; the 5-minute sweep and the weekly forecast take a driver.
export * from './error-lifecycle';
export * from './error-lifecycle-store';
// The Errors room's triage writes (docs/design/errors-room-2026-09-25.md §9.3, §4.3, §4.6, §6, §7.4,
// Task 8): set aside/bring back, "whose code is this", owner rules, merge/unmerge, the fix marker
// button and similar-issue suggestions.
export * from './error-triage';
// The Errors room's own visits (docs/design/errors-room-2026-09-25.md §9.4, Q10, Task 5): "Mark this
// device as mine" (a driver-taking store over device_marks) and the preview-host predicate (a pure
// leaf) that live ingest and the backfill share.
export * from './device-marks';
export * from './preview-host';
// The Errors room's "stayed fixed" verdict (docs/design/errors-room-2026-09-25.md §7.3–7.4, Task 10): the
// close is a pure leaf; the baseline, the readings and the sweep's closes take a driver. The leaf is named,
// not `export *` — `insight/types` already exports a `Verdict`, so this one is `FixVerdict` here.
export {
  BASELINE_DAYS, MERGE_GRACE_HOURS, STAYED_FIXED_EXPECTED, VERDICT_WORDS, baselineUnit, fixVerdict, readBaseline,
  type FixBaseline, type FixVerdictInput, type Verdict as FixVerdict,
} from './error-verdict';
export * from './error-verdict-store';
export * from './metering-coverage';
export * from './usage-counters';
export * from './mfa';
export * from './ingest-origin';
export * from './owner-words';
export * from './form-kind';
export * from './page-types/tag-forms';
export * from './datacenter-ip';
export * from './google-ip';
export * from './result-counting';
