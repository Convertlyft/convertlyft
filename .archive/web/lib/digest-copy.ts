import {
  CONVERSION_MIN_ENTERING_SESSIONS,
  NEW_ISSUE_WINDOW_HOURS,
  TRAILING_DAYS,
  type ChannelReauthFinding,
  type ConversionFinding,
  type DeadPageFinding,
  type DigestFinding,
  type DigestFindingType,
  type DigestDaySeries,
  type DigestTopPage,
  type DigestWatched,
  type ErrorStateFinding,
  type NewIssueFinding,
  type VitalMetricKey,
  type VitalsRegressionFinding,
} from '@convertlyft/db';
import { PROVIDER_TITLES } from './channel-titles';
import { rateText } from '../../../packages/db/src/rate-text';

/**
 * CVL-74 / S11 — the digest's words. Every sentence the panel can print lives
 * in this one file, so the claims boundary is auditable in a single read.
 *
 * THE RULE (PRD A8, and the landing sweep that enforced it): a sentence here
 * may only state what the detectors can actually emit. The detectors are
 * stage-level, so no step-level diagnosis ("left at the shipping step"). They
 * have no change marker, so no deploy or day attribution ("Friday's change is
 * working"). They carry no device dimension, so no "fails on iPhone Safari".
 * They compare a number to its own trailing normal and say so — nothing more.
 *
 * Copy is composed at READ time from the stored structured finding, not baked
 * into the digests row: a wording fix reaches yesterday's briefing too, and
 * the stored row stays evidence rather than prose.
 *
 * WHICH MEANS NO READER-RELATIVE WINDOWS. The row being rendered may be days
 * old — a missed cron night, a `--date=` backfill, an intra-day repair — so
 * "in the last 24 hours" would date the window from whenever somebody happens
 * to open the panel. Every window phrase here is anchored to a stamp the row
 * carries: the digest's own day, or the window end the detector stored.
 *
 * Composition (PRD A4d): one plain-words next-step line, exactly ONE primary
 * action (the deep link to the section that owns the finding), and every
 * further number behind the row's disclosure. An action may only point at a
 * view that can actually answer the sentence above it: the conversion rows
 * deep-link the Overview funnel to the step they are about, because the CRO
 * view has no funnel panel of its own.
 */

export type FindingTone = 'leak' | 'broken' | 'lift';

export interface RenderedFinding {
  type: DigestFindingType;
  /** The design draft's dot class. */
  tone: FindingTone;
  headline: string;
  next_step: string;
  /** Rendered as the draft's `.path` chip when present. */
  path: string | null;
  /** The row's ONE primary action. */
  action: { label: string; href: string };
  /** Behind the disclosure — never a claim, only the arithmetic. */
  detail: string[];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "15 Jul" — formatted by hand so the sentence reads the same on every
 *  machine, and so a stale digest names its real day instead of "yesterday". */
export function dayLabel(date: string): string {
  const [, month, day] = date.split('-');
  return `${Number(day)} ${MONTHS[Number(month) - 1]}`;
}

/** "06:00 UTC on 16 Jul" — a window END named absolutely, so a row read a week
 *  later still dates its own window instead of the reader's morning. */
function instantLabel(iso: string): string {
  return `${iso.slice(11, 16)} UTC on ${dayLabel(iso.slice(0, 10))}`;
}

/** The first UTC day of a `days`-long window ending ON `date`. */
function windowStart(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function percent(rate: number): string {
  return rateText(rate);
}

function count(value: number): string {
  return value.toLocaleString('en-US');
}

function plural(value: number, one: string, many: string): string {
  return value === 1 ? one : many;
}

function conversion(finding: ConversionFinding, date: string): RenderedFinding {
  const leak = finding.type === 'leak';
  const day = dayLabel(date);
  return {
    type: finding.type,
    tone: leak ? 'leak' : 'lift',
    headline:
      `${leak ? 'Fewer' : 'More'} people are getting from ${finding.from_stage} to ` +
      `${finding.to_stage} than usual — ${percent(finding.rate)} on ${day}, against ` +
      `${percent(finding.baseline_rate)} over the ${TRAILING_DAYS} days before.`,
    next_step: leak
      ? `Open the ${finding.to_stage} step on your Overview funnel to see how many arrived, where they came from and what they did.`
      : `Open the ${finding.to_stage} step on your Overview funnel to see where the extra people came from.`,
    path: null,
    action: {
      label: leak ? 'See where they stop' : 'See the step',
      href: `/app?stage=${encodeURIComponent(finding.to_stage_key)}`,
    },
    detail: [
      `${count(finding.converting_visitors)} visitors were seen at ${finding.to_stage} against ${count(finding.entering_visitors)} at ${finding.from_stage} that day; stage order is not enforced, so this is a ratio, not a path.`,
      `${count(finding.entering_sessions)} ${plural(finding.entering_sessions, 'visit', 'visits')} entered ${finding.from_stage} that day; a step is only judged from ${CONVERSION_MIN_ENTERING_SESSIONS}.`,
      `Compared with the mean of ${finding.baseline_days} ${plural(finding.baseline_days, 'day', 'days')} with traffic before ${day}.`,
    ],
  };
}

function newIssue(finding: NewIssueFinding): RenderedFinding {
  const people = finding.people;
  // The detector's own window end, not the reader's clock — a backfilled or
  // re-run row names the 24 hours it actually counted.
  const window = `the ${NEW_ISSUE_WINDOW_HOURS} hours to ${instantLabel(finding.window_end)}`;
  return {
    type: 'new_issue',
    tone: 'broken',
    headline:
      people === null || people === 0
        ? `New error: ${finding.title}.`
        : `New error: ${finding.title}. ${count(people)} ${plural(people, 'person', 'people')} hit it in ${window}.`,
    next_step: 'Open Errors, read the stack, and mark it resolved once you have fixed it.',
    path: finding.path,
    action: { label: 'See the error', href: '/app/errors' },
    detail:
      finding.events === null
        ? [`No occurrence in ${window} could be matched to this group, so there is no count to show.`]
        : [
            `${count(finding.events)} ${plural(finding.events, 'occurrence', 'occurrences')} in ${window}.`,
            'First seen inside that window — that is what makes it new.',
          ],
  };
}

/** An error in the owner's own code that escalated, or came back after it was marked fixed (Errors room
 *  Task 13) — the same words as `packages/db/src/digest-email-copy.ts`. No count: the finding has none. */
function errorState(finding: ErrorStateFinding): RenderedFinding {
  const escalating = finding.type === 'error_escalating';
  const title = finding.title.replace(/\.$/, '');
  const when = instantLabel(finding.at);
  return {
    type: finding.type,
    tone: 'broken',
    headline: escalating
      ? `Getting worse: ${title}. It started happening far more often than usual at ${when}.`
      : `Came back: ${title}. It was marked fixed and was seen again at ${when}.`,
    next_step: escalating
      ? 'Open Errors to see where it is happening.'
      : 'Open Errors, read the stack again, and check the fix reached the live site.',
    path: null,
    action: { label: 'See the error', href: '/app/errors' },
    detail: [`Seen inside the ${NEW_ISSUE_WINDOW_HOURS} hours to ${instantLabel(finding.window_end)}.`],
  };
}

/**
 * Per-metric wording, because "slower" is wrong for a layout shift.
 *
 * Exported because the action board's row is the same statement at row length
 * ("… than usual"), and one finding in two wordings on two surfaces is exactly
 * the drift this module exists to prevent.
 */
export const VITALS_VERB: Record<VitalMetricKey, string> = {
  lcp: 'is loading slower',
  inp: 'is responding slower',
  cls: 'is moving around more as it loads',
};

const VITALS_COPY = {
  lcp: {
    verb: VITALS_VERB.lcp,
    format: (value: number): string => `${(value / 1000).toFixed(1)}s`,
  },
  inp: {
    verb: VITALS_VERB.inp,
    format: (value: number): string => `${Math.round(value)}ms`,
  },
  cls: {
    verb: VITALS_VERB.cls,
    format: (value: number): string => value.toFixed(2),
  },
} as const;

function vitalsRegression(finding: VitalsRegressionFinding, date: string): RenderedFinding {
  const copy = VITALS_COPY[finding.metric];
  const day = dayLabel(date);
  return {
    type: 'vitals_regression',
    tone: 'leak',
    headline:
      `${finding.path} ${copy.verb} — ${copy.format(finding.p75)} for 3 of 4 visitors on ` +
      `${day}, against ${copy.format(finding.baseline_p75)} over the ${TRAILING_DAYS} days before.`,
    next_step: `Open Performance and compare ${finding.path} with your other pages.`,
    path: finding.path,
    action: { label: 'See the page', href: '/app/perf' },
    detail: [
      `${count(finding.samples)} readings on ${day}, ${count(finding.baseline_samples)} over the ${TRAILING_DAYS} days before.`,
      'Measured on your own visitors’ devices, not in a lab.',
    ],
  };
}

function deadPage(finding: DeadPageFinding, date: string): RenderedFinding {
  return {
    type: 'dead_page',
    tone: 'leak',
    headline:
      `${finding.path} got ${count(finding.pageviews)} views over the ${finding.days} days ` +
      `to ${dayLabel(date)} and nobody clicked, scrolled or used a form on it.`,
    next_step: `Open Funnel & behavior and compare ${finding.path} with the pages people do act on.`,
    path: finding.path,
    action: { label: 'See the page', href: '/app/cro' },
    detail: [
      `Counted from ${dayLabel(windowStart(date, finding.days))} to ${dayLabel(date)}.`,
    ],
  };
}

/** The per-provider display name; the slug itself when a row carries a
 *  provider the catalog does not know (never invented). Shared with
 *  fix-instructions — one lookup, one spelling. */
export function channelTitle(provider: string): string {
  return (PROVIDER_TITLES as Record<string, string | undefined>)[provider] ?? provider;
}

/**
 * CVL-127 (story 22): a broken channel, in the PRD's own sentence. Distinct
 * from never-connected wording by construction — this line exists only for a
 * channel that WAS connected and stopped accepting access; "we cannot
 * measure this yet" belongs to operator reports about channels never
 * connected at all.
 */
function channelReauth(finding: ChannelReauthFinding): RenderedFinding {
  const title = channelTitle(finding.provider);
  return {
    type: 'channel_reauth',
    tone: 'broken',
    headline: `${title} needs a quick reconnect — one click, nothing else changes.`,
    next_step: `Open Channels and press Reconnect on ${title}; you approve once on the provider's own screen.`,
    path: null,
    action: { label: 'Reconnect', href: '/app/channels' },
    detail: [
      `${title} stopped accepting our access — this can happen when a password changes or access is reviewed. Reads from this channel are paused until you reconnect; nothing else is affected.`,
    ],
  };
}

export function renderFinding(finding: DigestFinding, date: string): RenderedFinding {
  switch (finding.type) {
    case 'leak':
    case 'lift':
      return conversion(finding, date);
    case 'new_issue':
      return newIssue(finding);
    case 'vitals_regression':
      return vitalsRegression(finding, date);
    case 'dead_page':
      return deadPage(finding, date);
    case 'channel_reauth':
      return channelReauth(finding);
    case 'error_escalating':
    case 'error_came_back':
      return errorState(finding);
  }
}

/**
 * The quiet day (PRD A4b): a digest with nothing to report names what it
 * watched rather than rendering an empty panel.
 *
 * Every clause is measured. "N visits" is the reported day's distinct
 * sessions; "X held" is the deepest funnel step that cleared the sample floor
 * and did not move, dropped entirely when no step cleared it; "no new errors"
 * is the new-issue detector's own count. A day with no traffic says so instead
 * of claiming to have watched nothing.
 */
export function quietSummary(watched: DigestWatched, date: string): string {
  if (watched.visits === 0) {
    return `Nothing arrived on ${dayLabel(date)} — no visits to read yet.`;
  }
  // CVL-863: as packages/db quietSummary: a check that did not run (watched.not_checked) claims nothing here.
  const notRun = new Set(Array.isArray(watched.not_checked) ? watched.not_checked : []);
  const visits = typeof watched.visits === 'number' && !notRun.has('watched_numbers')
    ? `we watched ${count(watched.visits)} ${plural(watched.visits, 'visit', 'visits')}`
    : null;
  const errors = notRun.has('new_errors') ? null : 'no new errors';
  const held = watched.held_transition ? `${watched.held_transition} held` : null;
  const lead = notRun.size ? 'Nothing found in what we checked' : 'All quiet';
  if (visits && errors) return `${lead} — ${visits}${held ? `, ${held},` : ' and'} ${errors}.`;
  const said = [visits, held, errors].filter((x): x is string => x !== null);
  return said.length ? `${lead} — ${said.join(', ')}.` : `${lead}.`;
}


// --- what was watched, in numbers (2026-08-23) -------------------------------
//
// The briefing used to print ONE of the numbers it stored ("we watched 18
// visits") and drop the rest. These turn the stored `watched` block into the
// tiles, the chart and the table the email now carries.
//
// ABSENT IS NOT ZERO, and that rule is why every function here can return
// null or an empty list. Rows computed before the series existed have no
// series; the caller omits the block rather than drawing a flat line at zero,
// because a chart claiming a week of no visitors is a claim the reader cannot
// check and we did not measure.

export interface DigestTile {
  label: string;
  value: string;
  /** How the day compares with its own trailing normal; null when there is
   *  nothing honest to compare against yet. */
  delta: string | null;
}

/**
 * The day against the mean of the days before it IN THE SAME SERIES.
 *
 * One query feeds both the chart and this comparison, so the two can never
 * disagree — a tile that says "up from 41" beside bars averaging 60 is the
 * kind of thing that costs a reader their trust in every other number.
 *
 * Returns null rather than a zero-change sentence when the window holds only
 * the reported day: a workspace on its first morning has no trailing normal,
 * and "the same as before" would be inventing one.
 */
export function deltaSentence(series: DigestDaySeries[] | undefined, pick: (d: DigestDaySeries) => number): string | null {
  if (!series || series.length < 2) return null;
  const before = series.slice(0, -1);
  const today = pick(series[series.length - 1]!);
  const mean = before.reduce((sum, d) => sum + pick(d), 0) / before.length;
  const days = `the ${count(before.length)} ${plural(before.length, 'day', 'days')} before`;
  if (mean === 0) {
    return today === 0 ? `nothing on ${days} either` : `nothing at all on ${days}`;
  }
  const rounded = Math.round(mean);
  if (today === rounded) return `the same as ${days}`;
  return `${today > rounded ? 'up' : 'down'} from ${count(rounded)} a day over ${days}`;
}

/**
 * The three numbers the morning is worth leading with.
 *
 * Three, not six: an inbox is read at a glance, and a row of tiles stops being
 * a summary somewhere around four. Pages-with-a-view and transitions-checked
 * stay in the stored row for anyone who asks, and out of the envelope.
 */
export function watchedTiles(watched: DigestWatched): DigestTile[] {
  // CVL-863: a number whose check did not run is absent; the tile says so rather than showing 0.
  const shown = (v: number | undefined): string => (v === undefined ? 'not checked' : count(v));
  return [
    {
      label: 'Visits',
      value: shown(watched.visits),
      delta: deltaSentence(watched.series, (d) => d.visits),
    },
    {
      label: 'Pageviews',
      value: shown(watched.pageviews),
      delta: deltaSentence(watched.series, (d) => d.pageviews),
    },
    {
      label: plural(watched.new_issues ?? 0, 'New error', 'New errors'),
      value: shown(watched.new_issues),
      delta: null,
    },
  ];
}

/** What the bars are, and over which days — an unlabelled chart is decoration. */
export function seriesCaption(series: DigestDaySeries[] | undefined): string | null {
  if (!series || series.length === 0) return null;
  return `Visits a day, ${dayLabel(series[0]!.date)} to ${dayLabel(series[series.length - 1]!.date)}.`;
}

/** The table's one line of context. Null when nothing was measured. */
export function topPagesCaption(pages: DigestTopPage[] | undefined, date: string): string | null {
  if (!pages || pages.length === 0) return null;
  return `Busiest pages on ${dayLabel(date)}, by pageviews.`;
}

export const EMAIL_TOP_PAGES_HEADERS = ['Page', 'Views', 'Visits'] as const;

/** One row of the busiest-pages table in plain text, correctly pluralised. */
export function topPageLine(page: DigestTopPage): string {
  return (
    `${page.path} — ${count(page.pageviews)} ${plural(page.pageviews, 'view', 'views')}, ` +
    `${count(page.visits)} ${plural(page.visits, 'visit', 'visits')}`
  );
}

/**
 * The quiet day, for an email that now carries the numbers above it.
 *
 * `quietSummary` says "we watched 18 visits and no new errors" — right for the
 * panel, where it is the only thing on screen, and repetitive in an inbox
 * directly under a tile reading 18. This keeps the one thing the tiles cannot
 * say: that we looked and found nothing worth naming. Kept here rather than in
 * the layout because every sentence the product can send lives in this file.
 */
export function quietEmailSummary(watched: DigestWatched, date: string): string {
  if (watched.visits === 0) return `Nothing arrived on ${dayLabel(date)} — no visits to read yet.`;
  return `Nothing worth naming on ${dayLabel(date)}.`;
}

// --- the email editions (CVL-76 / T1) ---------------------------------------
//
// The email is the SAME briefing the panel renders, delivered. Every finding
// sentence in it comes from `renderFinding` above and every quiet day from
// `quietSummary` — the strings below are only the wrapper the panel does not
// need: a subject line, the line that introduces the day or the week, and the
// footer that says who is getting this and how to stop.
//
// They live HERE rather than next to the layout for the same reason the rest
// of this file exists: one module holds every sentence the product can send
// about a digest, so the claims boundary is one read and one gate (tests/43).

/** Deliberately a count, not a verdict. "3 things to look at" is arithmetic on
 *  the findings the job stored; "3 problems" or "your site is struggling"
 *  would be a judgement no detector made. */
export function dailySubject(findingCount: number, date: string): string {
  if (findingCount === 0) return `Convertlyft — all quiet on ${dayLabel(date)}`;
  return (
    `Convertlyft — ${count(findingCount)} ${plural(findingCount, 'thing', 'things')} ` +
    `to look at on ${dayLabel(date)}`
  );
}

export function weeklySubject(date: string): string {
  return `Convertlyft — your week to ${dayLabel(date)}`;
}

export function dailyIntro(date: string): string {
  return `Your Convertlyft briefing for ${dayLabel(date)}.`;
}

/**
 * The week in one measured sentence.
 *
 * It counts DAYS WE ACTUALLY READ, never seven by assumption: a workspace that
 * started on Thursday gets "We read 4 days", and the alternative — padding the
 * week to seven and implying we watched days that had no briefing — is exactly
 * the kind of quiet fabrication a rollup invites.
 *
 * Visits are deliberately NOT summed across the week. Each day's figure is
 * that day's distinct sessions, and a visit that crossed midnight is in two of
 * them, so a total would be a number that means nothing anybody asked for.
 */
export function weeklySummary(input: {
  daysRead: number;
  findings: number;
  daysWithFindings: number;
  from: string;
  to: string;
}): string {
  const window =
    `We read ${count(input.daysRead)} ${plural(input.daysRead, 'day', 'days')} ` +
    `from ${dayLabel(input.from)} to ${dayLabel(input.to)}`;
  if (input.findings === 0) return `${window} and found nothing worth naming.`;
  return (
    `${window} — ${count(input.findings)} ${plural(input.findings, 'thing', 'things')} ` +
    `worth naming across ${count(input.daysWithFindings)} of them.`
  );
}

/** How often one finding came back over the week it is being reported for. */
export function weeklyRepeat(daysSeen: number, daysRead: number): string {
  return (
    `Seen on ${count(daysSeen)} of the ${count(daysRead)} ` +
    `${plural(daysRead, 'day', 'days')} we read.`
  );
}

export function emailFooter(workspaceName: string): string {
  return `You get this briefing as a member of ${workspaceName}.`;
}

export const EMAIL_NEXT_STEP_LABEL = 'What to do next:';
export const EMAIL_OPEN_LABEL = 'Open your dashboard';
export const EMAIL_UNSUBSCRIBE_LABEL = 'Stop sending me these emails';
