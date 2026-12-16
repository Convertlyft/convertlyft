// THE ONE JOB REGISTRY (admin module A8; decisions doc §8, R20).
//
// Every scheduled job Convertlyft runs, with where it runs, its schedule, the
// window after which a missing run is an alert, and when an open alert
// escalates. Three readers, one list:
//   - the ops alerter (packages/db/src/ops-alerter.ts, a Vercel cron every 5 min),
//   - the admin Alerts tab (staging/api/admin/alerts.mjs),
//   - .github/workflows/cron-health.yml, through scripts/ci/job-registry.mjs.
//
// Plain JavaScript with no imports, so the cron-health step can read it with
// bare `node` before any `npm ci`, and esbuild can bundle it into staging.
// scripts/tests/job-registry.test.ts holds every entry equal to where the job
// is really scheduled: scripts/railway-fleet.mjs (Railway), staging/vercel.json
// (Vercel), the cron.schedule calls in supabase/migrations (pg_cron) and the
// [removed when published: a note that named a real site or a private business detail]
//
// [removed when published: a note that named a real site or a private business detail]
// crontab line (mautic-sync) + 4 Vercel crons (the 3 that were there and this
// slice's ops-alerter) + 3 pg_cron jobs. The decisions doc said 23 (17 + 3 + 3);
// lifecycle-email and metering-reconcile joined Railway the same day,
// mautic-sync was not counted, and the alerter is new.
//
// `marker` is how a run is seen: 'job_runs' (the job writes one job_runs row per
// run under `job`) or 'pg_cron' (read from cron.job_run_details through the
// definer function ops_cron_job_runs(), migration 0260).
//
// `markerSince` (optional) is when the job started writing its job_runs marker,
// or entered the registry if it is not installed yet: the merge commit's date
// on master, from git history, never a later date picked to hide a failure.
// A job with NO run of any outcome is not "missed" until markerSince + its
// window has passed (inMarkerGrace); after that "never ran" is red as before.
// A job that ran and failed gets no grace. Jobs with no markerSince wrote
// markers before A8 and have no grace at all.

/** Decisions doc §8: an open alert escalates once, at 60 minutes. */
export const ESCALATE_MINUTES = 60;

/** Decisions doc §8 (R20-window): the rollup's lag rule, 900 s = the 300 s floor + 2 ticks. */
export const ROLLUP_MAX_LAG_SECONDS = 900;

/** Decisions doc §8: "the last 2 runs failed". */
export const FAILED_RUNS_IN_A_ROW = 2;

/**
 * CVL-786 (Orch 2026-11-06): a run that did its work, for the "newest good run" reads: job_stale's last ok
 * (ops-alerter.ts), the Alerts tab's (staging admin-alerts-store.mjs, same text inline) and cron-health's sweep
 * liveness (livenessQuery below). An 'ok' run, or a 'failed' one marked partial (counts.partial: some units done,
 * some skipped; only insight-weekly writes it). It still reads failed: New error on the first, job_failing after two.
 * A run where every unit failed is not partial, so it still goes stale. Over job_runs rows (job, outcome, counts).
 */
export const DID_WORK_SQL = "(outcome = 'ok' or (outcome = 'failed' and counts->>'partial' = 'true'))";

const j = (job, host, service, cadence, marker = 'job_runs', markerSince) =>
  Object.freeze(markerSince ? { job, host, service, cadence, marker, markerSince } : { job, host, service, cadence, marker });

// The commits that started each marker (git log -S on this file and the writer).
/** c1d9b8ea, PR #531 (A8): markers added to watch-sweep, digest-cron (+weekly), rank-cron, operator-worker, billing-refill, crawl-webhooks, seo-flow, ops-alerter. */
const SINCE_A8 = '2026-10-11T22:39:54Z';
/** 2614eac8, PR #521 (0267): usage-counters. */
const SINCE_0267 = '2026-10-12T02:11:29Z';
/** 92776ef1, PR #536 (0269): events-archive (Railway service not created yet). */
const SINCE_0269 = '2026-10-12T04:43:07Z';
/** 4fb7dd4d, PR #540 (0270): billing-sweep (Vercel cron not deployed yet). */
const SINCE_0270 = '2026-10-12T08:21:50Z';
/** SPEED-SCALE-BUILD G6 (#558): swap-guardrails entered the registry (Railway service created after merge). */
const SINCE_G6 = '2026-10-12T22:08:03Z';
/** SPEED-SCALE-BUILD A5 (#544): route-timing entered the registry (Railway service created after merge). */
const SINCE_A5 = '2026-10-12T22:10:09Z';
/** SPEED-SCALE-BUILD E8 (0287): replay-friction entered the registry (Railway service created after merge). */
const SINCE_E8 = '2026-10-12T22:38:43Z';
/** SPEED-SCALE-BUILD E9 (0289): replay-picks entered the registry (Railway service created after merge). */
const SINCE_E9 = '2026-10-13T00:20:03Z';
/** Page types PT5 (0311): page-types entered the registry with its PR (Railway service created held after merge). */
const SINCE_PT5 = '2026-10-14T15:21:08Z';
/** Alerting spine PR2: ingest-canary entered the registry with its PR (Railway service created after merge). */
const SINCE_SPINE2 = '2026-10-16T04:20:00Z';
/** Shopify app slice 3 (0337): shopify-compliance entered the registry with its PR (Railway service created after merge). */
const SINCE_SHOPIFY_COMPLIANCE = '2026-10-15T19:19:25Z';
/** Pricing v2 V3 (0353): crawl-run-cleanup entered the registry with its PR (Railway service created after 0353 is applied). */
const SINCE_V3 = '2026-10-16T09:10:00Z';
/** Pricing v2 V8 (0357): account-retention entered the registry with its PR (Railway service created after 0357 is applied). */
const SINCE_V8 = '2026-10-16T17:10:00Z';
/** Alerting spine PR5: rollup-parity entered the registry with its PR (Railway service created after merge). */
const SINCE_PR5 = '2026-10-16T04:19:39Z';
/** CVL-921 S15: rollup-parity-weekly entered the registry with its PR's commit (872f72c4d); the Orchestrator moves this to
 *  the merge time, and the Railway service is created after merge. */
const SINCE_S15 = '2026-11-15T15:49:35Z';
/** CVL-388 S17 (0390): funnel-daily entered the registry with its PR (Railway service created after 0390 is applied). */
const SINCE_S17 = '2026-10-18T19:00:00Z';

/** CVL-499 S1b: replay-pack entered the registry with its PR (Railway service created after merge). */
const SINCE_S1B = '2026-10-27T17:00:00Z';
/** CVL-499 S1c (0501): erase-owed-sweep entered the registry with its PR's commit; the Orchestrator moves this to the
 *  merge time, and the Railway service is created after merge. */
const SINCE_S1C = '2026-10-29T04:00:58Z';

/** CVL-388 draft path B3: seo-briefs-tick entered the registry with its PR. */
const SINCE_B3 = '2026-10-20T14:10:00Z';
/** CVL-534: gsc-capture-new entered the registry with its PR; its Railway service is created after merge
 *  (the Orchestrator's step), so its first marker is due inside this + the daily window. */
const SINCE_534 = '2026-10-27T19:00:00Z';

/** CVL-519: the site-reviews Railway service was created held (no source, no deploy) on 2026-10-28 at 13:49:08Z, after
 *  0497 and 0498 were applied and #1712 merged. Until it is switched on it writes no marker, so the Jobs tab shows it
 *  as never run; once it runs it writes its marker even while site_reviews_make is off. */
const SINCE_CVL519 = '2026-10-28T13:49:08Z';

/**
 * CVL-486 (0492): errors-snapshot entered the registry with its PR (never a time in the future: cron-health-liveness).
 * The Railway service is created after 0492 is applied, merged and deployed; move this to that creation time then.
 */
const SINCE_0492 = '2026-10-28T09:15:00Z';
/** CVL-590 S6 (0524): the extra-visits Railway service was created 2026-11-01 (its createdAt, 11:52:14.430Z; owner: on or
 *  after Nov 1), so its first window starts there. */
const SINCE_CVL590 = '2026-11-01T11:52:14Z';
/** CVL-691 (0532): likely-bot-old-browser entered the registry with its PR (Railway service created after 0532 is applied). */
const SINCE_CVL691 = '2026-10-31T13:35:00Z';
/** CVL-846 S23b: the change-readings Railway service's creation time (created 2026-11-13 at prod push 6351b1792 with the
 *  owner's OK; Orchestrator read back), so its first window starts there. It entered the registry with #2545 (13:15Z). */
const SINCE_S23B = '2026-11-13T17:08:16Z';
/** CVL-889 S10: likely-bot-pileup entered the registry with its PR; moved to the Railway service's creation time once it exists. */
const SINCE_S10 = '2026-11-16T18:41:00Z';
/** CVL-994 (0606): the workbench visitor-day jobs entered the registry with their PR's commit; they are scheduled when
 *  0606 is applied (before the merge: apply, pin, merge), and the Orchestrator moves this to that apply time. */
const SINCE_CVL994 = '2026-11-23T19:46:20Z';

export const JOB_REGISTRY = Object.freeze([
  // Railway: scripts/railway-fleet.mjs FLEET, in its order.
  j('watch-sweep', 'railway', 'watch-sweep', '*/5 * * * *', 'job_runs', SINCE_A8),
  j('heatmap-sweep', 'railway', 'heatmap-capture', '30 3 * * *'),
  j('replay-sweep', 'railway', 'replay-sweep', '5 2 * * *'),
  // CVL-499 S1b: the rec1 packer through the day, hourly (02:25, 03:25, 05:25, 06:25 write a skip marker).
  j('replay-pack', 'railway', 'replay-pack', '25 * * * *', 'job_runs', SINCE_S1B),
  // CVL-499 S1c (0501): what GDPR erases still owe outside the database, hourly at :50 (fails on an item owed > 24 h).
  j('erase-owed-sweep', 'railway', 'erase-owed-sweep', '50 * * * *', 'job_runs', SINCE_S1C),
  j('digest-cron', 'railway', 'digest-cron', '0 6 * * *', 'job_runs', SINCE_A8),
  j('digest-cron-weekly', 'railway', 'digest-cron-weekly', '*/15 * * * *', 'job_runs', SINCE_A8), // S22: every 15 min; each site at its own Monday 07:30
  j('rank-cron', 'railway', 'rank-cron', '0 2 * * *', 'job_runs', SINCE_A8),
  j('operator-worker', 'railway', 'operator-worker', '30 4 * * 1', 'job_runs', SINCE_A8),
  j('insight-weekly', 'railway', 'insight-cron', '0 7 * * 1'),
  j('errors-forecast', 'railway', 'errors-forecast', '15 7 * * 1'),
  j('gsc-capture', 'railway', 'gsc-capture', '15 5 * * *'),
  j('gsc-capture-new', 'railway', 'gsc-capture-new', '20 2 * * *', 'job_runs', SINCE_534), // CVL-534: --new-only, the whole 02–04 window
  j('seo-google-facts', 'railway', 'seo-google-facts', '*/15 * * * *'),
  j('scan-report-email', 'railway', 'scan-report-email', '*/5 * * * *'),
  j('lifecycle-email', 'railway', 'lifecycle-email', '*/5 * * * *'),
  // CVL-933 (owner's quality first, Orch 16 Nov): a run writes its job_runs row when it ENDS, and one run can last
  // 4 min (BUDGET_MS, the last claim) + 15 min (a review's reads, READS_MS) + 6.6 min (the writer, at most 396 s
  // measured on 34 ready reviews 26 Oct-16 Nov) + 0.1 min (the print) = 25.7 min, so 30, not the 15 every five
  // minutes gives. Only this job; scripts/site-reviews.ts holds the same sum.
  Object.freeze({ ...j('site-reviews', 'railway', 'site-reviews', '*/5 * * * *', 'job_runs', SINCE_CVL519), windowMinutes: 30 }),
  j('token-expiry-email', 'railway', 'token-expiry-email', '20 * * * *'),
  j('seo-wall-experiment', 'railway', 'seo-wall-experiment', '50 4 * * *'),
  j('rollup', 'railway', 'rollup', '*/5 * * * *'),
  // [removed when published: a note that named a real site or a private business detail]
  j('errors-snapshot', 'railway', 'errors-snapshot', '*/5 * * * *', 'job_runs', SINCE_0492),
  // Spine PR5: yesterday's rollup vs raw, nightly.
  j('rollup-parity', 'railway', 'rollup-parity', '33 1 * * *', 'job_runs', SINCE_PR5),
  j('rollup-parity-weekly', 'railway', 'rollup-parity-weekly', '0 22 * * 0', 'job_runs', SINCE_S15),
  // CVL-388 S17: every saved funnel counted once a day (funnel_daily), 02–04 UTC.
  j('funnel-daily', 'railway', 'funnel-daily', '0 3 * * *', 'job_runs', SINCE_S17),
  j('seo-change-alerts', 'railway', 'seo-change-alerts', '*/15 * * * *'),
  j('seo-speed', 'railway', 'seo-speed', '*/5 * * * *'),
  j('metering-reconcile', 'railway', 'metering-reconcile', '5 0 * * *'),
  // 0267: the three meters per account per month, recounted daily just after UTC midnight.
  j('usage-counters', 'railway', 'usage-counters', '20 0 * * *', 'job_runs', SINCE_0267),
  // CVL-590 S6: the month's terms read daily at 23:55 UTC (the last run five minutes before the close), and the month
  // before charged from the 2nd (a report only until extra_visits_charge is on).
  j('extra-visits', 'railway', 'extra-visits', '55 23 * * *', 'job_runs', SINCE_CVL590),
  // CVL-691: yesterday's old-browser visits marked likely_bot, daily (a report only until likely_bot_old_browser is on).
  j('likely-bot-old-browser', 'railway', 'likely-bot-old-browser', '15 2 * * *', 'job_runs', SINCE_CVL691),
  // [removed when published: a note that named a real site or a private business detail]
  j('likely-bot-pileup', 'railway', 'likely-bot-pileup', '30 2 * * *', 'job_runs', SINCE_S10),
  // CVL-846 S23b (0587): each fix claim's figure read nightly into the verdict ledger; its own service, 06:30 UTC (owner 13 Nov).
  j('change-readings', 'railway', 'change-readings', '30 6 * * *', 'job_runs', SINCE_S23B),
  // 0269: the events archive — the database size nightly, partitions to Storage past the trigger.
  j('events-archive', 'railway', 'events-archive', '20 3 * * *', 'job_runs', SINCE_0269),
  // G6: owner tests' guardrails, every 15 minutes.
  j('swap-guardrails', 'railway', 'swap-guardrails', '*/15 * * * *', 'job_runs', SINCE_G6),
  // A5: p50/p95 per served route over the last 24 h (SPEED-SCALE-BUILD).
  j('route-timing', 'railway', 'route-timing', '40 0 * * *', 'job_runs', SINCE_A5),
  // E8: friction score per recording (SPEED-SCALE-BUILD).
  j('replay-friction', 'railway', 'replay-friction', '*/15 * * * *', 'job_runs', SINCE_E8),
  // E9: "What to watch", the day's three recordings (SPEED-SCALE-BUILD).
  j('replay-picks', 'railway', 'replay-picks', '15 21 * * *', 'job_runs', SINCE_E9),
  // PT5: the page type store's rules-only job, every five minutes.
  j('page-types', 'railway', 'page-types', '*/5 * * * *', 'job_runs', SINCE_PT5),
  // [removed when published: a note that named a real site or a private business detail]
  j('ingest-canary', 'railway', 'ingest-canary', '*/5 * * * *', 'job_runs', SINCE_SPINE2),
  // 0337: Shopify's mandatory compliance webhooks, processed hourly (Shopify allows 30 days).
  j('shopify-compliance', 'railway', 'shopify-compliance', '35 * * * *', 'job_runs', SINCE_SHOPIFY_COMPLIANCE),
  // Pricing v2 V3 (0353): the last 3 crawl runs per site are kept, older ones deleted in batches.
  j('crawl-run-cleanup', 'railway', 'crawl-run-cleanup', '40 1 * * *', 'job_runs', SINCE_V3),
  // Pricing v2 V8 (0357): closed accounts erased at 12 months, "Delete everything" on the next pass.
  j('account-retention', 'railway', 'account-retention', '*/15 * * * *', 'job_runs', SINCE_V8),
  // [removed when published: a note that named a real site or a private business detail]
  j('mautic-sync', 'ops-vps', 'mautic-sync', '20 6 * * *'),
  // Vercel crons: staging/vercel.json `crons`, by path.
  j('billing-refill', 'vercel', '/connect/billing/refill', '20 0 * * *', 'job_runs', SINCE_A8),
  j('crawl-webhooks', 'vercel', '/api/crawl-webhooks', '*/5 * * * *', 'job_runs', SINCE_A8),
  j('seo-flow', 'vercel', '/api/seo-flow', '*/5 * * * *', 'job_runs', SINCE_A8),
  // CVL-388 draft path B3: pressed briefs, every minute (staging/api/seo-briefs-tick.mjs).
  j('seo-briefs-tick', 'vercel', '/api/seo-briefs-tick', '*/1 * * * *', 'job_runs', SINCE_B3),
  j('ops-alerter', 'vercel', '/api/ops-alerts', '*/5 * * * *', 'job_runs', SINCE_A8),
  // 0270: dunning past the grace (billing-sweep.ts; its auto top-up executor was removed, CVL-388 S30).
  j('billing-sweep', 'vercel', '/connect/billing/sweep', '*/5 * * * *', 'job_runs', SINCE_0270),
  // pg_cron: the cron.schedule calls in supabase/migrations (0015/0216, 0018). 0303 (D4) unscheduled
  // 0016/0034's rollups-refresh: the Railway rollup job keeps those tables now.
  j('partman-maintenance', 'pg_cron', 'partman-maintenance', '0 3 * * *', 'pg_cron'),
  j('ledger-prune', 'pg_cron', 'ledger-prune', '30 3 * * 1', 'pg_cron'),
  // 0606 (CVL-994): the workbench's visitor-day tables. wb_visitor_day_off() unschedules all four (take them out here too).
  j('wb_visitor_day_refresh', 'pg_cron', 'wb_visitor_day_refresh', '*/15 * * * *', 'pg_cron', SINCE_CVL994),
  j('wb_visitor_day_nightly', 'pg_cron', 'wb_visitor_day_nightly', '37 9 * * *', 'pg_cron', SINCE_CVL994),
  j('wb_visitor_day_detector', 'pg_cron', 'wb_visitor_day_detector', '52 9 * * *', 'pg_cron', SINCE_CVL994),
  // Fails (and so alerts) when the daily detector had to fix a day older than 2 days, a site went 10 days without a whole
  // [removed when published: a note that named a real site or a private business detail]
  j('wb_visitor_day_detector_check', 'pg_cron', 'wb_visitor_day_detector_check', '20 10 * * *', 'pg_cron', SINCE_CVL994),
]);

/**
 * How often a cadence fires: { kind: 'minutes', every } for `*\/N * * * *`,
 * 'hourly' for `M * * * *`, 'daily' for `M H * * *`, 'weekly' for `M H * * D`.
 * Anything else is null: a schedule the alerter has no rule for must be decided,
 * not guessed (the registry test fails on it).
 */
export function cadenceOf(cron) {
  const f = String(cron).trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [min, hour, dom, month, dow] = f;
  if (dom !== '*' || month !== '*') return null;
  const every = /^\*\/(\d+)$/.exec(min);
  if (every && hour === '*' && dow === '*') return { kind: 'minutes', every: Number(every[1]) };
  if (!/^\d+$/.test(min)) return null;
  if (hour === '*' && dow === '*') return { kind: 'hourly' };
  if (!/^\d+$/.test(hour)) return null;
  if (dow === '*') return { kind: 'daily' };
  return /^\d$/.test(dow) ? { kind: 'weekly' } : null;
}

/**
 * The cron-health backstop window in hours — the workflow's own rule
 * (cron-health.yml "sweep liveness", 2026-10-06): 36 h for daily or faster
 * (one missed night of slack), 192 h for weekly (a missed Monday is red by
 * Tuesday's check).
 */
export function backstopHours(cron) {
  const c = cadenceOf(cron);
  if (!c) return null;
  return c.kind === 'weekly' ? 192 : 36;
}

/**
 * The alerter's window in minutes: how old the newest run may be before it is
 * a missed job.
 *   - Faster than daily: three missed ticks. Decisions doc §8 / R20-window set
 *     15 minutes for the 5-minute rollup ("3 missed ticks"); the same rule gives
 *     45 min for a 15-minute job and 3 h for an hourly one.
 *   - Daily and weekly: cron-health's 36 h / 192 h, unchanged.
 */
/** The job's missing-run window: its own (CVL-933, site-reviews) or the one its cadence gives. */
export function windowOf(entry) {
  return entry.windowMinutes ?? alertWindowMinutes(entry.cadence);
}

export function alertWindowMinutes(cron) {
  const c = cadenceOf(cron);
  if (!c) return null;
  if (c.kind === 'minutes') return 3 * c.every;
  if (c.kind === 'hourly') return 3 * 60;
  return backstopHours(cron) * 60;
}

/**
 * True while a job that has never recorded a run is still inside its first
 * window: now < markerSince + windowMinutes. False with no markerSince or no
 * window, so every other "never ran" stays red.
 */
export function inMarkerGrace(entry, windowMinutes, now) {
  if (!entry.markerSince || windowMinutes == null) return false;
  return now.getTime() < Date.parse(entry.markerSince) + windowMinutes * 60000;
}

/** The registry with each job's derived windows, as the tab and the alerter read it. */
export function registryRows() {
  return JOB_REGISTRY.map((e) => ({
    ...e,
    windowMinutes: windowOf(e),
    escalateMinutes: ESCALATE_MINUTES,
    backstopHours: backstopHours(e.cadence),
  }));
}

/** Counts by host, for the report and the tab ("27 jobs: 19 Railway, …"). */
export function registryCounts() {
  const out = { total: JOB_REGISTRY.length };
  for (const e of JOB_REGISTRY) out[e.host] = (out[e.host] ?? 0) + 1;
  return out;
}

const sqlText = (s) => `'${String(s).replace(/'/g, "''")}'`;

/**
 * cron-health's "sweep liveness" query, built from the registry: every job that
 * writes job_runs, on its backstop window. Same shape the workflow ran by hand
 * before A8 (newest = newest SUCCESSFUL run, newest_any carried alongside),
 * minus a job that has never run and is still inside markerSince + its window.
 */
export function livenessQuery() {
  const values = JOB_REGISTRY.filter((e) => e.marker === 'job_runs')
    .map((e) => `(${sqlText(e.job)}, ${backstopHours(e.cadence)}, ${e.markerSince ? `${sqlText(e.markerSince)}::timestamptz` : 'null::timestamptz'})`)
    .join(', ');
  return (
    `select coalesce(json_agg(json_build_object('job', j.job, 'max_hours', j.max_hours, 'newest', r.newest, ` +
    `'newest_any', r.newest_any, 'age_hours', round(extract(epoch from (now() - r.newest))/3600, 1)) order by j.job), '[]'::json) as stale ` +
    `from (values ${values}) as j(job, max_hours, marker_since) ` +
    `left join (select job, max(ran_at) filter (where ${DID_WORK_SQL}) as newest, max(ran_at) as newest_any from job_runs group by job) r ` +
    `on r.job = j.job where (r.newest is null or r.newest < now() - make_interval(hours => j.max_hours)) ` +
    // markerSince grace: no run of ANY outcome yet, and its first window has not passed.
    `and not (r.newest_any is null and j.marker_since is not null and now() < j.marker_since + make_interval(hours => j.max_hours))`
  );
}
