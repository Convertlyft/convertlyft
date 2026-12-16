/**
 * THE OPS ALERT RULES, as pure functions (admin module A8; decisions doc §8,
 * Q11, R20, R21). No database and no network: ops-alerter.ts reads the facts,
 * these decide what is wrong and what to say, and ops-alerter.ts writes the
 * state and sends.
 *
 * TWO KINDS OF RULE.
 *  - Conditions (a missed job, a failing job, rollup lag, a site stuck
 *    building, a provider key refused, spend over the owner's threshold, ingest
 *    stopped) open an INCIDENT: one message when it starts, one escalation if it
 *    is still true after 60 minutes, one recovery message when it clears. The
 *    dedup key is rule + subject + the failing set, so a different set of
 *    failing sites is a new incident (the old one closes silently as
 *    superseded), and the same set never messages twice.
 *  - Events (a new error fingerprint, an email bounce or complaint, a refund or
 *    dispute, repeated admin refusals) message once per batch of new rows.
 *  - Pages, the spine (write path failing, error rate, site volume drop;
 *    ops-alerts-spine.ts) send first and write after, so a database that
 *    refuses writes still pages. Their state is their own fires.
 *
 * WHAT A MESSAGE MAY CARRY (R21): counts, opaque ids (job names, workspace ids,
 * fingerprints, row ids) and the admin.convertlyft.example link. Never a customer
 * name, a site's domain, an email address or an IP. One exception (CVL-863 B3, owner 10 Nov): a finding's `names`
 * (site id prefix → domain) is written in by the Telegram sender only (ops-telegram.ts withNames); the text the CVA hook
 * posts and ops_alert_fires keeps still names the site by its prefix.
 *
 * EVERY NUMBER HERE IS SOURCED: 15 min / 900 s / 2 runs / 60 min are the
 * decisions doc §8; per-job windows come from job-registry.mjs (same rules);
 * 12 hours of silence is watch-rules.ts's own "tag gone quiet" rule; "repeated"
 * refusals means more than one. The spend threshold is the owner's and has no
 * default.
 */
import {
  ESCALATE_MINUTES,
  FAILED_RUNS_IN_A_ROW,
  ROLLUP_MAX_LAG_SECONDS,
  alertWindowMinutes,
  inMarkerGrace,
  type RegistryRow,
} from './job-registry.mjs';

// The Alerts tab (staging/api/admin/alerts.mjs) reads the registry and the bot
// state through this one bundle.
export { JOB_REGISTRY, registryCounts, registryRows } from './job-registry.mjs';
export { alertHookConnected, opsBotConnected } from './ops-telegram';
import { CHECK_RULES, DEFAULT_PLATFORM_SPEND_USD, SIGNAL_RULES } from './ops-alerts-checks';
import { decodeTrialToken } from './origin-trial';
import { failureClauses } from './platform-sinks';

export const ADMIN_ALERTS_URL = 'https://admin.convertlyft.example/app/admin#/alerts';

/** The alerter's own cadence is 5 minutes; its look-back for "recent" is three ticks (§8). */
export const RECENT_MINUTES = alertWindowMinutes('*/5 * * * *') as number;

/** watch-rules.ts QUIET_HOURS: twelve hours of nothing is a tag gone quiet. Applied platform-wide. */
export const INGEST_QUIET_HOURS = 12;

/** "Repeated": more than one refusal inside the recent window. */
export const REPEATED_REFUSALS = 2;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 */
export const BIG_SITE_SESSIONS = 100_000;
/* [removed when published: a note that named a real site or a private business detail] */
export const BIG_SITE_BUILD_MAX_HOURS = 6;
/** CVL-863 B2: the after-crawl insight check's job_runs name (scripts/insight/after-crawl.ts writes it). Not a registry
 *  job: it runs inside page-types' pass, with no schedule of its own, so only big_site_job_failed reads it. */
export const AFTER_CRAWL_JOB = 'insights-after-crawl';

/** How many ids a message lists before it says "and N more". A display limit, not a threshold. */
const MAX_IDS = 5;

// THE SPINE (PR1, owner-approved 2026-10-16, after the 10-16 silent loss). Pages that go out
// BEFORE the alerter writes anything: that night the 01:30, 01:35, 01:45 and 02:00 runs left no
// marker at all (their writes were refused) and 01:40's was 'failed'. The
// numbers are the owner's: a write-path class pages on the first hit and again at 10 new errors
// a tick; a known fingerprint growing by 20 inside 15 min re-alerts at most once per 6 h; a site
// with 300+ events in the trailing hour whose last 10 min is under half its trailing-60-min
// 10-minute mean on 2 ticks in a row pages. Trailing, not same-slot-last-week: the volume
// regime changed ~150x on 2026-10-15 12:00.
export const WRITE_PATH_REPAGE_DELTA = 10;
export const RATE_MIN_GROWTH = 20;
export const RATE_WINDOW_MINUTES = 15;
export const RATE_COOLDOWN_HOURS = 6;
/**
 * The volume rule's floor, in VISITS (CVA-11): distinct visits per 5-minute bucket, summed over the trailing
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * 950–1,220 an hour; night 22Z 443, 23Z 323, 01Z 316 (out); 21Z 582 and 02Z 632 stay judged, where it takes a
 * real halving of visits, not a CVA-11-sized dip, to page.
 */
export const DROP_MIN_PER_HOUR = 500;
export const DROP_SHARE = 0.5;
/** Snapshots kept, and how far back a fingerprint counts as recent enough to snapshot. */
export const SNAPSHOT_KEEP_HOURS = 30; // PR4: 30, so at 04:00 UTC yesterday's 00:00 snapshot is still there
/**
 * Judged and recorded (fires with delivery 'recorded', counted in the daily summary), never
 * sent (release coordinator, 2026-10-16). On the real data the volume rule alone would have
 * paged at 2026-10-15 21:05 and 2026-10-16 01:00 outside the incident; PR4 adds the dual
 * baseline (trailing 60 min AND the same slot 24 h earlier) and promotes it.
 */
export const RECORD_ONLY_RULES: ReadonlySet<string> = new Set([]); // PR4 promoted site_volume_drop (dual baseline).

/** The four write-path message classes, by the words Postgres uses. */
const CLASSES: Array<[string, RegExp]> = [
  ['read-only transaction', /read-only transaction/i],
  ['permission denied', /permission denied/i],
  ['missing relation', /relation .* does not exist/i],
  ['idle-in-transaction', /idle-in-transaction/i],
];

/** The write-path class an error message belongs to, or null. A label, never the message. */
export function errorClass(message: string | null | undefined): string | null {
  return CLASSES.find(([, re]) => re.test(String(message ?? '')))?.[0] ?? null;
}

/** "read-only transaction on POST /api/ingest (web)": class or type, route, service. No values. */
export function errorSubject(e: { service: string; type?: string; message?: string; method?: string | null; route?: string | null }): string {
  const what = errorClass(e.message) ?? e.type ?? 'error';
  if (!e.route) return `${what} in ${e.service}`;
  return `${what} on ${e.method ? `${e.method} ` : ''}${e.route} (${e.service})`;
}

export type ConditionRule =
  | 'job_missed'
  | 'job_stale'
  | 'job_failing'
  | 'rollup_lag'
  | 'rollup_stuck_building'
  | 'big_site_job_failed'
  | 'big_site_build_long'
  | 'provider_key_failing'
  | 'platform_spend_over'
  | 'ingest_stopped';
export type EventRule = 'new_error_fingerprint' | 'email_bounce_complaint' | 'refund_dispute' | 'admin_refusals';
export type SpineRule = 'write_path_errors' | 'error_rate' | 'site_volume_drop';
export type RuleId = ConditionRule | EventRule | SpineRule | 'daily_summary';

/**
 * CVL-379 (owner, 2026-10-17): how fast a page needs a person. Fixed per rule, never set by a model.
 *   P1  act now: customer data lost or money wrong. Telegram says ACT NOW, investigation at once.
 *   P2  today: a feature broken, costs rising, or a possible attack.
 *   P3  this week: late, or one new error.
 * [removed when published: a note that named a real site or a private business detail]
 */
export type Priority = 'P1' | 'P2' | 'P3';

export const RULE_PRIORITY: Readonly<Record<string, Priority>> = Object.freeze({
  write_path_errors: 'P1', ingest_stopped: 'P1', site_volume_drop: 'P1', provider_key_failing: 'P1',
  refund_dispute: 'P1', plan_change_stuck: 'P1', stripe_key_mode: 'P1', stripe_webhook_live: 'P1', stripe_webhook_live_bad_signature: 'P1',
  // [removed when published: a note that named a real site or a private business detail]
  ingest_canary: 'P1', canary_db_unreachable: 'P1', alerter_silent: 'P2',
  job_failing: 'P2', job_stale: 'P2', error_rate: 'P2', rollup_stuck_building: 'P2', platform_spend_over: 'P2',
  big_site_job_failed: 'P2', big_site_build_long: 'P2', // CVL-863 B1, B5
  weekly_check_stale: 'P2', // CVL-921 S7: a busy site the weekly check has not reached for over 8 days
  rollup_days_behind: 'P2', // CVL-866: a site's day rows stalled; its long reads fall back to the hour rows
  rollup_day_timeouts: 'P2', // CVL-866: day builds past their timeout in the day, two runs in a row
  workspace_spend_spike: 'P2', email_failed: 'P2', vendor_errors: 'P2', admin_refusals: 'P2',
  cross_workspace_refusals: 'P2', ssrf_refusals: 'P2', token_mint_volume: 'P2', read_refused: 'P2',
  action_cost_over_label: 'P2', absorbed_cost_high: 'P2',
  jev_calibration_cost_high: 'P2', jev_calibration_off_day: 'P2', // CVL-938 (owner Q-208 A)
  endpoint_broken: 'P2', // CVL-380
  rank_spend_quarter: 'P2', // CVL-388 S1: rank checks past a quarter of the step price
  cache_hit_low: 'P2', // CVL-442 S12: move the database compute up one size
  old_browser_ramp: 'P2', // CVL-691 r2: a browser's baseline pushed again within 14 days (a possible attack)
  job_missed: 'P3', seo_todos_stale: 'P3', rollup_lag: 'P3', new_error_fingerprint: 'P3', email_bounce_complaint: 'P3',
  seo_plan_writes_failing: 'P3', brief_quality: 'P3', webmcp_trial_expiring: 'P3', heatmap_nothing_captured: 'P3', forms_guard: 'P3', rollup_parity_slow: 'P3',
  room_slow: 'P2', // CVL-966: a dashboard room's p95 at or over 4 s on one site, two days running
  db_size_weekly: 'P3', // CVL-965: a table's indexes together over 1.25× the table, corpus.blobs growth; once a week
  daily_summary: 'P3',
});

/** A rule missing from the table is P2: loud enough to be seen, never a false ACT NOW. */
export function priorityOf(rule: string): Priority {
  return RULE_PRIORITY[rule] ?? 'P2';
}

export interface RuleInfo {
  /** RuleId for the rules decided in this file; the check rules (ops-alerts-checks.ts) bring their own. */
  id: RuleId | string;
  name: string;
  kind: 'condition' | 'event' | 'page' | 'summary' | 'check';
  /** Spine PR4: 'page' sends to the ops bot; 'digest' is recorded and counted in the daily summary. */
  severity: 'page' | 'digest';
  /** CVL-379: RULE_PRIORITY's level, carried so the Alerts tab shows it beside the rule. */
  priority?: Priority;
  /** When it fires, in plain words, with its numbers and where they come from. */
  trigger: string;
}

const RULE_LIST: readonly RuleInfo[] = [
  { id: 'job_missed', name: 'Missed job', kind: 'condition', severity: 'page', trigger: 'A registered job has not run inside its window: three missed ticks for jobs faster than daily (15 min for a 5-minute job), 36 h for daily jobs, 192 h for weekly ones.' },
  { id: 'job_stale', name: 'No good run', kind: 'condition', severity: 'page', trigger: "A job runs, but its newest successful run is older than its window (a weekly job that failed once). A job that has not run at all is a missed job instead." },
  { id: 'job_failing', name: 'Job failing', kind: 'condition', severity: 'page', trigger: `The last ${FAILED_RUNS_IN_A_ROW} runs of a job failed. For the rollup, a different set of failing sites is a new alert.` },
  { id: 'rollup_lag', name: 'Rollup behind', kind: 'condition', severity: 'page', trigger: `The rollup's newest run reports lag over ${ROLLUP_MAX_LAG_SECONDS} s.` },
  { id: 'big_site_job_failed', name: 'Big site job failed', kind: 'condition', severity: 'page', trigger: `The newest run of a job failed or skipped a big site (${BIG_SITE_SESSIONS.toLocaleString('en-US')}+ visits): once per run, naming the site (job_runs detail, skipped_sites, failed_sites).` },
  { id: 'big_site_build_long', name: 'Big site building too long', kind: 'condition', severity: 'page', trigger: `A big site's rollup has been building for over ${BIG_SITE_BUILD_MAX_HOURS} h since its build goal (rollup_state.build_as_of): once per build.` },
  { id: 'rollup_stuck_building', name: 'Site stuck building', kind: 'condition', severity: 'page', trigger: 'A site\'s rollup is still "building" and has not moved for 15 min (three missed rollup ticks).' },
  { id: 'provider_key_failing', name: 'Provider key failing', kind: 'condition', severity: 'page', trigger: `A paid vendor answered 401 or 403 in the last ${RECENT_MINUTES} min (vendor_calls).` },
  { id: 'platform_spend_over', name: 'Platform spend over threshold', kind: 'condition', severity: 'page', trigger: `Today's platform vendor spend (UTC day) is over the owner's threshold; $${DEFAULT_PLATFORM_SPEND_USD} a day when none is set.` },
  { id: 'ingest_stopped', name: 'Ingest stopped', kind: 'condition', severity: 'page', trigger: `No event has reached us from any site for ${INGEST_QUIET_HOURS} h (the per-site "tag gone quiet" rule, platform-wide).` },
  { id: 'new_error_fingerprint', name: 'New error', kind: 'event', severity: 'page', trigger: 'A platform error fingerprint is seen for the first time (platform_errors).' },
  { id: 'email_bounce_complaint', name: 'Email bounce or complaint', kind: 'event', severity: 'page', trigger: 'Resend reports a bounce or a complaint (email_log).' },
  { id: 'refund_dispute', name: 'Refund or dispute', kind: 'event', severity: 'page', trigger: 'Stripe reports a refund or a dispute (the A5 money proposals, once that slice is live).' },
  { id: 'admin_refusals', name: 'Repeated admin refusals', kind: 'event', severity: 'page', trigger: `${REPEATED_REFUSALS} or more refused admin requests in ${RECENT_MINUTES} min (admin_refusals).` },
  { id: 'write_path_errors', name: 'Write path failing', kind: 'page', severity: 'page', trigger: `A read-only transaction, permission denied, missing relation or idle-in-transaction error on a POST route or a job: pages on the first hit, again at ${WRITE_PATH_REPAGE_DELTA} new errors in one tick, and recovers after ${RECENT_MINUTES} quiet minutes (platform_errors).` },
  { id: 'error_rate', name: 'Error rate', kind: 'page', severity: 'page', trigger: `A fingerprint grows by ${RATE_MIN_GROWTH} or more inside ${RATE_WINDOW_MINUTES} min; at most once per ${RATE_COOLDOWN_HOURS} h per fingerprint (platform_errors + ops_alert_error_counts).` },
  { id: 'site_volume_drop', name: 'Site volume drop', kind: 'page', severity: 'page', trigger: `A site with ${DROP_MIN_PER_HOUR}+ visits in the trailing hour (distinct visits per 5 min, bot-filtered events left out) sends under ${DROP_SHARE * 100}% of its trailing-60-min 10-minute mean in the last 10 min, AND under ${DROP_SHARE * 100}% of the same 10 min yesterday, on 2 ticks in a row; with no busy hour yesterday, the trailing mean alone on 3 ticks. Recovers when back over half its trailing mean (events_v2, counted in visits).` },
  { id: 'daily_summary', name: 'Daily summary', kind: 'summary', severity: 'page', trigger: "08:00 Dubai (04:00 UTC), covering yesterday's UTC day." },
  // Spine PR4: the check rules, listed here so the Alerts tab shows every rule from one list.
  ...CHECK_RULES.map((r): RuleInfo => ({ id: r.id, name: r.name, kind: 'check', severity: r.severity, trigger: r.trigger })),
  ...SIGNAL_RULES.map((r): RuleInfo => ({
    id: r.id, name: r.name, kind: 'check', severity: 'page',
    trigger: `${r.min === 1 ? 'The first' : `${r.min} or more`} ${r.what} in ${r.windowMinutes} min (platform_errors signals).`,
  })),
];

export const RULES: readonly RuleInfo[] = RULE_LIST.map((r) => ({ ...r, priority: priorityOf(r.id) }));

const NAME = Object.fromEntries(RULES.map((r) => [r.id, r.name])) as Record<RuleId, string>;

// ── facts in ────────────────────────────────────────────────────────────────

export interface RunFact {
  ranAt: string;
  outcome: 'ok' | 'failed';
  counts?: Record<string, unknown> | null;
  detail?: string | null;
}

export interface JobFacts {
  entry: RegistryRow;
  /** Newest first; at least the last FAILED_RUNS_IN_A_ROW finished runs when there are that many. */
  runs: RunFact[];
  /** CVL-388 S0: the newest ok run (null = never); undefined = not read, so no job_stale finding. */
  lastOkAt?: string | null;
}

export interface ConditionFacts {
  now: Date;
  jobs: JobFacts[];
  /** Rollup sites with status 'building': id and when the state row last moved; held = waiting for 02–04 UTC to
   *  rebuild a moved rule version (CVL-485: a ready site with held_since, its time from then, or one draining). */
  building: Array<{ workspaceId: string; updatedAt: string; held?: boolean; buildAsOf?: string | null }>;
  /** CVL-582 S17c: sites the rollup writer keeps from a rebuild because these months of their events are dropped. */
  archiveHeld?: Array<{ workspaceId: string; months: string[] }>;
  /** 401/403 answers in the recent window, per vendor. */
  keyFailures: Array<{ vendor: string; calls: number }>;
  spend: { todayUsd: number; thresholdUsd: number | null };
  /** Whether any site sent an event in the last INGEST_QUIET_HOURS; null = could not read it (no alert). */
  eventsInQuietWindow: boolean | null;
  /** CVL-863: every site, its domain (site_url's host, no www.) and visits; undefined = not read (no big-site rule). */
  sites?: Array<{ workspaceId: string; domain: string | null; sessionsTotal: number }>;
  /** CVL-863 B2: the newest FAILED insights-after-crawl run in the last day (AFTER_CRAWL_JOB); null = none, undefined = not read. */
  afterCrawl?: RunFact | null;
}

export interface Finding {
  rule: ConditionRule;
  grp: string;
  dedupKey: string;
  /** The body line: counts and opaque ids only. */
  text: string;
  escalateMinutes: number;
  detail: Record<string, unknown>;
  /** CVL-863 B3: site id prefix → domain, for the Telegram sender only (AlertMeta.names). */
  names?: Record<string, string>;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** The workspace ids a rollup run's detail names ("<ws>: <error>; <ws>: <error>"), sorted, unique. */
export function failingSites(detail: string | null | undefined): string[] {
  return [...new Set((String(detail ?? '').match(UUID) ?? []).map((s) => s.toLowerCase()))].sort();
}

/** CVL-863: a site in a message is its 8-character id prefix. */
export const sitePrefix = (id: string): string => id.slice(0, 8).toLowerCase();

/** CVL-863: the sites a run names as failed: ids in a failed run's detail, counts.skipped_sites (insight-weekly) and
 *  counts.failed_sites (insights-after-crawl). Full ids, lower case, sorted, unique. */
export function runSites(run: RunFact | null | undefined): string[] {
  if (!run) return [];
  const counts = run.counts ?? {};
  const skipped = Array.isArray(counts.skipped_sites) ? counts.skipped_sites.map((s) => String((s as { workspace?: unknown })?.workspace ?? '')) : [];
  const failed = Array.isArray(counts.failed_sites) ? counts.failed_sites.map(String) : [];
  const ids = [...(run.outcome === 'failed' ? failingSites(run.detail) : []), ...skipped, ...failed].filter((id) => UUID_ONE.test(id));
  return [...new Set(ids.map((s) => s.toLowerCase()))].sort();
}
const UUID_ONE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A site's domain for Telegram: its URL's host without `www.`; null when there is none to read. */
export function domainOf(url: string | null): string | null {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, '') || null : null;
  } catch {
    return null;
  }
}

/** CVL-863 B3: prefix → domain for these sites, those with a domain. */
function namesOf(ids: readonly string[], sites: ConditionFacts['sites']): Record<string, string> {
  const domain = new Map((sites ?? []).map((s) => [s.workspaceId.toLowerCase(), s.domain]));
  return Object.fromEntries(ids.flatMap((id) => {
    const d = domain.get(id.toLowerCase());
    return d ? [[sitePrefix(id), d]] : [];
  }));
}

export function listIds(ids: readonly string[]): string {
  const shown = ids.slice(0, MAX_IDS).join(', ');
  return ids.length > MAX_IDS ? `${shown} and ${ids.length - MAX_IDS} more` : shown;
}

/** "23 min", "5 h 10 min", "3 d 2 h" — rounded down, never more time than passed. */
export function duration(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

function jobFindings(job: JobFacts, now: Date, sitesRead?: ConditionFacts['sites']): Finding[] {
  const { entry, runs } = job;
  const out: Finding[] = [];
  const window = entry.windowMinutes;
  const newest = runs[0];
  const label = `${entry.job} (${entry.host})`;
  if (window !== null) {
    const age = newest ? now.getTime() - Date.parse(newest.ranAt) : Infinity;
    // Never ran, but the marker is new: not missed until markerSince + window.
    if (age > window * 60000 && !(newest === undefined && inMarkerGrace(entry, window, now))) {
      out.push({
        rule: 'job_missed', grp: `job_missed:${entry.job}`, dedupKey: `job_missed:${entry.job}`,
        escalateMinutes: entry.escalateMinutes,
        text: newest
          ? `${label} has not run for ${duration(age)} (window ${duration(window * 60000)}). Last run ${newest.ranAt}.`
          : `${label} has never recorded a run (window ${duration(window * 60000)}).`,
        detail: { job: entry.job, host: entry.host, last_run: newest?.ranAt ?? null, window_minutes: window },
      });
    }
  }
  const lastN = runs.slice(0, FAILED_RUNS_IN_A_ROW);
  if (lastN.length === FAILED_RUNS_IN_A_ROW && lastN.every((r) => r.outcome === 'failed')) {
    // CVL-863 B3: every job names its failing sites (was the rollup only), by prefix; Telegram writes in the domain.
    const sites = runSites(newest);
    out.push({
      rule: 'job_failing', grp: `job_failing:${entry.job}`, dedupKey: `job_failing:${entry.job}:${sites.join(',')}`,
      escalateMinutes: entry.escalateMinutes,
      text: `${label}: the last ${FAILED_RUNS_IN_A_ROW} runs failed.${sites.length ? ` Failing sites (${sites.length}): ${listIds(sites.map(sitePrefix))}.` : ''}`,
      detail: { job: entry.job, host: entry.host, sites, last_run: newest?.ranAt ?? null },
      names: namesOf(sites, sitesRead),
    });
  }
  // CVL-388 S0: it runs, but nothing good came of it inside the window. A missed or failing job already paged.
  if (window !== null && newest && job.lastOkAt !== undefined && !out.length) {
    const okAge = job.lastOkAt ? now.getTime() - Date.parse(job.lastOkAt) : Infinity;
    if (okAge > window * 60000) {
      out.push({
        rule: 'job_stale', grp: `job_stale:${entry.job}`, dedupKey: `job_stale:${entry.job}`,
        escalateMinutes: entry.escalateMinutes,
        text: `${label} has had no successful run ${job.lastOkAt ? `for ${duration(okAge)}` : 'ever'} (window ${duration(window * 60000)}). `
          + `Last ok ${job.lastOkAt ?? 'never'}; last run ${newest.ranAt} ${newest.outcome}.`,
        detail: { job: entry.job, host: entry.host, last_ok: job.lastOkAt, last_run: newest.ranAt, window_minutes: window },
      });
    }
  }
  if (entry.job === 'rollup' && newest) {
    const lag = Number(newest.counts?.lag_seconds);
    if (Number.isFinite(lag) && lag > ROLLUP_MAX_LAG_SECONDS) {
      out.push({
        rule: 'rollup_lag', grp: 'rollup_lag:rollup', dedupKey: 'rollup_lag:rollup', escalateMinutes: entry.escalateMinutes,
        text: `rollup is ${Math.floor(lag)} s behind (limit ${ROLLUP_MAX_LAG_SECONDS} s). Run ${newest.ranAt}.`,
        detail: { lag_seconds: lag, last_run: newest.ranAt },
      });
    }
  }
  return out;
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * (the boundary withNames uses), in a failed run's detail (funnel-daily, errors-snapshot) and, on any run, in
 * funnel-daily's counts.recount_cut ('<ws8> <day>') and counts.belt_cut ('<ws8> from <day>'): days it could not count.
 */
function prefixedSites(run: RunFact, big: ReadonlySet<string>): string[] {
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  // [removed when published: a note that named a real site or a private business detail]
  const text = [...(run.outcome === 'failed' ? failureClauses(String(run.detail ?? '')) : []), ...list(run.counts?.recount_cut), ...list(run.counts?.belt_cut)]
    .join('\n').toLowerCase();
  return [...big].filter((id) => new RegExp(`(?<![0-9a-z_-])${sitePrefix(id)}(?![0-9a-z_-])`).test(text));
}

/** A held site gets its night: 02–04 UTC comes round within 24 h, plus the two hours of the window. */
const HELD_AFTER_MS = 26 * 3_600_000;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * new run or a new build is a new dedup key. Nothing without the site list (`sites` undefined).
 */
function bigSiteFindings(f: ConditionFacts): Finding[] {
  if (!f.sites) return [];
  const big = new Set(f.sites.filter((s) => s.sessionsTotal >= BIG_SITE_SESSIONS).map((s) => s.workspaceId.toLowerCase()));
  const out: Finding[] = [];
  // Both runs jobFacts loads (Bugs Lead LOW, Orch delta 10 Nov): a failed run with an ok run after it, both between two
  // ticks, still pages; its key is per run, so a run pages once.
  const runs = f.jobs.flatMap((j) => j.runs.map((run) => ({ label: `${j.entry.job} (${j.entry.host})`, job: j.entry.job, run })));
  if (f.afterCrawl) runs.push({ label: `${AFTER_CRAWL_JOB} (railway, in page-types)`, job: AFTER_CRAWL_JOB, run: f.afterCrawl });
  for (const { label, job, run } of runs) {
    if (!run) continue;
    const named = new Set([...runSites(run), ...prefixedSites(run, big)]);
    const sites = [...big].filter((id) => named.has(id)).sort();
    if (!sites.length) continue;
    out.push({
      rule: 'big_site_job_failed', grp: `big_site_job_failed:${job}`, dedupKey: `big_site_job_failed:${job}:${run.ranAt}`,
      escalateMinutes: Number.POSITIVE_INFINITY,
      text: `${label} failed on big site(s) ${listIds(sites.map(sitePrefix))} in its run of ${run.ranAt}.`,
      detail: { job, sites, run: run.ranAt },
      names: namesOf(sites, f.sites),
    });
  }
  // B5: build_as_of is the build's goal, fixed until it is ready (rollup-writer.mjs: hi = the run's now - LAG when the
  // build began), so now - build_as_of is the build's age. ponytail: it over-reads by LAG (minutes); a building_since
  // column is the exact clock, if that ever matters. A draining site (build_as_of null) is the held rule's, not this.
  for (const b of f.building) {
    const site = b.workspaceId.toLowerCase();
    if (!big.has(site) || !b.buildAsOf) continue;
    const age = f.now.getTime() - Date.parse(b.buildAsOf);
    if (!(age > BIG_SITE_BUILD_MAX_HOURS * 3_600_000)) continue;
    out.push({
      rule: 'big_site_build_long', grp: `big_site_build_long:${sitePrefix(site)}`, dedupKey: `big_site_build_long:${sitePrefix(site)}:${b.buildAsOf}`,
      escalateMinutes: Number.POSITIVE_INFINITY,
      text: `Big site ${sitePrefix(site)} has been building its rollups for ${duration(age)} (goal ${b.buildAsOf}), over ${BIG_SITE_BUILD_MAX_HOURS} h. Its rooms read raw until it is ready.`,
      detail: { site, build_as_of: b.buildAsOf, max_hours: BIG_SITE_BUILD_MAX_HOURS },
      names: namesOf([site], f.sites),
    });
  }
  return out;
}

/** Every condition that is true right now. */
export function evaluateConditions(f: ConditionFacts): Finding[] {
  const out: Finding[] = [...f.jobs.flatMap((j) => jobFindings(j, f.now, f.sites)), ...bigSiteFindings(f)];
  const rollup = f.jobs.find((j) => j.entry.job === 'rollup')?.entry;
  const stuckAfter = (rollup?.windowMinutes ?? RECENT_MINUTES) * 60000;
  // CVL-582 S17c: a site kept for an archived month has its own finding below, one per site, never these two.
  const kept = new Set((f.archiveHeld ?? []).map((a) => a.workspaceId.toLowerCase()));
  const stuck = f.building
    .filter((b) => !kept.has(b.workspaceId.toLowerCase()))
    .filter((b) => !b.held && f.now.getTime() - Date.parse(b.updatedAt) > stuckAfter)
    .map((b) => b.workspaceId.toLowerCase())
    .sort();
  if (stuck.length) {
    out.push({
      rule: 'rollup_stuck_building', grp: 'rollup_stuck_building', dedupKey: `rollup_stuck_building:${stuck.join(',')}`,
      escalateMinutes: ESCALATE_MINUTES,
      text: `${stuck.length} site(s) stuck "building" with no progress for over ${duration(stuckAfter)}: ${listIds(stuck)}.`,
      detail: { sites: stuck },
    });
  }
  // CVL-485: held for a moved rule version past a whole night: the 02–04 UTC drain did not finish (or never ran).
  const held = f.building
    .filter((b) => !kept.has(b.workspaceId.toLowerCase()))
    .filter((b) => b.held && f.now.getTime() - Date.parse(b.updatedAt) > HELD_AFTER_MS)
    .map((b) => b.workspaceId.toLowerCase())
    .sort();
  if (held.length) {
    out.push({
      rule: 'rollup_stuck_building', grp: 'rollup_held', dedupKey: `rollup_held:${held.join(',')}`,
      escalateMinutes: ESCALATE_MINUTES,
      text: `${held.length} site(s) held for a moved rule version for over ${duration(HELD_AFTER_MS)}, past a 02–04 UTC window: ${listIds(held)}. They read raw until rebuilt.`,
      detail: { sites: held },
    });
  }
  for (const a of f.archiveHeld ?? []) {
    const site = a.workspaceId.toLowerCase();
    out.push({
      rule: 'rollup_stuck_building', grp: `rollup_archive_hold:${site}`, dedupKey: `rollup_archive_hold:${site}:${a.months.join(',')}`,
      escalateMinutes: ESCALATE_MINUTES,
      text: `Site ${site} is kept from a rollup rebuild: its events for ${a.months.join(', ')} are archived. Restore them `
        + `(scripts/events-export.ts restore) and the next 02–04 UTC rebuilds it; until then it reads the rollups it has.`,
      detail: { site, months: a.months },
    });
  }
  const keys = f.keyFailures.filter((k) => k.calls > 0).sort((a, b) => a.vendor.localeCompare(b.vendor));
  if (keys.length) {
    out.push({
      rule: 'provider_key_failing', grp: 'provider_key_failing', dedupKey: `provider_key_failing:${keys.map((k) => k.vendor).join(',')}`,
      escalateMinutes: ESCALATE_MINUTES,
      text: `Refused with 401/403 in the last ${RECENT_MINUTES} min: ${keys.map((k) => `${k.vendor} ${k.calls} call(s)`).join(', ')}.`,
      detail: { vendors: Object.fromEntries(keys.map((k) => [k.vendor, k.calls])) },
    });
  }
  if (f.spend.thresholdUsd !== null && f.spend.todayUsd > f.spend.thresholdUsd) {
    const day = f.now.toISOString().slice(0, 10);
    out.push({
      rule: 'platform_spend_over', grp: 'platform_spend_over', dedupKey: `platform_spend_over:${day}`,
      escalateMinutes: ESCALATE_MINUTES,
      text: `Platform vendor spend for ${day} (UTC) is $${f.spend.todayUsd.toFixed(2)}, over your threshold of $${f.spend.thresholdUsd.toFixed(2)}.`,
      detail: { day, spend_usd: f.spend.todayUsd, threshold_usd: f.spend.thresholdUsd },
    });
  }
  if (f.eventsInQuietWindow === false) {
    out.push({
      rule: 'ingest_stopped', grp: 'ingest_stopped', dedupKey: 'ingest_stopped', escalateMinutes: ESCALATE_MINUTES,
      text: `No event has reached us from any site in the last ${INGEST_QUIET_HOURS} h.`,
      detail: { quiet_hours: INGEST_QUIET_HOURS },
    });
  }
  return out;
}

// ── incidents: open, escalate, recover ──────────────────────────────────────

export interface OpenIncident {
  id: number;
  rule: string;
  grp: string;
  dedupKey: string;
  openedAt: string;
  notifiedAt: string | null;
  escalatedAt: string | null;
}

export type Action =
  | { type: 'open'; finding: Finding }
  | { type: 'supersede'; incident: OpenIncident; finding: Finding }
  | { type: 'renotify'; incident: OpenIncident; finding: Finding }
  | { type: 'escalate'; incident: OpenIncident; finding: Finding }
  | { type: 'touch'; incident: OpenIncident; finding: Finding }
  | { type: 'recover'; incident: OpenIncident };

/**
 * Spine PR4: a condition messages only once it holds on two ticks. The first tick opens the
 * incident without a word; a tick later (5 minutes, give or take seconds of jitter) it sends.
 */
export const CONFIRM_MINUTES = 4;

/**
 * What to do this run, given the open incidents and what is true now. One
 * open incident per group; the same key never messages twice; a cleared group
 * recovers (with a message only if its opening was sent).
 */
export function planActions(open: readonly OpenIncident[], findings: readonly Finding[], now: Date): Action[] {
  const byGrp = new Map(open.map((i) => [i.grp, i]));
  const seen = new Set<string>();
  const actions: Action[] = [];
  for (const finding of findings) {
    if (seen.has(finding.grp)) continue;
    seen.add(finding.grp);
    const incident = byGrp.get(finding.grp);
    if (!incident) actions.push({ type: 'open', finding });
    else if (incident.dedupKey !== finding.dedupKey) actions.push({ type: 'supersede', incident, finding });
    else if (!incident.notifiedAt) {
      const confirmed = now.getTime() - Date.parse(incident.openedAt) >= CONFIRM_MINUTES * 60000;
      actions.push({ type: confirmed ? 'renotify' : 'touch', incident, finding });
    }
    else if (!incident.escalatedAt && now.getTime() - Date.parse(incident.openedAt) >= finding.escalateMinutes * 60000) {
      actions.push({ type: 'escalate', incident, finding });
    } else actions.push({ type: 'touch', incident, finding });
  }
  for (const incident of open) if (!seen.has(incident.grp)) actions.push({ type: 'recover', incident });
  return actions;
}

const tail = `\n${ADMIN_ALERTS_URL}`;

export function openMessage(f: Finding): string {
  return `ALERT · ${NAME[f.rule]}\n${f.text}${tail}`;
}

export function escalateMessage(f: Finding, openedAt: string, now: Date): string {
  return `STILL FAILING after ${duration(now.getTime() - Date.parse(openedAt))} · ${NAME[f.rule]}\n${f.text}${tail}`;
}

export function recoverMessage(i: OpenIncident, now: Date): string {
  const subject = i.grp.includes(':') ? ` · ${i.grp.slice(i.grp.indexOf(':') + 1)}` : '';
  const name = NAME[i.rule as RuleId] ?? i.rule;
  return `RECOVERED · ${name}${subject}\nClear after ${duration(now.getTime() - Date.parse(i.openedAt))}.${tail}`;
}

// ── events ──────────────────────────────────────────────────────────────────

export interface NewErrorRow {
  fingerprint: string;
  service: string;
  type?: string;
  message?: string;
  count?: number;
  method?: string | null;
  route?: string | null;
}

export function newErrorsMessage(rows: NewErrorRow[]): string | null {
  if (!rows.length) return null;
  const services = [...new Set(rows.map((r) => r.service))].sort();
  const top = [...rows].sort((a, b) => (b.count ?? 0) - (a.count ?? 0))[0]!;
  const topLine = top.count ? `\nTop: ${errorSubject(top)}, ${top.count} hit(s).` : '';
  return `NEW · ${NAME.new_error_fingerprint}\n${rows.length} new error fingerprint(s) in ${services.join(', ')}: ${listIds(rows.map((r) => r.fingerprint))}.${topLine}${tail}`;
}

export function bouncesMessage(rows: Array<{ id: string; status: string; lane: string }>): string | null {
  if (!rows.length) return null;
  const bounced = rows.filter((r) => r.status === 'bounced').length;
  const complained = rows.filter((r) => r.status === 'complained').length;
  const lanes = [...new Set(rows.map((r) => r.lane))].sort();
  return `NEW · ${NAME.email_bounce_complaint}\n${bounced} bounced, ${complained} complained (lanes: ${lanes.join(', ')}). email_log ids: ${listIds(rows.map((r) => r.id))}.${tail}`;
}

export function refusalsMessage(rows: Array<{ reason: string }>): string | null {
  if (rows.length < REPEATED_REFUSALS) return null;
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.reason, (by.get(r.reason) ?? 0) + 1);
  const reasons = [...by.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, n]) => `${k} ${n}`);
  return `NEW · ${NAME.admin_refusals}\n${rows.length} refused admin requests in the last ${RECENT_MINUTES} min: ${reasons.join(', ')}.${tail}`;
}

export function moneyMessage(rows: Array<{ id: string; kind: string }>): string | null {
  if (!rows.length) return null;
  const kinds = [...new Set(rows.map((r) => r.kind))].sort();
  return `NEW · ${NAME.refund_dispute}\n${rows.length} refund/dispute proposal(s) to confirm or dismiss (${kinds.join(', ')}): ${listIds(rows.map((r) => r.id))}.${tail}`;
}

// ── the daily summary ───────────────────────────────────────────────────────

export interface SummaryFacts {
  day: string;
  jobsTotal: number;
  /** Registry jobs with a condition open right now. */
  jobsAlerting: number;
  runsOk: number;
  runsFailed: number;
  incidentsOpened: number;
  newErrors: number;
  emails: { sent: number; delivered: number; bounced: number; complained: number; failed: number };
  vendor: { calls: number; knownUsd: number; unknownCostCalls: number };
  refusals: number;
  events: number;
  /** PR4: digest fires (delivery 'recorded') opened that day, by rule. */
  digest?: Array<{ rule: string; n: number }>;
  /** CVL-400 row 16: onsets a rule's cooldown kept silent (recorded 'event' fires). */
  suppressed?: Array<{ rule: string; n: number }>;
  /** PR4: warning signals by their growth inside the day; a fingerprint whose growth is unknown is left out. */
  warnings?: Array<{ signal: string; n: number }>;
  /** CVL-966: the rooms' load times that day (room-speed-sql.mjs roomLines), or null when the read failed. */
  rooms?: string[] | null;
}

/** Yesterday's UTC day for a moment, as YYYY-MM-DD. */
export function yesterdayUtc(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1)).toISOString().slice(0, 10);
}

/* [removed when published: a note that named a real site or a private business detail] */
export const SUMMARY_HOUR_UTC = 4;

export function summaryMessage(s: SummaryFacts): string {
  return [
    `DAILY · ${s.day} (UTC day)`,
    `Jobs: ${s.jobsTotal - s.jobsAlerting} of ${s.jobsTotal} healthy now. Runs recorded: ${s.runsOk} ok, ${s.runsFailed} failed.`,
    `Alerts opened: ${s.incidentsOpened}. New error fingerprints: ${s.newErrors}.`,
    `Events received: ${s.events}.`,
    `Email: ${s.emails.sent} sent, ${s.emails.delivered} delivered, ${s.emails.bounced} bounced, ${s.emails.complained} complained, ${s.emails.failed} failed.`,
    `Vendor calls: ${s.vendor.calls}, $${s.vendor.knownUsd.toFixed(2)} where the vendor reported a cost; ${s.vendor.unknownCostCalls} with no cost reported.`,
    `Admin refusals: ${s.refusals}.`,
    ...(s.digest === undefined ? [] : [`Digest (recorded, not sent): ${s.digest.length ? s.digest.map((d) => `${d.rule} ${d.n}`).join(', ') : 'none'}.`]),
    ...(s.suppressed === undefined || s.suppressed.length === 0 ? [] : [`Suppressed (cooldown): ${s.suppressed.map((d) => `${d.rule} ${d.n}`).join(', ')}.`]),
    ...(s.warnings === undefined ? [] : [`Warnings: ${s.warnings.length ? s.warnings.slice(0, 8).map((w) => `${w.signal} ${w.n}`).join(', ') : 'none'}.`]),
    ...(s.rooms === undefined ? [] : s.rooms === null ? ['Rooms: not read.']
      : [`Rooms, p50/p95 ms as upper bucket edges (loads; at least: an instance that stops before its flush loses its counts; ! = p95 at or over 4 s):${s.rooms.length ? '' : ' none recorded.'}`, ...s.rooms]),
    ADMIN_ALERTS_URL,
  ].join('\n');
}

/**
 * CVL-388 (owner 2026-10-19): Chrome's WebMCP origin-trial token expires, and nothing else says so. The alerter reads
 * the token our live marketing script carries (WEBMCP_TRIAL_URL, once a day) and, from WEBMCP_RENEW_DAYS before its
 * own expiry claim, sends this once per UTC day until a renewed token is deployed. The token is never put in a message.
 */
export const WEBMCP_RENEW_DAYS = 14;
export const WEBMCP_TRIAL_URL = 'https://convertlyft.example/webmcp-trial.js';
export const WEBMCP_RENEW_ACTION = 'Renew the WebMCP trial token in Chrome Origin Trials, save it as WEBMCP_TRIAL_TOKEN in Vaultwarden';

/** The base64 origin-trial token in our built webmcp-trial.js (a string literal), or null. */
export function trialTokenIn(script: string): string | null {
  return /["']([A-Za-z0-9+/]{120,}={0,2})["']/.exec(script)?.[1] ?? null;
}

/** The alert's text when the token expires within WEBMCP_RENEW_DAYS (or already has), else null. */
export function webmcpTrialAlert(token: string | null, now: Date): string | null {
  const p = decodeTrialToken(token);
  if (!p) return null;
  const days = Math.floor((p.expiry.getTime() - now.getTime()) / 86_400_000);
  if (days > WEBMCP_RENEW_DAYS) return null;
  const when = p.expiry.toISOString().slice(0, 10);
  const lead = days < 0 ? `Chrome's WebMCP trial token EXPIRED on ${when}: the site's AI tools are off in Chrome.`
    : `Chrome's WebMCP trial token expires on ${when} (${days} ${days === 1 ? 'day' : 'days'} left).`;
  return `${lead} ${WEBMCP_RENEW_ACTION}; the next production deploy picks it up.`;
}
