/**
 * CVL-74 / S11 — the Insight digest's SPEC: the PRD's detection defaults as
 * named code constants, the shape of every finding, and the day arithmetic
 * every detector shares (CVL-25 PRD "Digest").
 *
 * The engine that applies these lives in `digest-detectors.ts` and the table
 * they land in is `digest-store.ts`; this module deliberately imports nothing,
 * so the numbers a reviewer has to audit sit in one short file.
 *
 * THE DAY. Every window here is cut on `received_at` in UTC, because the day
 * the stage math is read from — `rollup_daily_stage_visitors` (migration 0016)
 * — is grouped by `(received_at at time zone 'UTC')::date`, and `issue_groups`
 * stamps `first_seen` from the same clock. Cutting the per-path detectors on
 * `occurred_at` instead would make "yesterday" mean two different things
 * inside one briefing.
 *
 * THE DATA SOURCE (PRD "Digest" — Data source). Stage-conversion math reads
 * the rollup MV. The per-path detectors (dead page, vitals regression) and the
 * entering-session floor read the raw partitions, because the 0016 MVs carry
 * no path dimension and no session count. Both stores exclude internal traffic
 * the same way (`is_internal = false`), so a rate and its own sample floor are
 * never drawn from different populations.
 *
 * NO FABRICATION. A detector that cannot compute its comparison emits nothing
 * — never a zero, never a placeholder. Findings carry the numbers that justify
 * them and no prose: the sentences are composed at read time (the web app's
 * `lib/digest-copy`), so the stored row stays evidence rather than wording.
 */

// --- PRD detection defaults, as code constants -------------------------------
// Tunable later; per-workspace overrides are explicitly out of scope.

/** Leak AND lift: the relative distance from the trailing mean that makes a
 *  transition worth a sentence. ONE constant, because the PRD defines lift as
 *  the symmetric positive case of leak (A4a) — two would let them drift. */
export const CONVERSION_RELATIVE_THRESHOLD = 0.2;

/** Entering sessions the reported day must carry before a transition may be
 *  judged at all. Counted from raw partitions. */
export const CONVERSION_MIN_ENTERING_SESSIONS = 50;

/** Days of history a conversion baseline looks back over, ending the day
 *  BEFORE the reported one — the day under judgement is never part of the
 *  normal it is judged against. */
export const TRAILING_DAYS = 7;

/** How much worse than its own trailing p75 a page has to get. */
export const VITALS_REGRESSION_RELATIVE_THRESHOLD = 0.2;

/** Readings the reported day needs before a per-path p75 may be judged. */
export const VITALS_REGRESSION_MIN_SAMPLES = 30;

/** How recently an issue group must have been first seen to count as new. */
export const NEW_ISSUE_WINDOW_HOURS = 24;

/** Pageviews over the trailing window that make a silent page worth naming. */
export const DEAD_PAGE_MIN_PAGEVIEWS = 50;

/** Days the dead-page count is taken over, ENDING ON the reported day — the
 *  question is "did this week's traffic do anything", so the reported day is
 *  inside the window rather than compared against it. */
export const DEAD_PAGE_TRAILING_DAYS = 7;

/**
 * Interaction the tracker can only emit with autocapture ON. Every one of these
 * keys is produced by a listener registered inside the tracker's
 * `if (doAutocapture)` block — including `form_abandon`, which is flushed from
 * the form map `onFocusIn` fills.
 *
 * So this list is NOT what spares a page (see DEAD_PAGE_PASSIVE_EVENT_KEYS for
 * that). It answers a different question: CAN this workspace report use at all?
 * `data-autocapture="false"` is a supported opt-out (docs/TRACKING.md), and for
 * such a workspace every one of these counts is structurally zero on every
 * page — so a detector that read "no interaction" as "nobody clicked" would
 * name the entire site. The dead-page detector probes the workspace over its
 * own window first and stays silent when the total is zero: a site that cannot
 * report interaction gets no accusation rather than every page accused.
 */
export const DEAD_PAGE_INTERACTION_KEYS = [
  'autocapture',
  'scroll',
  'rageclick',
  'dead_click',
  'contact_click',
  'outbound_click',
  'file_download',
  'form_start',
  'form_submit',
  'form_abandon',
  // A search box or Add to cart button sent as a form event, stored under its own key (form-kind.ts).
  'search_box',
  'cart_button',
  // An email sign-up box (D22).
  'signup_seen',
  'signup_closed',
  'signup_joined',
] as const;

/**
 * What does NOT count as use: the page-level beacons a visitor never chooses
 * to send. A pageview is the traffic being judged; `pageleave` and `web_vitals`
 * are flushed on leave whatever the visitor did; `element_view` is an
 * impression the page declared; `exception` and `resource_error` are the site
 * breaking at someone.
 *
 * Everything else — a click of any kind, a scroll, a form event, a search, an
 * identify, a video play, an add-to-cart, a purchase — is somebody DOING
 * something, so it spares the page. A deny-list rather than the interaction
 * allow-list because the allow-list's ten keys are not the only evidence of
 * use: a page whose one extra event was a `purchase` is not a page nobody
 * used, and calling it dead would be false in substance even where the
 * headline's narrow letter held.
 *
 * A stage-mapped event spares a page too, whatever its key — a pageview that
 * resolves to a funnel stage moved somebody through the funnel, which is the
 * page doing exactly its job.
 */
export const DEAD_PAGE_PASSIVE_EVENT_KEYS = [
  'pageview',
  'pageleave',
  'web_vitals',
  'element_view',
  'exception',
  'resource_error',
] as const;

/** Most dead pages one briefing will name. The detector is the one that can
 *  match a whole site at once (a sitewide misconfiguration is a sitewide
 *  match), and a morning briefing that prints one accusation per page is not a
 *  briefing. The cap is presentational, not a threshold: the pages are ordered
 *  by traffic, so the loudest survive it. */
export const DEAD_PAGE_MAX_FINDINGS = 5;

// --- finding shapes ----------------------------------------------------------

export type DigestFindingType =
  | 'leak'
  | 'lift'
  | 'new_issue'
  | 'vitals_regression'
  | 'dead_page'
  | 'channel_reauth'
  | 'error_escalating'
  | 'error_came_back';

export interface ConversionFinding {
  type: 'leak' | 'lift';
  /** Stage NAMES as the workspace's own funnel spells them. */
  from_stage: string;
  to_stage: string;
  /** Stage KEYS, so the row's one action can deep-link the Overview funnel to
   *  the step the sentence is about (`/app?stage=…`) rather than dropping the
   *  reader on a view that has no funnel in it. */
  from_stage_key: string;
  to_stage_key: string;
  /**
   * Visitors at `to_stage` over visitors at `from_stage`, on the reported day.
   *
   * A RATIO, not a per-visitor path: the two counts are independent daily
   * `COUNT(DISTINCT visitor_id)` values and stage order is not enforced
   * (funnel-core). It is never above 1 — a day whose later stage outnumbers
   * its earlier one is not judged at all, because no sentence about a 140%
   * conversion rate could be true.
   */
  rate: number;
  baseline_rate: number;
  /** Signed: negative is a leak, positive a lift. */
  relative_change: number;
  entering_visitors: number;
  converting_visitors: number;
  /** Sessions that reached the entering stage that day, the count that cleared the floor. */
  entering_sessions: number;
  /** CVL-863: true when that count is the rollup sketch's estimate (past its size): worded "about N". */
  entering_sessions_estimated?: true;
  /** Days with traffic the baseline mean was actually taken over. */
  baseline_days: number;
}

export interface NewIssueFinding {
  type: 'new_issue';
  fingerprint: string;
  /** As the ingest stored it; no humanizer this epic (PRD A5). */
  title: string;
  /** The path it fires on most inside the window; null when none carried one. */
  path: string | null;
  /**
   * Distinct people who hit it INSIDE the same 24 hours the issue was selected
   * on. Null — not zero — when the window holds no attributable occurrence, so
   * the sentence drops the count instead of claiming nobody was affected.
   */
  people: number | null;
  events: number | null;
  /**
   * The instant the 24-hour window ENDS, stored so the sentence can name it.
   *
   * The row outlives the run that wrote it — a missed cron night, a `--date=`
   * backfill or an intra-day repair all put a window here that is not "the 24
   * hours before you are reading this", and a reader-relative phrase would
   * misdate every one of them.
   */
  window_end: string;
}

/**
 * Errors room Task 13 (spec §12): an issue in the owner's own code that ESCALATED, or CAME BACK after
 * it was marked fixed, inside the same 24-hour window as `NewIssueFinding` — read off the lifecycle's
 * own state rows (`issue_activity`), never re-derived. What `error_escalating` and `error_came_back`
 * alerts subscribe to.
 */
export interface ErrorStateFinding {
  type: 'error_escalating' | 'error_came_back';
  fingerprint: string;
  /** As the ingest stored it. */
  title: string;
  /** When it moved — the latest such move inside the window. */
  at: string;
  /** The instant the window ENDS — `NewIssueFinding.window_end`'s reasoning. */
  window_end: string;
}

export type VitalMetricKey = 'lcp' | 'cls' | 'inp';

export interface VitalsRegressionFinding {
  type: 'vitals_regression';
  path: string;
  metric: VitalMetricKey;
  p75: number;
  baseline_p75: number;
  relative_change: number;
  samples: number;
  baseline_samples: number;
}

export interface DeadPageFinding {
  type: 'dead_page';
  path: string;
  pageviews: number;
  days: number;
}

/**
 * CVL-127 (PRD CVL-122, story 22): a connected channel that stopped
 * accepting our access. Carries only the provider slug — the words, the
 * display name and the reconnect link are read-time concerns (digest-copy),
 * same as every other finding.
 */
export interface ChannelReauthFinding {
  type: 'channel_reauth';
  provider: string;
}

export type DigestFinding =
  | ConversionFinding
  | NewIssueFinding
  | VitalsRegressionFinding
  | DeadPageFinding
  | ChannelReauthFinding
  | ErrorStateFinding;

/**
 * CVL-863 (owner 24 Nov, "send and say so"): the digest's seven checks, in the order computeDigest runs them. A check
 * that could not finish is named in `DigestWatched.not_checked`, and the keys it owns are left out of the row.
 */
export const DIGEST_CHECKS = [
  'funnel',
  'page_speed',
  'new_errors',
  'error_states',
  'unused_pages',
  'connected_accounts',
  'watched_numbers',
] as const;
export type DigestCheck = (typeof DIGEST_CHECKS)[number];

/** What the job looked at — the numbers a zero-finding digest names instead of
 *  rendering an empty panel (PRD A4b). Every one of them is measured.
 *
 *  CVL-863: what the checks saw, including which did not run. A key whose check is in `not_checked` is ABSENT, never
 *  0: visits, pageviews, pages, series and top_pages (watched_numbers), transitions_checked and held_transition
 *  (funnel), new_issues (new_errors). */
export interface DigestWatched {
  /** Distinct sessions on the reported day. The "N visits" of the quiet line. */
  visits?: number;
  pageviews?: number;
  /** Distinct paths with a pageview on the reported day. */
  pages?: number;
  /** Stage transitions that cleared the sample floor and were actually judged. */
  transitions_checked?: number;
  /** The deepest judged transition that did not move, by target stage name. */
  held_transition?: string | null;
  /** Issue groups first seen inside the new-issue window. */
  new_issues?: number;
  /**
   * The seven days ending ON the reported day, oldest first — the sparkline,
   * and the baseline every delta is measured against.
   *
   * OPTIONAL, AND ABSENT IS NOT ZERO. Rows computed before 2026-08-23 have no
   * series at all, and the email is rendered from the stored row: a missing
   * series must make the chart and the deltas DISAPPEAR, never render as a
   * flat line at zero. A stale row that claims a site had no visitors for a
   * week is a lie the reader cannot check.
   */
  series?: DigestDaySeries[];
  /**
   * The reported day's busiest paths. Same rule: absent means we did not
   * measure it, and the block is omitted rather than shown empty.
   */
  top_pages?: DigestTopPage[];
  /** CVL-863: the checks that could not finish for this day. Absent when all seven ran. */
  not_checked?: DigestCheck[];
}

export interface DigestDaySeries {
  date: string;
  visits: number;
  pageviews: number;
}

export interface DigestTopPage {
  path: string;
  pageviews: number;
  visits: number;
}

/** Days the sparkline and the delta baseline cover, ending ON the reported day. */
export const WATCHED_SERIES_DAYS = 7;

export interface DigestResult {
  workspace_id: string;
  digest_date: string;
  computed_at: string;
  findings: DigestFinding[];
  watched: DigestWatched;
  /** CVL-863: why each check in `watched.not_checked` failed, for the job's log. Never stored. */
  causes?: Partial<Record<DigestCheck, string>>;
}

export interface DigestJobOptions {
  /** The instant the job ran — the digest's own "as of". */
  asOf: string;
  /** UTC day the digest reports on; defaults to the day before `asOf`, which
   *  is the last COMPLETE day at the 06:00 UTC appointment. */
  digestDate?: string;
  /**
   * CVL-863: store the digest when some checks fail (not all seven), naming them in `watched.not_checked`. Off, a
   * failed check fails the whole workspace, as before. The cron turns it on for a run by hand and for run-job's
   * second attempt, so attempt 1 keeps today's retry and the retry computes again.
   */
  allowPartial?: boolean;
}

// --- shared helpers ----------------------------------------------------------

/** The one day expression, matching `rollup_daily_*`'s own grouping. */
export const receivedDay = (alias: string): string =>
  `(${alias}.received_at AT TIME ZONE 'UTC')::date`;

/**
 * The same UTC days as `receivedDay(alias) BETWEEN first AND last`, written as a plain range on
 * `received_at` so Postgres can prune events_v2's monthly partitions (scale review 2026-10-06, D1).
 * The `::date` form above cannot prune: every detector read every month for every workspace. Put this
 * BESIDE the receivedDay predicate — it selects the same rows and only narrows the scan.
 */
export const receivedDaysRange = (alias: string, firstDay: string, lastDay: string): string =>
  `${alias}.received_at >= (${firstDay})::timestamp AT TIME ZONE 'UTC'` +
  ` AND ${alias}.received_at < ((${lastDay}) + 1)::timestamp AT TIME ZONE 'UTC'`;

export function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** The UTC calendar day before `iso` — the last complete day at 06:00 UTC. */
export function previousUtcDay(iso: string): string {
  return new Date(Date.parse(iso) - 86_400_000).toISOString().slice(0, 10);
}

/** The `count` UTC days immediately before `day`, oldest first. */
export function trailingDays(day: string, count: number): string[] {
  const end = Date.parse(`${day}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) =>
    new Date(end - (count - i) * 86_400_000).toISOString().slice(0, 10),
  );
}
