#!/usr/bin/env node
/**
 * THE CRON FLEET ON RAILWAY, AS SOMETHING THAT RUNS RATHER THAN SOMETHING THAT
 * DESCRIBES.
 *
 *   node scripts/railway-fleet.mjs                    # plan: what exists, what does not
 *   node scripts/railway-fleet.mjs --apply            # create/configure the sweep only
 * [removed when published: a note that named a real site or a private business detail]
 *   node scripts/railway-fleet.mjs --apply --only=insight-cron,rank-cron
 *   node scripts/railway-fleet.mjs --apply --only=operator-worker --hold
 *
 * WHY A SCRIPT AND NOT A CONFIG FILE. This repo has now carried two config
 * files Railway never read: a top-level `cron` map (not in the schema at all)
 * and then a `services` map (also not in the schema — a config file describes
 * ONE service). Railway has since deprecated `railway.json` outright in favour
 * of `.railway/railway.ts`, applied by the CLI — and the CLI answers
 * "Unauthorized" to the very token the GraphQL API accepts, on every version
 * tried. A file nothing reads is worse than no file, so the fleet lives here,
 * in the API calls that actually stood the sweep up.
 *
 * THE CUTOVER HAPPENED ON 2026-09-01. The five jobs below with `legacy: true`
 * [removed when published: a note that named a real site or a private business detail]
 * commented there with a `#MOVED-TO-RAILWAY-20260901` marker, and the crontab
 * [removed when published: a note that named a real site or a private business detail]
 * stays because the flag is the thing that made the order safe, and rebuilding
 * the fleet after a project reset needs it again.
 *
 * CREATING A SERVICE RUNS IT. Measured during the cutover: `digest-cron` was
 * created at 13:38 with its real start command and executed within two minutes,
 * outside its schedule. It mailed nobody — every recipient logged
 * `skipped_no_recipients` — but the general case is a job firing the moment it
 * is created. Create the ones that spend money or send mail outside their
 * window, or with a harmless command first. `--hold` is that harmless command:
 * the service is created, given its variables and its schedule, and started as
 * `echo` — so the deploy that creation triggers buys and mails nothing. A
 * second `--apply` without the flag puts the real command in.
 *
 * `--only=<name,name>` exists for the same reason. `--apply` re-deploys every
 * job it walks, existing ones included; adding one service should not redeploy
 * the digest.
 *
 * IT PRINTS NO SECRET. Variables are copied from this machine's environment by
 * NAME; a name that is not set is reported as absent and skipped, never
 * invented, and no value is ever written to stdout.
 */
import { argv, env, exit } from 'node:process';
// 2026-10-17: every service starts through scripts/run-job.ts, so a crash still leaves a failed marker.
import { startCommandOf } from './fleet-start.mjs';
import { JOB_DRAINING_SECONDS } from './fleet-start.mjs';
// CVL-633: a legacy job is walked with --cutover or when --only names it.
import { wantedJobs } from './fleet-start.mjs';
// CVL-862: each variable from its source name (OPENROUTER_API_KEY ← OPENROUTER_API_KEY_PROD), for jobs and workers alike.
import { serviceVariables, unsourcedServices } from './fleet-start.mjs';
import { windowedServices } from './railway-roll.mjs';
// CVL-644: the always-on workers (ask-worker) — configured here, deployed only by deploy-prod (railway-workers.mjs).
import { WORKER_SERVICES } from './railway-workers.mjs';
import { execSync } from 'node:child_process';

const API = 'https://backboard.railway.com/graphql/v2';
const PROJECT = env.RAILWAY_PROJECT_ID ?? '00000000-0000-0000-0000-000000000000';
const REPO = 'Convertlyft/convertlyft';
const BRANCH = 'master';
// THE COMMIT EVERY JOB IS DEPLOYED AT. `serviceInstanceDeployV2` without a commit redeploys the
// service's LAST deployment — measured 2026-10-17: twelve daily jobs went back out on 52cc09858
// with #920's start command, which names scripts/run-job.ts that commit does not have, so each
// would have failed at its next scheduled run. Deploy origin/master's tip instead.
// FETCHED FIRST (Pane 4, PRE-PASS #1119): a checkout whose origin/master is behind would name an
// old sha, and the mailing-job guard below would pass a service still on that old build. A failed
// fetch throws: no tip, no --apply.
const masterTip = (run) => (run(`git fetch -q origin ${BRANCH}`), run(`git rev-parse origin/${BRANCH}`).trim());
const COMMIT = masterTip((cmd) => execSync(cmd, { encoding: 'utf8' }));

/**
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 */
const CORE_VARS = ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
const CAPTURE_VARS = [...CORE_VARS];
const DIGEST_VARS = [...CORE_VARS, 'RESEND_API_KEY', 'CONVERTLYFT_APP_URL', 'OWNER_EMAIL', 'CONVERTLYFT_SESSION_SECRET'];
const MAUTIC_VARS = [...CORE_VARS, 'MAUTIC_URL', 'MAUTIC_ADMIN_USER', 'MAUTIC_ADMIN_PASSWORD'];
// The three below were NOT read off the box — they have never run there. Each
// list is what the job's own code reads, by grep on 2026-09-20:
//  - operator-worker refuses to start without the first two (its gate 2). The
//    Pipedream four are how it reaches a tenant's connected Google accounts
//    (packages/operator/src/pipedream.ts); GOOGLE_ADS_DEVELOPER_TOKEN is read by
//    ads-client.ts for paid runs. DataForSEO is there because the worker's
//    dispatcher also owns the rank-batch lane.
//  - rank-cron refuses to start without all three of its own.
// CVL-388 (owner decision 2026-10-19): Pro is checked "top 10 daily · positions 11–100 weekly", as /pricing says.
// The rank job reads the plan's cadence only under CVL_PRICING_V2 (seo-rank-schedule.ts rankMarketsDueOn) and runs
// the weekly depth-100 pass only under CVL_RANK_DEEP_PASS (seo-rank-deep.ts). Both ride the rank lane, and the
// operator-worker below (which also runs claimed seo_rank_batch runs) takes them too, so both buy on one cadence.
const RANK_VARS = ['DATABASE_URL', 'DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD', 'CVL_PRICING_V2', 'CVL_RANK_DEEP_PASS'];
const OPERATOR_VARS = [...RANK_VARS, 'OPENROUTER_API_KEY', 'PIPEDREAM_CLIENT_ID', 'PIPEDREAM_CLIENT_SECRET', 'PIPEDREAM_PROJECT_ID', 'PIPEDREAM_ENV', 'GOOGLE_ADS_DEVELOPER_TOKEN'];
// gsc-capture reads Google through the Pipedream proxy and writes the database;
// nothing it calls costs money.
const GSC_VARS = ['DATABASE_URL', 'PIPEDREAM_CLIENT_ID', 'PIPEDREAM_CLIENT_SECRET', 'PIPEDREAM_PROJECT_ID', 'PIPEDREAM_ENV'];
// seo-google-facts (story 20): the capture's reads, plus the spider it posts to
// and the CrUX key (optional — see the job).
const GOOGLE_FACTS_VARS = [...GSC_VARS, 'SEO_SPIDER_BASE_URL', 'SEO_SPIDER_CRAWLER_TOKEN', 'GOOGLE_CRUX_API_KEY'];
// insight-cron (SEO-1 story 50): the database, and the spider pair — a crawl
// stored from S50 on keeps its rows on our own crawler, and the weekly digest
// reads them there. CVL-388 S12: the Do-line step words and checks each to-do's line (OpenRouter + Jev),
// platform spend capped per site per run (DO_LINE_CAP_USD, scripts/insight/do-line-step.ts); without the
// two keys it skips and spends nothing.
// CVL-388 S12b: the ops bot carries the Monday calibration review push (scripts/insight/jev-calibrate.ts).
const INSIGHT_VARS = ['DATABASE_URL', 'SEO_SPIDER_BASE_URL', 'SEO_SPIDER_CRAWLER_TOKEN', 'OPENROUTER_API_KEY', 'TYPESAFE_API_KEY', 'OPS_TELEGRAM_BOT_TOKEN', 'OPS_TELEGRAM_CHAT_ID'];
// scan-report-email (SEO-1 story 33): the database, the transactional lane's
// key and sender, the app URL its links point at, and the spider it asks.
const SCAN_EMAIL_VARS = ['DATABASE_URL', 'RESEND_API_KEY', 'TRANSACTIONAL_EMAIL_FROM', 'CONVERTLYFT_APP_URL', 'SEO_SPIDER_BASE_URL', 'SEO_SPIDER_CRAWLER_TOKEN'];
// lifecycle-email (2026-10-11): the database, both mail lanes' key, the
// unsubscribe signing secret the web app verifies with, and the app URL.
// 0269/A10: the quiet-account eraser (runGdpr) needs the system actor (0307's system admin,
// 50bddba6-e05f-4d83-8982-c52f6e20d1bf — packages/db/src/gdpr.ts GDPR_SYSTEM_ACTOR_ID) and
// the outside systems it clears — Storage replays, the Stripe customer, the spider's runs, Mautic.
// 0308 (owner Q33 = A): the erase runs on its own connection, as cvl_eraser — CVL_ERASER_DATABASE_URL.
// Without it the eraser is off and no quiet notice is sent (packages/db/src/gdpr-eraser.ts openEraser).
// CVL_PRICING_V2: the meter emails quote the plan's limits; without it they quoted v1's (6000 / 2000) to 3 accounts after
// the 17 Oct v2 launch (set on the service by hand 31 Oct 09:22Z). CVL_TRIAL_EMAILS: the Pro trial's emails (CVL-640).
// CVL-990 item 7: MAUTIC_GATE_SECRET opens Mautic's /api to the three erasing jobs (mautic.ts gateHeader).
const LIFECYCLE_EMAIL_VARS = ['DATABASE_URL', 'RESEND_API_KEY', 'CONVERTLYFT_SESSION_SECRET', 'CONVERTLYFT_APP_URL',
  'GDPR_SYSTEM_ACTOR_ID', 'CVL_ERASER_DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'CVL_STRIPE_SECRET_KEY',
  'SEO_SPIDER_BASE_URL', 'SEO_SPIDER_CRAWLER_TOKEN', 'MAUTIC_URL', 'MAUTIC_ADMIN_USER', 'MAUTIC_ADMIN_PASSWORD', 'MAUTIC_GATE_SECRET',
  // CVL-388 S23: Ready for you sends only when this is '1' (notice-sends.ts noticesLive); unset = dry-run log.
  'CVL_NOTICES_SEND', 'CVL_PRICING_V2', 'CVL_TRIAL_EMAILS'];
// token-expiry-email (Agent Surface S4): the database and the transactional
// lane's key and sender. Its renewal link is fixed (TOKEN_RENEW_URL).
// shopify-compliance (0337): the books, the GDPR role's own connection and actor, and every system an
// account erase reaches (a shop/redact erases the shop's account when it holds nothing else).
const SHOPIFY_COMPLIANCE_VARS = ['DATABASE_URL', 'GDPR_SYSTEM_ACTOR_ID', 'CVL_ERASER_DATABASE_URL', 'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY', 'CVL_STRIPE_SECRET_KEY', 'SEO_SPIDER_BASE_URL', 'SEO_SPIDER_CRAWLER_TOKEN', 'MAUTIC_URL',
  'MAUTIC_ADMIN_USER', 'MAUTIC_ADMIN_PASSWORD', 'MAUTIC_GATE_SECRET'];
const TOKEN_EXPIRY_VARS = ['DATABASE_URL', 'RESEND_API_KEY', 'TRANSACTIONAL_EMAIL_FROM'];
// CVL-519: the job's own role, the door's read role (facts), the reviews bucket.
// CVL-519 S4 / CVL-583: the writer's model key; without it the reviews wait. No platform cap (owner, 30 Oct): each
// workspace's REVIEW_CAP bounds its reviews, and every call is recorded in vendor_calls. The ops bot pages THE HOLD
// (a site's 8th review written and not sent in a month); CVL_ALERTS_HOOK_URL/SECRET, when set, make it a CVA task.
const SITE_REVIEWS_VARS = [...CORE_VARS, 'REVIEW_READ_DATABASE_URL', 'OPENROUTER_API_KEY', 'OPS_TELEGRAM_BOT_TOKEN', 'OPS_TELEGRAM_CHAT_ID'];
// seo-change-alerts (SEO-1 story 27): the database and the spider it asks for
// each crawl's diff. It sends nothing, so no mail key.
const CHANGE_ALERT_VARS = ['DATABASE_URL', 'SEO_SPIDER_BASE_URL', 'SEO_SPIDER_CRAWLER_TOKEN'];
// seo-wall-experiment (SEO-1 story 35): the database, and the spider it asks
// which free scans finished. Nothing it calls costs money.
const WALL_VARS = ['DATABASE_URL', 'SEO_SPIDER_BASE_URL', 'SEO_SPIDER_CRAWLER_TOKEN'];
// seo-speed (SEO wave 4, unit E): the database and Google's free PageSpeed and
// CrUX keys. Both keys are optional (without one the test runs on Google's
// anonymous quota and field data is skipped, named). Nothing it calls costs money.
const SPEED_VARS = ['DATABASE_URL', 'GOOGLE_PSI_API_KEY', 'GOOGLE_CRUX_API_KEY'];
// page-types (Page types epic, PT5): the database, and our own crawler, whose rows it types. PT7 adds
// the second reading's key (the one watch-sweep's errors room uses); its calls are billed to
// Convertlyft, never to a customer's credits. Without the key the job is rules only.
const PAGE_TYPES_VARS = ['DATABASE_URL', 'SEO_SPIDER_BASE_URL', 'SEO_SPIDER_CRAWLER_TOKEN', 'TYPESAFE_API_KEY'];
const METERING_VARS = ['DATABASE_URL', 'OPENROUTER_API_KEY', 'DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD', 'OPS_TELEGRAM_BOT_TOKEN', 'OPS_TELEGRAM_CHAT_ID'];
// ingest-canary (alerting spine PR2): the database, the canary workspace's public key and its
// device mark (packages/db/src/ingest-canary.ts canaryConfig), and the ops bot it pages directly.
// account-retention (pricing v2 V8, 0357): the database (cvl_cron) for the due list and the marker,
// and the erase's own connection and outside systems — lifecycle-email's eraser set, without mail.
const ACCOUNT_RETENTION_VARS = ['DATABASE_URL', 'GDPR_SYSTEM_ACTOR_ID', 'CVL_ERASER_DATABASE_URL', 'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY', 'CVL_STRIPE_SECRET_KEY', 'SEO_SPIDER_BASE_URL', 'SEO_SPIDER_CRAWLER_TOKEN', 'MAUTIC_URL',
  'MAUTIC_ADMIN_USER', 'MAUTIC_ADMIN_PASSWORD', 'MAUTIC_GATE_SECRET'];
const CANARY_VARS = ['DATABASE_URL', 'CANARY_WORKSPACE_KEY', 'CANARY_DEVICE_MARK', 'OPS_TELEGRAM_BOT_TOKEN', 'OPS_TELEGRAM_CHAT_ID'];

const apply = argv.includes('--apply');
const cutover = argv.includes('--cutover');
const hold = argv.includes('--hold');
/**
 * CVL-388: A REDEPLOY KILLS A RANK BATCH IN FLIGHT. A batch holds its run open while it polls DataForSEO
 * (up to 90 min, more with the weekly deep pass), and a redeploy of the process running it cuts it — the
 * [removed when published: a note that named a real site or a private business detail]
 * keeps merges away from these services; this guards the other path, `--apply` (and so a variable change).
 * While any seo_rank_batch run is `running`, rank-cron and operator-worker get their variables and schedule
 * but NOT the deploy; the next `--apply` finishes it. Unreadable = in flight (never deploy on an unknown).
 */
/** Fixed-time crons (railway-roll's windowed list): off auto-deploy, rolled at 10/16/20 UTC instead. */
const offAutoDeploy = (jobName, windowed = windowedServices()) => windowed.includes(jobName);
const RANK_GUARDED = ['rank-cron', 'operator-worker'];
const deferRankDeploy = (jobName, inFlight) => RANK_GUARDED.includes(jobName) && inFlight !== 0;
// A MAILING JOB NEVER GETS NEW SETTINGS ON AN OLD BUILD. Changing a service's schedule or start
// command runs it once at once, on whatever it last built: 2026-10-20 01:16Z, --apply on
// digest-cron-weekly ran its pre-S22 build (27747923) and 18 people got an extra weekly email.
// A job that sends mail (it carries RESEND_API_KEY) is refused unless its last successful
// deploy is master's tip; an unreadable deploy counts as stale.
const mailsPeople = (job) => job.vars.includes('RESEND_API_KEY');
const refuseStaleMailer = (job, deployedSha, commit) => mailsPeople(job) && deployedSha !== commit;
/** A batch claimed longer ago than this is not "in flight" but stuck (it crashed without settling): it is
 *  printed, and does not hold deploys forever. Above the 270-min lease (operator-runs.ts RUN_LEASE_MINUTES; CVL-1033
 *  raised it from 120, and this from 3 h with it). */
const RANK_IN_FLIGHT_HOURS = 5;
/** { n, stuck, why }: n = runs in flight (null = unreadable, and `why` says why), stuck = older 'running' rows. */
async function rankBatchesInFlight() {
  if (!env.DATABASE_URL) return { n: null, stuck: 0, why: 'DATABASE_URL is not set: export it (a read-only use) or the deploy stays deferred' };
  const { default: pg } = await import('pg');
  const { SUPABASE_SSL } = await import('../apps/web/supabase-ca.mjs'); // pinned Supabase CA, as every prod connection
  const db = new pg.Client({ connectionString: env.DATABASE_URL, ssl: SUPABASE_SSL, connectionTimeoutMillis: 10_000 });
  try {
    await db.connect();
    const { rows } = await db.query(
      `select count(*) filter (where claimed_at > now() - interval '${RANK_IN_FLIGHT_HOURS} hours')::int as n,
              count(*) filter (where claimed_at <= now() - interval '${RANK_IN_FLIGHT_HOURS} hours' or claimed_at is null)::int as stuck
         from operator_runs where run_type = 'seo_rank_batch' and status = 'running'`);
    return { n: rows[0]?.n ?? null, stuck: rows[0]?.stuck ?? 0, why: null };
  } catch (error) {
    return { n: null, stuck: 0, why: `the read failed (${String(error?.message ?? error).slice(0, 120)})` };
  } finally {
    await db.end().catch(() => {});
  }
}

const only = argv.find((a) => a.startsWith('--only='))?.slice('--only='.length).split(',');

/**
 * WHAT EACH JOB IS. `vars` names the environment it needs — every one of them
 * reaches the database through `openDriver()`, and the rest is whatever that
 * job's own vendor calls need.
 *
 * [removed when published: a note that named a real site or a private business detail]
 */
const FLEET = [
  {
    name: 'watch-sweep',
    // FIVE MINUTES, NOT TWO. Railway refuses anything shorter outright:
    // "Minimum interval between cron executions is 5 minutes". The design asked
    // for two; the platform's floor is five, and five still answers "what just
    // broke" while somebody is looking at the thing that broke.
    cron: '*/5 * * * *',
    start: 'npx vite-node scripts/watch-sweep.ts',
    // Errors room: TYPESAFE_API_KEY is Jev (whose an unplaced error is), CONVERTLYFT_APP_URL the
    // dashboard link in each error message. Neither stops the sweep starting, so a missing one is silent.
    vars: ['DATABASE_URL', 'CVL_TELEGRAM_BOT_TOKEN', 'TYPESAFE_API_KEY', 'CONVERTLYFT_APP_URL', 'CVL_NOTICES_SEND'], // no CVL_TELEGRAM_CHAT_ID: alerts go to each workspace's own linked chat (incident 2026-10-16)
    legacy: false,
  },
  // [removed when published: a note that named a real site or a private business detail]
  // rather than off this file's own earlier guess. Same order, same minute,
  // same arguments — a cutover moves a job, it does not reschedule it.
  { name: 'heatmap-capture', cron: '30 3 * * *', start: 'npm run --silent capture', vars: CAPTURE_VARS, legacy: true, playwright: true },
  { name: 'replay-sweep', cron: '5 2 * * *', start: 'npm run --silent sweep', vars: CORE_VARS, legacy: true },
  // CVL-499 S1b — the rec1 packer through the day (owner, 2026-10-27): at :25 past each hour, 15 minutes by default
  // (CVL-582 S2, REC_PACK_DAY_BUDGET_MS);
  // the 02:25, 03:25, 05:25 and 06:25 runs pack nothing (scripts/replay-pack.ts says why). The sweep's vars.
  { name: 'replay-pack', cron: '25 * * * *', start: 'npm run --silent replay-pack', vars: CORE_VARS, legacy: false },
  // CVL-499 S1c (0501): what GDPR erases still owe (GoTrue users, replay folders), hourly at :50, clear of the :25 packer.
  { name: 'erase-owed-sweep', cron: '50 * * * *', start: 'npm run --silent erase-owed-sweep', vars: CORE_VARS, legacy: false },
  { name: 'digest-cron', cron: '0 6 * * *', start: 'npm run --silent digest', vars: DIGEST_VARS, legacy: true },
  // S20 — 07:30 MONDAY, MOVED BACK AN HOUR. It ran at 06:30, which is BEFORE
  // the 07:00 weekly cycle that writes the drafts its own Search block
  // reports; the block could only ever have carried last week's. The order
  // that matters now is rank 02:00 → narrated run 04:30 → cycle 07:00 →
  // weekly briefing 07:30. The daily digest is untouched at 06:00.
  // CVL-388 S22: EVERY 15 MINUTES (half- and three-quarter-hour zones reach 07:30 between hours). Each site gets its Monday report at 07:30 on its own clock
  // (packages/db/src/monday-report.ts); a tick with no site at Monday 07:30–12:00 sends nothing.
  { name: 'digest-cron-weekly', cron: '*/15 * * * *', start: 'npm run --silent digest -- --skip-compute --email=weekly', vars: DIGEST_VARS, legacy: true },
  // THE DAILY AGENT — switched on by the owner, 2026-09-20, MVP launch D11. None
  // [removed when published: a note that named a real site or a private business detail]
  // there is no second host to take them off.
  //
  // 02:00 and Monday 07:00 are the times rank-cron.ts and insight-cron.ts have
  // documented for themselves all along; scripts/tests/railway-fleet.test.ts
  // holds them equal. The worker runs at 04:30: after the rank batch and the
  // 03:30 capture and the 02:05 sweep, and well before the 06:00 digest.
  //
  // rank-cron buys nothing for a workspace with no rank targets — it selects
  // from `seo_rank_targets` and creates no run row for anyone else.
  // S20 made the rank check weekly (Mondays). SEO wave 2 (P3) makes the
  // cadence a choice per market — daily, weekly (still the default, still
  // Mondays), monthly or manual — so the job WAKES daily and buys only the
  // markets due that day (`rankMarketsDueOn`, packages/db/src/seo-rank-schedule.ts).
  // A day nothing is due on writes no run row and buys nothing.
  { name: 'rank-cron', cron: '0 2 * * *', start: 'npm run --silent rank', vars: RANK_VARS, legacy: false },
  // `--once` IS LOAD-BEARING. Without it the worker never exits, and Railway
  // skips every later execution of a cron service whose last one is still
  // running. `python: true` because its script packs are .py files.
  // S20 — MONDAY. The narrated SEO run was nightly from the 2026-09-20 cutover
  // until this ticket; it crawls the tenant's site and narrates what changed,
  // and a site nobody is working on does not change nightly. Still 04:30: after
  // the 02:00 rank batch and the 03:30 capture and the 02:05 sweep, and before the
  // 06:30 weekly briefing that now reads the week (`digest-seo.ts`).
  { name: 'operator-worker', cron: '30 4 * * 1', start: 'npm run --silent operator -- --schedule --once', vars: OPERATOR_VARS, legacy: false, python: true },
  { name: 'insight-cron', cron: '0 7 * * 1', start: 'npm run --silent insights', vars: INSIGHT_VARS, legacy: false },
  // THE ERRORS ROOM'S WEEKLY FORECAST (docs/design/errors-room-2026-09-25.md §7.2, Task 9) — Sentry's
  // weekly escalation forecast: each open issue's 14 daily ceilings, from its last 7 days of events,
  // into `issue_groups.forecast`. It spends nothing: the database and no vendor, no model. The
  // 5-minute watch sweep reads the result and computes a missing one itself, so a skipped week costs
  // accuracy, not correctness. 07:15 Monday is simply its own minute, after the insight cycle and
  // before the weekly briefing, depending on neither.
  { name: 'errors-forecast', cron: '15 7 * * 1', start: 'npm run --silent errors-forecast', vars: ['DATABASE_URL'], legacy: false },
  // SEARCH CONSOLE, PERSISTED — owner, 2026-09-29 (metrics-layer S1, GSC part,
  // shipped ahead of its epic). DAILY, not Monday: Google keeps sixteen months,
  // so every day this does not run, the oldest day of a property's history is
  // gone for good. 05:15 sits clear of every other minute in the fleet. Creating
  // the service runs it at once, which here is the point: the first run is the
  // sixteen-month backfill.
  { name: 'gsc-capture', cron: '15 5 * * *', start: 'npm run --silent gsc-capture', vars: GSC_VARS, legacy: false },
  // CVL-534: the properties with no query history yet, inside the 02–04 UTC backfill window, so a property connected
  // since yesterday's window gets its searches (the 05:15 run defers them). Own job name; one lease with the 05:15 run.
  { name: 'gsc-capture-new', cron: '20 2 * * *', start: 'npm run --silent gsc-capture -- --new-only', vars: GSC_VARS, legacy: false },
  // GOOGLE DATA PER RUN — SEO-1 story 20. Every fifteen minutes, because the
  // facts belong to a crawl that has just finished: a URL Inspection verdict
  // read days later is not what Google said about that crawl, and the room
  // shows the run without them until they land. A pass with no finished crawl
  // asks nothing of anyone. The spider pair is how it reads the crawl's rows
  // and posts the facts; GOOGLE_CRUX_API_KEY is optional (without it the CrUX
  // checks abstain, named).
  { name: 'seo-google-facts', cron: '*/15 * * * *', start: 'npm run --silent seo-google-facts', vars: GOOGLE_FACTS_VARS, legacy: false },
  // THE FREE SCAN'S ONE EMAIL — SEO-1 story 33. Every five minutes, Railway's floor:
  // somebody who left the scan page is waiting for it. A pass with nobody waiting
  // asks nothing of anyone and still writes its job_runs marker.
  { name: 'scan-report-email', cron: '*/5 * * * *', start: 'npm run --silent scan-report-email', vars: SCAN_EMAIL_VARS, legacy: false },
  // TOKEN EXPIRY WARNINGS — Agent Surface S4 (D22 / P7). Hourly, at :20: the
  // 1-day email goes out within an hour of the 1-day mark rather than up to a
  // day late. A pass with nothing due sends nothing and still writes its
  // job_runs marker. Apply it only after 0242: creating the service runs it.
  // LIFECYCLE EMAIL — tag sending, nothing arrived, credits, billing notices
  // (packages/db/src/lifecycle-email-sweep.ts). Every five minutes; each mail is
  // claimed in lifecycle_email_log (0252) before it is sent, so it never repeats.
  { name: 'lifecycle-email', cron: '*/5 * * * *', start: 'npm run --silent lifecycle-email', vars: LIFECYCLE_EMAIL_VARS, legacy: false },
  // SITE REVIEWS — CVL-519 (scripts/site-reviews.ts). Every five minutes: makes the queued reviews one at a time
  // (Chromium prints each PDF, so playwright), saves each in the private reviews bucket. Off unless the runtime flag
  // site_reviews_make is on; a pass with nothing queued still writes its job_runs marker. No mail is sent here.
  // REVIEW_READ_DATABASE_URL is the MCP door's read role, so the facts are what the customer's AI reads.
  { name: 'site-reviews', cron: '*/5 * * * *', start: 'npm run --silent site-reviews', vars: SITE_REVIEWS_VARS, legacy: false, playwright: true },
  { name: 'token-expiry-email', cron: '20 * * * *', start: 'npm run --silent token-expiry-email', vars: TOKEN_EXPIRY_VARS, legacy: false },
  // THE FREE-SCAN WALL TEST — SEO-1 story 35 (docs/seo-s35-wall-experiment.md).
  // Daily: switch-on, sizing, harm stops and the one read are each a daily
  // decision, and its 7-, 14- and 90-day marks count these passes.
  { name: 'seo-wall-experiment', cron: '50 4 * * *', start: 'npm run --silent seo-wall-experiment', vars: WALL_VARS, legacy: false },
  // THE DAILY ROLLUPS' WRITER — owner, 2026-10-05, D5 (docs/design/app-audit-2026-09-30/ROLLUPS-DESIGN.md
  // §2). Every five minutes, Railway's floor: what it has not folded in yet is the raw tail every
  // Home, Analytics and Paths read adds on top, so the tail stays about ten minutes long. The
  // database and nothing else — no vendor, no model. Started like watch-sweep. Apply it only after
  // migrations 0212 and 0213: creating the service runs it, and without its tables every pass fails.
  { name: 'rollup', cron: '*/5 * * * *', start: 'npx vite-node scripts/rollup-cron.ts', vars: ['DATABASE_URL'], legacy: false },
  // [removed when published: a note that named a real site or a private business detail]
  // ranges, stored in errors_room_snapshot (scripts/errors-snapshot-cron.ts), apart from the rollup job so its cost and
  // failures are its own. Database only, as cvl_cron. Create the service only after 0492 is applied.
  { name: 'errors-snapshot', cron: '*/5 * * * *', start: 'npx vite-node scripts/errors-snapshot-cron.ts', vars: ['DATABASE_URL'], legacy: false },
  // ROLLUP PARITY, NIGHTLY (alerting spine PR5, owner 2026-10-16): yesterday's rollup read against its
  // [removed when published: a note that named a real site or a private business detail]
  // [removed when published: a note that named a real site or a private business detail]
  { name: 'rollup-parity', cron: '33 1 * * *', start: 'npm run --silent rollup-parity', vars: ['DATABASE_URL'], legacy: false },
  // [removed when published: a note that named a real site or a private business detail]
  // UTC, the quietest write hours; WEEKLY_BUDGET_MS starts no comparison after 23:00. Database only.
  { name: 'rollup-parity-weekly', cron: '0 22 * * 0', start: 'npm run --silent rollup-parity-weekly', vars: ['DATABASE_URL'], legacy: false },
  // FUNNELS, ONCE A DAY (CVL-388 S17): every saved funnel's closed days counted into funnel_daily, so the
  // Funnels page and cvl_funnel_report read days instead of scanning events (scripts/funnel-daily-cron.ts).
  // 03:00 UTC: after the rollup writer's flip-night rebuild settles, inside the 02–04 window large reads are kept
  // to; it refuses to run outside it. Database only. Create the service only after 0390 is applied.
  { name: 'funnel-daily', cron: '0 3 * * *', start: 'npm run --silent funnel-daily', vars: ['DATABASE_URL'], legacy: false },
  // CHANGE ALERTS — SEO-1 story 27. Every fifteen minutes: a crawl that has just
  // finished is compared with the crawl of its site before it while the owner
  // may still be looking at it. A pass with nothing waiting asks nothing of
  // anyone and still writes its job_runs marker.
  { name: 'seo-change-alerts', cron: '*/15 * * * *', start: 'npm run --silent seo-change-alerts', vars: CHANGE_ALERT_VARS, legacy: false },
  // THE SPEED QUEUE — SEO wave 4, unit E (migration 0232). Every five minutes,
  // Railway's floor: an owner pressed "Test the top N pages" and is waiting for
  // the table to fill. Each pass serves the workspaces waited on longest, a few
  // tests each, inside R3's 30 an hour (apps/web/seo-speed-queue.mjs). A pass
  // with nothing queued asks nothing of anyone and still writes its job_runs
  // marker. Apply it only after 0232: creating the service runs it.
  { name: 'seo-speed', cron: '*/5 * * * *', start: 'npm run --silent seo-speed', vars: SPEED_VARS, legacy: false },
  // 0266 — the metering reconciliation (pricing spec §6.4): reads the vendors' own usage figures
  // and compares them with vendor_calls, once a day after UTC midnight; alerts the owner on Telegram.
  { name: 'metering-reconcile', cron: '5 0 * * *', start: 'npm run --silent metering-reconcile', vars: METERING_VARS, legacy: false },
  // 0267 — the three meters (visits, pages, replays) per account per month, recounted daily just
  // after UTC midnight; the usage panel, the tracker's config and the replay door read the rows.
  { name: 'usage-counters', cron: '20 0 * * *', start: 'npm run --silent usage-counters', vars: ['DATABASE_URL'], legacy: false },
  // CVL-590 S6: the extra-visits charge; Stripe only once extra_visits_charge is on.
  { name: 'extra-visits', cron: '55 23 * * *', start: 'npm run --silent extra-visits', vars: ['DATABASE_URL', 'CVL_STRIPE_SECRET_KEY'], legacy: false },
  // CVL-691: yesterday's old-browser visits marked likely_bot (only counted until likely_bot_old_browser is on).
  { name: 'likely-bot-old-browser', cron: '15 2 * * *', start: 'npm run --silent likely-bot-old-browser', vars: ['DATABASE_URL'], legacy: false },
  // [removed when published: a note that named a real site or a private business detail]
  { name: 'likely-bot-pileup', cron: '30 2 * * *', start: 'npm run --silent likely-bot-pileup', vars: ['DATABASE_URL'], legacy: false },
  // CVL-846 S23b (0587): every open fix claim's figure read, 7 complete days each side, into the verdict ledger
  // (scripts/loop/change-readings.ts). Its own service, daily at 06:30 UTC (owner 13 Nov). Database only, as cvl_cron.
  // Created at a prod push with the owner's OK.
  { name: 'change-readings', cron: '30 6 * * *', start: 'npm run --silent change-readings', vars: ['DATABASE_URL'], legacy: false },
  // E8 (SPEED-SCALE-BUILD, 0287) — a friction score per recording against the site's own normal,
  // for the Replays list's default order. Sites with nothing new to score cost one index read.
  { name: 'replay-friction', cron: '*/15 * * * *', start: 'npm run --silent replay-friction', vars: ['DATABASE_URL'], legacy: false },
  // [removed when published: a note that named a real site or a private business detail]
  // [removed when published: a note that named a real site or a private business detail]
  { name: 'replay-picks', cron: '15 21 * * *', start: 'npm run --silent replay-picks', vars: ['DATABASE_URL', 'OPENROUTER_API_KEY'], legacy: false },
  // PAGE TYPES (epic PT5, 0311) — every five minutes, Railway's floor: the newest finished crawl of
  // each workspace that has not been typed yet is typed (rules v2) into page_types. A pass with
  // nothing waiting reads one query and still writes its job_runs marker. Apply it only after 0311,
  // and create it with --only=page-types --hold first (the release lane does; this PR does not).
  { name: 'page-types', cron: '*/5 * * * *', start: 'npm run --silent page-types', vars: PAGE_TYPES_VARS, legacy: false },
  // [removed when published: a note that named a real site or a private business detail]
  // public ingest door, read back from events_v2, Telegram paged directly on loss; and the ops
  // alerter's dead-man. The owner asked for every two minutes; Railway's floor is five (watch-sweep
  // above), so two bad runs in a row page within about ten minutes. Create it only after the
  // canary workspace, its device mark and the two CANARY_* variables exist (PR body), with
  // --only=ingest-canary: without them every run fails and says which name is missing.
  { name: 'ingest-canary', cron: '*/5 * * * *', start: 'npm run --silent ingest-canary', vars: CANARY_VARS, legacy: false },
  // CRAWL-RUN CLEANUP (Pricing v2 V3, 0353) — keeps the last 3 crawl runs per site in the spider's
  // hot store; never a site's newest finished run, a run in progress, or one page types / the form
  // registry names. Daily at 01:40 UTC, a minute nothing else in the fleet holds, in the quiet of the
  // [removed when published: a note that named a real site or a private business detail]
  // runs it. `npm run crawl-run-cleanup -- --dry-run` prints per-site counts and writes nothing.
  { name: 'crawl-run-cleanup', cron: '40 1 * * *', start: 'npm run --silent crawl-run-cleanup', vars: ['DATABASE_URL'], legacy: false },
  // ACCOUNT RETENTION (pricing v2 V8, 0357) — erases a closed account 12 months after it was closed,
  // and an account whose owner pressed "Delete everything" in Settings on the next pass, through the
  // admin module's one eraser (runGdpr on cvl_eraser as 0307's system actor). Every 15 minutes, so a
  // delete-now finishes within the hour. Same eraser variables as lifecycle-email. Apply it only
  // after 0357. `npm run account-retention -- --dry-run` lists the due accounts and writes nothing.
  { name: 'account-retention', cron: '*/15 * * * *', start: 'npm run --silent account-retention', vars: ACCOUNT_RETENTION_VARS, legacy: false },
  // 0269 — the events archive (spec §8.4b): records the database size nightly and, past the
  // 200 GB trigger, moves partitions older than the hot window to Storage. Needs the bucket.
  { name: 'events-archive', cron: '20 3 * * *', start: 'npm run --silent events-archive', vars: CORE_VARS, legacy: false },
  // G6 (SPEED-SCALE-BUILD): owner tests' guardrails — split off, harm, errors — every 15 minutes.
  { name: 'swap-guardrails', cron: '*/15 * * * *', start: 'npm run --silent swap-guardrails', vars: ['DATABASE_URL', 'VERCEL_TOKEN', 'VERCEL_TEAM'], legacy: false },
  // A5 (SPEED-SCALE-BUILD) — p50/p95 per served route over the last 24 h, from Vercel's request
  // logs, kept in this job's job_runs row (the admin Alerts tab shows it).
  // 0337 (Shopify app): the mandatory compliance webhooks' processor, hourly (Shopify allows 30 days).
  // Books on cvl_cron (DATABASE_URL); the erase and every shopper read on cvl_eraser as the system
  // admin, like lifecycle-email's eraser. Apply only after 0337 (release lane: --only=shopify-compliance).
  { name: 'shopify-compliance', cron: '35 * * * *', start: 'npm run --silent shopify-compliance', vars: SHOPIFY_COMPLIANCE_VARS, legacy: false },
  { name: 'route-timing', cron: '40 0 * * *', start: 'npm run --silent route-timing', vars: ['DATABASE_URL', 'VERCEL_TOKEN', 'VERCEL_TEAM'], legacy: false },
  // mautic-sync IS NOT HERE, AND THAT IS THE FINDING (2026-09-01).
  //
  // It was cut over with the rest and FAILS FROM RAILWAY: "Mautic answered 404
  // with a non-JSON body", twice, while the same job with the same URL and the
  // [removed when published: a note that named a real site or a private business detail]
  // daily before that. The API is publicly reachable (`/w/api/contacts` answers
  // 401 from a laptop and from the box alike), so this is an EDGE rule in front
  // of link.convertlyft.example admitting known addresses and handing Railway a
  // [removed when published: a note that named a real site or a private business detail]
  //
  // Owner's decision, same day: LEAVE IT ON THE BOX. Moving it would mean
  // buying a static outbound IP from Railway to solve a problem that does not
  // exist where the job already runs. Its crontab line is still installed on
  // [removed when published: a note that named a real site or a private business detail]
  //
  // BUT THE RAILWAY SERVICE WAS NEVER DELETED (measured 2026-09-20). It has no
  // schedule, so it runs once on every push to master, fails the same 404, and
  // writes a `job_runs` row with no sha — which lands on top of the box's good
  // 06:20 row and reddens cron-health's provenance step. `job_runs` for that day:
  // 06:20 ok from the box, 11:06 failed from here, one deploy at 11:04. Deleting
  // a service is not something this script does; it is one click in Railway.
];

/**
 * WHAT THIS SCRIPT WILL NOT CREATE, and why the list is here rather than absent.
 *
 * It held five names until 2026-09-20. `operator-worker`, `rank-cron` and
 * `insight-cron` were held back on 2026-09-01 because creating them would not
 * [removed when published: a note that named a real site or a private business detail]
 * and two of them spend money on every run: the worker pays a model per
 * workspace, rank-cron pays DataForSEO. Beginning that was the owner's decision
 * about spend, not a deploy script's default.
 *
 * HE MADE IT: owner, 2026-09-20, MVP launch decision D11 — the daily agent is
 * on for every workspace with a working tag, the rank job only where someone
 * set targets, all of it on this one host. They are in FLEET above. What bounds
 * the bill is unchanged and is not in this file: the per-workspace daily cap in
 * packages/db/src/operator-budget.ts ($5 unless the workspace sets its own),
 * which both the narrated pipeline and the rank batch meter against. Nothing
 * bounds the PLATFORM's night, which grows with the number of workspaces.
 *
 * insight-cron spent nothing until CVL-388 S12 (its Do-line step, capped per site per run at
 * DO_LINE_CAP_USD and skipped without its keys). Verified 2026-09-01: it read no `process.env`
 * beyond the driver's DATABASE_URL and makes no network call. (Since SEO-1
 * story 50 it also reads a crawl's rows from our own crawler with the spider
 * pair — INSIGHT_VARS — which costs nothing either.) It was held back
 * because its output is customer-facing and nobody had read a run since
 * 2026-08-23; D11 is the owner accepting that.
 *
 * `contract-canary` and `heartbeat` stay. Nobody has decided anything about
 * them, and the canary already runs daily inside the cron-health workflow.
 */
export const NOT_RUNNING_ANYWHERE = ['contract-canary', 'heartbeat'];

const token = env.RAILWAY_API_TOKEN ?? env.RAILWAY_TOKEN;
if (!token) {
  console.error('railway-fleet: RAILWAY_API_TOKEN is not set. A deploy tool that cannot');
  console.error('authenticate must not report a fleet it never looked at.');
  exit(2);
}

async function gql(query, variables = {}) {
  const res = await fetch(API, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      // Cloudflare sits in front of backboard and answers 403 "error code: 1010"
      // to a request with no User-Agent. This line is load-bearing.
      'user-agent': 'convertlyft-fleet/1.0',
    },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (body.errors) throw new Error(body.errors.map((e) => e.message).join('; '));
  return body.data;
}

const project = await gql(
  `query($p:String!){ project(id:$p){ name environments{edges{node{id name}}} services{edges{node{id name serviceInstances{edges{node{cronSchedule}}}}}} } }`,
  { p: PROJECT },
);
const envId = project.project.environments.edges.find((e) => e.node.name === 'production')?.node.id;
if (!envId) throw new Error('railway-fleet: this project has no production environment');
const existing = new Map(project.project.services.edges.map((e) => [e.node.name, e.node.id]));
// One environment (production), so one instance per service. Read so that the
// PLAN can say a schedule is missing: "exists" was true of the digest for
// nineteen days while it ran on every deploy and never at 06:00.
const liveCron = new Map(project.project.services.edges.map((e) => [e.node.name, e.node.serviceInstances.edges[0]?.node.cronSchedule ?? null]));

const wanted = wantedJobs(FLEET, { cutover, only });
console.log(`railway-fleet: project ${project.project.name}, ${existing.size} services present`);
if (!cutover) {
  console.log('railway-fleet: the legacy jobs (on ops-vps until 2026-09-01) are held back unless --only names them — pass --cutover to walk them all.');
}
console.log(`railway-fleet: not created by design (they run nowhere today): ${NOT_RUNNING_ANYWHERE.join(', ')}`);

// CVL-862: REFUSED BEFORE ANY CHANGE when a service would get the wrong OpenRouter key. OPENROUTER_API_KEY is copied
// from OPENROUTER_API_KEY_PROD (fleet-start.mjs FLEET_VAR_SOURCES); without it, never from the shell's own name.
const unsourced = apply ? unsourcedServices([...wanted, ...WORKER_SERVICES.filter((w) => only?.includes(w.name))], env) : [];
if (unsourced.length > 0) {
  console.error(`railway-fleet: ${unsourced.join(', ')} hold OPENROUTER_API_KEY, copied from OPENROUTER_API_KEY_PROD, which is not set here. Nothing changed.`);
  exit(2);
}

for (const job of wanted) {
  const { variables, missing } = serviceVariables(job, env);
  const state = !existing.has(job.name)
    ? 'to create'
    : liveCron.get(job.name) === job.cron
      ? 'exists'
      : `exists, BUT ITS SCHEDULE IS ${liveCron.get(job.name) ?? 'null'}`;
  console.log(
    `  ${job.name.padEnd(20)} ${job.cron.padEnd(12)} ${state}` +
      (missing.length > 0 ? `  (not set here: ${missing.join(', ')})` : ''),
  );
  if (!apply) continue;

  let id = existing.get(job.name);
  if (id && mailsPeople(job)) {
    const deployed = await gql(
      `query($s:String!,$e:String!){ deployments(first:1, input:{serviceId:$s, environmentId:$e, status:{in:[SUCCESS]}}){ edges{ node{ meta } } } }`,
      { s: id, e: envId },
    ).then((d) => d.deployments.edges[0]?.node.meta?.commitHash ?? null, () => null);
    if (refuseStaleMailer(job, deployed, COMMIT)) {
      // Strict on purpose: after ANY merge every mailing job is refused until it is redeployed at master.
      console.log(`    refused: ${job.name} runs ${deployed?.slice(0, 8) ?? 'an unknown build'}, master is ${COMMIT.slice(0, 8)}: deploy and wait for SUCCESS before changing its schedule — redeploy it at master first (any merge since its last deploy counts), then re-run. Nothing changed.`);
      process.exitCode = 1;
      continue;
    }
  }
  if (!id) {
    const created = await gql(`mutation($i:ServiceCreateInput!){ serviceCreate(input:$i){ id } }`, {
      i: { projectId: PROJECT, environmentId: envId, name: job.name, branch: BRANCH, source: { repo: REPO } },
    });
    id = created.serviceCreate.id;
  }
  // A FIXED-TIME CRON IS NEVER ON AUTO-DEPLOY. Railway turns auto-deploy on for every new service, and
  // the 10-13 switch-off (railway-roll --autodeploy=off) only reached the services that existed then:
  // funnel-daily, created 10-19, was redeployed ~12 times on merges between 03:13 and 03:58 UTC on
  // 2026-10-20 and its first nightly run never finished. Every --apply sets it off and reads it back, before any variable or schedule change.
  if (offAutoDeploy(job.name)) {
    const set = await gql(
      `mutation($i:ServiceInstanceAutoDeployUpdateInput!){ serviceInstanceAutoDeployUpdate(input:$i){ enabled } }`,
      { i: { serviceId: id, environmentId: envId, projectId: PROJECT, enabled: false } },
    );
    if (set.serviceInstanceAutoDeployUpdate?.enabled !== false) throw new Error(`railway-fleet: ${job.name} is still on auto-deploy — NOT deployed`);
  }
  // CHROMIUM IS NOT IN THE IMAGE BY DEFAULT. Railpack says so in the build log
  // ("Set RAILPACK_NODE_PLAYWRIGHT_INSTALL=1 to install Playwright browsers"),
  // and heatmap-capture's own error message says what a missing one looks like:
  // "chromium would not start". Without this the job deploys and fails nightly.
  if (job.playwright) variables.RAILPACK_NODE_PLAYWRIGHT_INSTALL = '1';
  // NEITHER IS PYTHON. The worker's script packs run as `python3`
  // (packages/operator/src/operator-scripts.ts) and are stdlib-only, so the
  // distribution's interpreter is enough. Without it every pack step answers
  // "cannot spawn python3: ENOENT" and the run closes `aborted_script` — it
  // publishes nothing and pays no model, but it also never reads anyone's site.
  // NOT YET MEASURED ON RAILWAY: read the first build log for the apt step.
  if (job.python) variables.RAILPACK_DEPLOY_APT_PACKAGES = 'python3';
  // [removed when published: a note that named a real site or a private business detail]
  // box's marker file; here nothing did, so every Railway job stamped its
  // `job_runs` row 'unknown' and cron-health's provenance step has been red
  // since the cutover. `${{…}}` is Railway's reference syntax and
  // RAILWAY_GIT_COMMIT_SHA is a variable it provides to every GitHub deploy.
  // NOT YET MEASURED: the proof is the next run's `counts.deployed_sha`.
  variables.CONVERTLYFT_DEPLOYED_SHA = '${{RAILWAY_GIT_COMMIT_SHA}}';
  if (Object.keys(variables).length > 0) {
    await gql(`mutation($i:VariableCollectionUpsertInput!){ variableCollectionUpsert(input:$i) }`, {
      i: { projectId: PROJECT, environmentId: envId, serviceId: id, variables, skipDeploys: true },
    });
  }
  await gql(
    `mutation($s:String!,$e:String!,$i:ServiceInstanceUpdateInput!){ serviceInstanceUpdate(serviceId:$s, environmentId:$e, input:$i) }`,
    {
      s: id,
      e: envId,
      i: {
        startCommand: hold ? `echo held: ${job.name} is created but not switched on` : startCommandOf(job),
        cronSchedule: job.cron,
        // A cron that finishes is finished. The default policy would run the
        // nightly digest in a loop.
        restartPolicyType: 'NEVER',
        // CVL-825: time for run-job to stop the job and write its marker after a deploy's SIGTERM.
        drainingSeconds: JOB_DRAINING_SECONDS,
      },
    },
  );
  // READ THE SCHEDULE BACK BEFORE DEPLOYING. Measured 2026-09-20: `digest-cron`,
  // `digest-cron-weekly` and `mautic-sync` sit on Railway with `cronSchedule:
  // null`, and a service with no schedule and restart policy NEVER runs once per
  // DEPLOY — `digest_email_log` shows both editions mailed at every push to
  // master since the cutover and never at 06:00. How the schedule was lost is
  // not known. What is known is that deploying a job without one turns every
  // merge into a run, and three of these jobs pay for theirs.
  const stuck = await gql(
    `query($s:String!,$e:String!){ serviceInstance(serviceId:$s, environmentId:$e){ cronSchedule } }`,
    { s: id, e: envId },
  );
  if (stuck.serviceInstance?.cronSchedule !== job.cron) throw new Error(`railway-fleet: ${job.name} has schedule ${stuck.serviceInstance?.cronSchedule ?? 'null'} after being given ${job.cron} — NOT deployed`);
  if (RANK_GUARDED.includes(job.name)) {
    const read = await rankBatchesInFlight();
    if (read.stuck > 0) console.log(`    note: ${read.stuck} seo_rank_batch run(s) still 'running' after ${RANK_IN_FLIGHT_HOURS} h — stuck, not in flight; not holding this deploy`);
    if (deferRankDeploy(job.name, read.n)) {
      console.log(read.n === null
        ? `    deferred: could not tell whether a rank batch is in flight — ${read.why}. Variables and schedule set, deploy NOT sent.`
        : `    deferred: ${read.n} rank batch(es) in flight — variables and schedule set, deploy NOT sent; run --apply again once it finishes`);
      continue;
    }
  }
  await gql(`mutation($s:String!,$e:String!,$c:String!){ serviceInstanceDeployV2(serviceId:$s, environmentId:$e, commitSha:$c) }`, {
    s: id,
    e: envId,
    c: COMMIT,
  });
  console.log('    applied, deploying');
}

/**
 * CVL-644 — THE ALWAYS-ON WORKERS (railway-workers.mjs WORKER_SERVICES: ask-worker). Not in FLEET: the loop above
 * deploys at master's tip, and a worker deploys only through deploy-prod, pinned to the sha it shipped (ADR 0002).
 * So here a worker is CONFIGURED and never deployed, and only when named (`--apply --only=ask-worker`): creating it is
 * a production deploy that needs the owner's OK. Creation triggers one build; with no variables yet it has no
 * DATABASE_URL and the worker refuses to start (exit 2), so that build touches nothing.
 */
const wantedWorkers = WORKER_SERVICES.filter((w) => only?.includes(w.name));
for (const w of WORKER_SERVICES) {
  console.log(`  ${w.name.padEnd(20)} ${'always on'.padEnd(12)} ${existing.has(w.name) ? 'exists' : 'to create'}  (deployed only by deploy-prod; configure with --only=${w.name})`);
}
for (const worker of wantedWorkers) {
  if (!apply) continue;
  // Each value from its own source name (ask-worker's DATABASE_URL ← ASK_WORKER_DATABASE_URL, the cvl_ask_worker
  // pooler URL): this machine's DATABASE_URL is cvl_cron's and is never copied onto a worker. Not set = left unset.
  const { variables, missing } = serviceVariables(worker, env);
  if (missing.length > 0) console.log(`    note: not set here: ${missing.join(', ')} — the worker refuses to start without DATABASE_URL, or on any login but cvl_ask_worker`);
  let id = existing.get(worker.name);
  if (!id) {
    const created = await gql(`mutation($i:ServiceCreateInput!){ serviceCreate(input:$i){ id } }`, {
      i: { projectId: PROJECT, environmentId: envId, name: worker.name, branch: BRANCH, source: { repo: REPO } },
    });
    id = created.serviceCreate.id;
  }
  // OFF AUTO-DEPLOY, READ BACK, BEFORE ANYTHING ELSE: a merge must never redeploy a worker.
  const off = await gql(
    `mutation($i:ServiceInstanceAutoDeployUpdateInput!){ serviceInstanceAutoDeployUpdate(input:$i){ enabled } }`,
    { i: { serviceId: id, environmentId: envId, projectId: PROJECT, enabled: false } },
  );
  if (off.serviceInstanceAutoDeployUpdate?.enabled !== false) throw new Error(`railway-fleet: ${worker.name} is still on auto-deploy — stopped`);
  variables.CONVERTLYFT_DEPLOYED_SHA = '${{RAILWAY_GIT_COMMIT_SHA}}';
  await gql(`mutation($i:VariableCollectionUpsertInput!){ variableCollectionUpsert(input:$i) }`, {
    i: { projectId: PROJECT, environmentId: envId, serviceId: id, variables, skipDeploys: true },
  });
  await gql(
    `mutation($s:String!,$e:String!,$i:ServiceInstanceUpdateInput!){ serviceInstanceUpdate(serviceId:$s, environmentId:$e, input:$i) }`,
    {
      s: id,
      e: envId,
      i: {
        startCommand: hold ? `echo held: ${worker.name} is created but not switched on` : worker.start,
        // Always on: no schedule. A schedule would make Railway run it as a cron and stop it between runs.
        cronSchedule: null,
        restartPolicyType: worker.restartPolicyType,
        // CVL-825: the step in hand finishes after a deploy's SIGTERM (railway-workers.mjs).
        drainingSeconds: worker.drainingSeconds,
        // Review of #2323: the old worker claims until the web flips; a job never overlaps (it would run twice).
        overlapSeconds: worker.overlapSeconds,
      },
    },
  );
  console.log(`    configured; NOT deployed — it deploys only with deploy-prod, at the sha that run ships`);
}

if (!apply) console.log('\nPLAN ONLY — nothing was sent. Re-run with --apply.');
