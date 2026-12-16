// CVL-388: the epic's rollup rule changes (S6 country split, S5 likely bots out, S5 dead swipes as stuck clicks)
// apply only once CVL_ROLLUP_V388=1 is set — on the Railway rollup writer and rollup-parity services and on Vercel
// prod, in one off-peak step — so they cost one rebuild. Off, every statement is the old one. Rollback: unset it.
export const ROLLUP_V388 = process.env.CVL_ROLLUP_V388 === '1';
// FLIP 2: the grains in rollup-v389-grains.mjs, on top of the V388 rule. Set in one off-peak step like V388, on the
// same services (it implies V388). Off, nothing changes. Rollback: unset it.
export const ROLLUP_V389 = process.env.CVL_ROLLUP_V389 === '1';
// CVL-484 (owner decision 2026-10-26, "Only this visit"): a channel counts only the visits that came from it this time
// (channel-sql.mjs ENTRY_CHANNEL). It moves what the session rows hold, so it is set like V388/V389: on the rollup writer,
// rollup-parity and Vercel prod, in one off-peak step (one rebuild). In the same window, re-derive the SEO room's per-page
// table with scripts/rederive-daily-paths.ts --apply (that table only, one site-day per batch; the refresh re-derives only
// marked days). Off, every statement is the old one. Rollback: unset it and run the script with --rollback (old rule).
// CVL-485: a rule that moves outside 02–04 UTC (a flag set in the day, or a code-only move in a 09/13/17Z deploy) is
// HELD (rollup-writer.mjs): the site stays ready and readable on its stored versions and keeps folding with the new code,
// so until that night's drain and rebuild its rollups mix rules — the old rule's history plus the new rule's hours.
export const CHANNEL_THIS_VISIT = process.env.CVL_CHANNEL_THIS_VISIT === '1';
// CVL-503 (owner 2026-10-26, "Same as Home"): Recordings (/sessions, sessions-sql.mjs WINDOW) and its flip-2 grain
// `key_sessions` (rollup-v389-grains.mjs) list only the visits Home counts: not internal, is_visit, not likely_bot. The
// grain is part of the session rule, so it is set like the flags above, on the rollup writer, rollup-parity and Vercel
// prod together (the live read and the grain switch at once). Runbook: flip with CVL_CHANNEL_THIS_VISIT in one 02–04Z
// window (one sessions-side rebuild for both). Off, every statement is the old one. Rollback: unset it.
export const RECORDINGS_HOME_VISIT = process.env.CVL_RECORDINGS_HOME_VISIT === '1';
// CVL-516 (owner 2026-10-31, decision B, "matching Home and the bill"): the Errors room counts only errors from visits
// that are not likely bots: its raw read (errors-sql.mjs), its sidebar badge, an error's own page (packages/db
// error-detail.ts, which reads the env itself) and its rollup grains — `issue` and `issue_people` move to day grains
// joined to sessions (`issue_home`, `issue_people_home`), and `issue_stayed` leaves bots out (rollup-v389-grains.mjs).
// The other error counts outside apps/web (cvl_issues_list, the Monday report, the digest) read it themselves
// (packages/db error-bots.ts). It moves the session rule only (one sessions-side rebuild), so it is set like the flags
// above, in one 02–04Z window, on EVERY service that reads the rollups or these counts: Railway `rollup`,
// `rollup-parity`, `errors-snapshot`, `insight-cron` and `page-types` (the last two check a site's sessions version
// before reading its rollups: without the flag a rebuilt site reads raw, QA-099), `digest-cron`, `site-reviews` and
// `watch-sweep` (they run the bot-free counts themselves: the digest's new errors, cvl_issues_list in-process, the
// 5-minute Slack/webhook error notifier (connect-server error-notify.ts, owner 2026-10-31); none reads rollups, so each
// may be set at any point in the window; digest-cron-weekly only sends), and the Vercel `convertlyft`
// production project (the room, the badge, connect-server and mcp.convertlyft.example run there). Off, every statement is
// the old one. ROLLBACK (review of #1864): only once every site is ready on the new versions (a held or draining site
// would rebuild its events side too); unset Railway `rollup` first, then the readers (a reader without the flag sees a
// ready site's new version as another rule and reads raw); then delete the rows of `issue_home` and `issue_people_home`
// once (no flag-off statement names them).
// CVL-1027: Railway `likely-bot-pileup` re-derives the days it catches up (writeAndRedo, rollup-day-redo.mjs), and a
// redo under another sessions rule is refused ('rule differs'), so it carries all five flags here, set with `rollup`.
export const ERRORS_HOME_VISIT = process.env.CVL_ERRORS_HOME_VISIT === '1';
