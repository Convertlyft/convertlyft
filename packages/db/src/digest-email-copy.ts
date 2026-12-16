/**
 * The briefing's words — ported from `.archive/web/lib/digest-copy.ts`, which a
 * live cron was still importing out of the archived Next app.
 *
 * THE RULE (unchanged from that file, and from `.claude/rules/voice.md`): a
 * sentence here may only state what the detectors can actually emit. The
 * detectors are stage-level, so no step-level diagnosis ("left at the shipping
 * step"). They have no change marker, so no deploy attribution ("Friday's
 * change is working"). They carry no device dimension, so no "fails on iPhone
 * Safari". They compare a number to its own trailing normal and say so —
 * nothing more.
 *
 * Copy is composed at READ time from the stored structured finding, never baked
 * into the `digests` row: a wording fix reaches yesterday's briefing too, and
 * the stored row stays evidence rather than prose.
 *
 * WHICH MEANS NO READER-RELATIVE WINDOWS. The row being rendered may be days
 * old — a missed cron night, a `--date=` backfill, an intra-day repair — so "in
 * the last 24 hours" would date the window from whenever somebody opens the
 * mail. Every window phrase here is anchored to a stamp the row carries.
 *
 * ONE CHANGE FROM THE ARCHIVED FILE, and it is the reason this port was not a
 * copy: the action for each row now comes from `digest-action.ts`, shared with
 * the dashboard. The archived version pointed at `/app/perf` and `/app/cro`,
 * pages of the retired app, so every "See the page" link in every briefing sent
 * since 20 August landed on nothing.
 */
import {
  CONVERSION_MIN_ENTERING_SESSIONS,
  NEW_ISSUE_WINDOW_HOURS,
  TRAILING_DAYS,
  type ChannelReauthFinding,
  type ConversionFinding,
  type DeadPageFinding,
  type DigestCheck,
  type DigestFinding,
  type DigestFindingType,
  type DigestWatched,
  type ErrorStateFinding,
  type NewIssueFinding,
  type VitalMetricKey,
  type VitalsRegressionFinding,
} from './digest';
import { channelTitle, findingAction, type DigestAction } from './digest-action';
import { ERROR_STATES, EVIDENCE, ROOMS, TODO_WORDS } from './owner-words';
import { zoneParts } from './workspace-timezone';
import { rateText } from './rate-text';

export type FindingTone = 'leak' | 'broken' | 'lift';

export interface RenderedFinding {
  type: DigestFindingType;
  tone: FindingTone;
  headline: string;
  next_step: string;
  path: string | null;
  /** The row's ONE primary action, from the shared routing table. */
  action: DigestAction | null;
  /** Under the row — never a claim, only the arithmetic. */
  detail: string[];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "15 Jul" — formatted by hand so the sentence reads the same on every machine,
 *  and so a stale digest names its real day instead of "yesterday". */
export function dayLabel(date: string): string {
  const [, month, day] = date.split('-');
  return `${Number(day)} ${MONTHS[Number(month) - 1]}`;
}

/** "10:00 on 16 Jul" — a window END named absolutely on the SITE's clock (TZ-1: its report zone,
 *  no zone suffix), so a row read a week later still dates its own window, not the reader's morning. */
function instantLabel(iso: string, zone: string): string {
  const p = zoneParts(iso, zone);
  return `${p.hhmm} on ${dayLabel(p.date)}`;
}

/** The first UTC day of a `days`-long window ending ON `date`. */
function windowStart(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

const percent = (rate: number): string => rateText(rate);
const count = (value: number): string => value.toLocaleString('en-US');
const plural = (value: number, one: string, many: string): string => (value === 1 ? one : many);

function conversion(finding: ConversionFinding, date: string): RenderedFinding {
  const leak = finding.type === 'leak';
  const day = dayLabel(date);
  return {
    type: finding.type,
    tone: leak ? 'leak' : 'lift',
    headline:
      `${leak ? 'Fewer' : 'More'} people are getting from ${finding.from_stage} to ` +
      `${finding.to_stage} than usual — ${percent(finding.rate)} on ${day}, against ` +
      `${percent(finding.baseline_rate)} over the ${count(finding.baseline_days)} ` +
      `${plural(finding.baseline_days, 'day', 'days')} with traffic before.`,
    next_step: leak
      ? `Open ${ROOMS.funnels.menu} and look at the ${finding.to_stage} step — how many arrived, where they came from and what they did.`
      : `Open ${ROOMS.funnels.menu} and look at the ${finding.to_stage} step to see where the extra people came from.`,
    path: null,
    action: findingAction(finding),
    detail: [
      `${count(finding.converting_visitors)} visitors were seen at ${finding.to_stage} against ${count(finding.entering_visitors)} at ${finding.from_stage} that day; stage order is not enforced, so this is a ratio, not a path.`,
      `${finding.entering_sessions_estimated ? 'About ' : ''}${count(finding.entering_sessions)} ${plural(finding.entering_sessions, 'visit', 'visits')} entered ${finding.from_stage} that day; a step is only judged from ${CONVERSION_MIN_ENTERING_SESSIONS}.`,
      `Compared with the mean of ${finding.baseline_days} ${plural(finding.baseline_days, 'day', 'days')} with traffic before ${day}.`,
    ],
  };
}

function newIssue(finding: NewIssueFinding, zone: string): RenderedFinding {
  const people = finding.people;
  // The detector's own window end, not the reader's clock — a backfilled or
  // re-run row names the 24 hours it actually counted.
  const window = newIssueWindow(finding, zone);
  return {
    type: 'new_issue',
    tone: 'broken',
    headline:
      people === null || people === 0
        ? `New error: ${finding.title}.`
        : `New error: ${finding.title}. ${count(people)} ${plural(people, 'person', 'people')} hit it in ${window}.`,
    next_step: `Open ${ROOMS.errors.menu}, read the stack, and press ${TODO_WORDS.fixClaimed} once you have fixed it.`,
    path: finding.path,
    action: findingAction(finding),
    detail:
      finding.events === null
        ? [`No occurrence in ${window} could be matched to this group, so there is no count to show.`]
        : [
            `${count(finding.events)} ${plural(finding.events, 'occurrence', 'occurrences')} in ${window}.`,
            'First seen inside that window — that is what makes it new.',
          ],
  };
}

/**
 * An error in the owner's own code that escalated, or came back after it was marked fixed (Errors room
 * Task 13). The move and its time are the lifecycle's own; no count is claimed, because the finding
 * carries none.
 */
function errorState(finding: ErrorStateFinding, zone: string): RenderedFinding {
  const escalating = finding.type === 'error_escalating';
  const title = finding.title.replace(/\.$/, ''); // some titles carry their own period
  const when = instantLabel(finding.at, zone);
  return {
    type: finding.type,
    tone: 'broken',
    headline: escalating
      ? `${ERROR_STATES.escalating}: ${title}. It started happening far more often than usual at ${when}.`
      : `${ERROR_STATES.regressed}: ${title}. It was marked fixed and was seen again at ${when}.`,
    next_step: escalating
      ? `Open ${ROOMS.errors.menu} to see where it is happening.`
      : `Open ${ROOMS.errors.menu}, read the stack again, and check the fix reached the live site.`,
    path: null,
    action: findingAction(finding),
    detail: [`Seen inside the ${NEW_ISSUE_WINDOW_HOURS} hours to ${instantLabel(finding.window_end, zone)}.`],
  };
}

/** Per-metric wording, because "slower" is wrong for a layout shift. */
export const VITALS_VERB: Record<VitalMetricKey, string> = {
  lcp: 'is loading slower (LCP)',
  inp: 'is reacting slower to taps (INP)',
  cls: 'is jumping around more as it loads (CLS)',
};

const VITALS_FORMAT: Record<VitalMetricKey, (value: number) => string> = {
  lcp: (value) => `${(value / 1000).toFixed(1)}s`,
  inp: (value) => `${Math.round(value)}ms`,
  cls: (value) => value.toFixed(2),
};

/** One reading in the unit the sentence prints — so a line beside the sentence cannot spell it twice. */
export function vitalsValue(metric: VitalMetricKey, value: number): string {
  return VITALS_FORMAT[metric](value);
}

/**
 * A path as a sentence names it. A bare `/` opening a sentence reads as a typo to anyone who does
 * not build websites, so the home page is named, with its path kept beside the name.
 */
function pagePhrase(path: string, start: boolean): string {
  if (path !== '/') return path;
  return start ? 'Your home page (/)' : 'your home page (/)';
}

function vitalsRegression(finding: VitalsRegressionFinding, date: string): RenderedFinding {
  const day = dayLabel(date);
  const format = VITALS_FORMAT[finding.metric];
  return {
    type: 'vitals_regression',
    tone: 'leak',
    headline:
      `${pagePhrase(finding.path, true)} ${VITALS_VERB[finding.metric]} — ${format(finding.p75)} for 3 of 4 visitors on ` +
      `${day}, against ${format(finding.baseline_p75)} over the ${TRAILING_DAYS} days before.`,
    next_step: `Open ${ROOMS.health.menu} and compare ${pagePhrase(finding.path, false)} with your other pages.`,
    path: finding.path,
    action: findingAction(finding),
    detail: [
      `${count(finding.samples)} readings on ${day}, ${count(finding.baseline_samples)} over the ${TRAILING_DAYS} days before.`,
      `${EVIDENCE.measured} on your own visitors’ devices, not in a lab.`,
    ],
  };
}

function deadPage(finding: DeadPageFinding, date: string): RenderedFinding {
  return {
    type: 'dead_page',
    tone: 'leak',
    headline:
      `${pagePhrase(finding.path, true)} got ${count(finding.pageviews)} views over the ${finding.days} days ` +
      `to ${dayLabel(date)} and nobody clicked, scrolled or used a form on it.`,
    next_step: `Open the heatmap for ${pagePhrase(finding.path, false)} and compare it with the pages people do act on.`,
    path: finding.path,
    action: findingAction(finding),
    detail: [`Counted from ${dayLabel(windowStart(date, finding.days))} to ${dayLabel(date)}.`],
  };
}

/**
 * A broken channel. Distinct from never-connected wording by construction —
 * this line exists only for a channel that WAS connected and stopped accepting
 * access; "we cannot measure this yet" belongs to channels never connected.
 */
function channelReauth(finding: ChannelReauthFinding): RenderedFinding {
  const title = channelTitle(finding.provider);
  return {
    type: 'channel_reauth',
    tone: 'broken',
    headline: `${title} needs a quick reconnect — one click, nothing else changes.`,
    next_step: `Open ${ROOMS.connections.menu} and press Reconnect on ${title}; you approve once on the provider's own screen.`,
    path: null,
    action: findingAction(finding),
    detail: [
      `${title} stopped accepting our access — this can happen when a password changes or access is reviewed. Reads from this channel are paused until you reconnect; nothing else is affected.`,
    ],
  };
}

/** `zone`: the site's report zone, the clock its times are said in (TZ-1). */
export function renderFinding(finding: DigestFinding, date: string, zone = 'UTC'): RenderedFinding {
  switch (finding.type) {
    case 'leak':
    case 'lift':
      return conversion(finding, date);
    case 'new_issue':
      return newIssue(finding, zone);
    case 'vitals_regression':
      return vitalsRegression(finding, date);
    case 'dead_page':
      return deadPage(finding, date);
    case 'channel_reauth':
      return channelReauth(finding);
    case 'error_escalating':
    case 'error_came_back':
      return errorState(finding, zone);
  }
}

/**
 * The quiet day: a digest with nothing to report names what it watched rather
 * than rendering an empty body.
 *
 * Every clause is measured. "N visits" is the reported day's distinct sessions;
 * "X held" is the deepest funnel step that cleared the sample floor and did not
 * move, dropped entirely when no step cleared it; "no new errors" is the
 * new-issue detector's own count. A day with no traffic says so instead of
 * claiming to have watched nothing.
 */
export function quietSummary(watched: DigestWatched, date: string): string {
  if (watched.visits === 0) return `Nothing arrived on ${dayLabel(date)} — no visits to read yet.`;
  // CVL-863: a check that did not run says nothing here (notCheckedSentence names it): no visit count when the
  // numbers were not read, and no "no new errors" when the new-errors check did not run.
  const notRun = new Set(Array.isArray(watched.not_checked) ? watched.not_checked : []);
  const visits = typeof watched.visits === 'number' && !notRun.has('watched_numbers')
    ? `we watched ${count(watched.visits)} ${plural(watched.visits, 'visit', 'visits')}`
    : null;
  const errors = notRun.has('new_errors') ? null : 'no new errors';
  const held = watched.held_transition ? `${watched.held_transition} held` : null;
  // Owner Q45: a day with a check that did not run is not "all quiet".
  const lead = notRun.size ? 'Nothing found in what we checked' : 'All quiet';
  if (visits && errors) return `${lead} — ${visits}${held ? `, ${held},` : ' and'} ${errors}.`;
  const said = [visits, held, errors].filter((x): x is string => x !== null);
  return said.length ? `${lead} — ${said.join(', ')}.` : `${lead}.`;
}

/** CVL-863: the reader's name for each of the digest's seven checks (owner-confirmed 24 Nov). */
export const DIGEST_CHECK_NAMES: Record<DigestCheck, string> = {
  funnel: 'your funnel',
  page_speed: 'page speed',
  new_errors: 'new errors',
  error_states: 'errors that grew or came back',
  unused_pages: 'pages nobody uses',
  connected_accounts: 'your connected accounts',
  watched_numbers: 'the numbers you watch',
};

/**
 * CVL-863 (owner 24 Nov, "send and say so"; wording owner Q45, 24 Nov): the line under a day's findings when some of
 * its checks could not finish. Null when all of them ran. The day is named, as the alert texts name it.
 */
export function notCheckedSentence(watched: DigestWatched | null | undefined, date: string): string | null {
  const keys = (Array.isArray(watched?.not_checked) ? watched.not_checked : []).filter((k) => k in DIGEST_CHECK_NAMES);
  if (!keys.length) return null;
  const names = keys.map((k) => DIGEST_CHECK_NAMES[k]);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `We could not check ${list} on ${dayLabel(date)}, so this briefing does not cover ${names.length === 1 ? CHECK_SUBJECT[keys[0]!][2] : 'them'}. Everything else here is complete.`;
}

/** CVL-863: each check's name at the start of a sentence, and the verb and pronoun it takes. */
const CHECK_SUBJECT: Record<DigestCheck, [string, 'was' | 'were', 'it' | 'them']> = {
  funnel: ['Your funnel', 'was', 'it'],
  page_speed: ['Page speed', 'was', 'it'],
  new_errors: ['New errors', 'were', 'them'],
  error_states: ['Errors that grew or came back', 'were', 'them'],
  unused_pages: ['Pages nobody uses', 'were', 'them'],
  connected_accounts: ['Your connected accounts', 'were', 'them'],
  watched_numbers: ['The numbers you watch', 'were', 'them'],
};

/**
 * CVL-863 (owner Q45): an alert whose check did not run. With `alerts`, the email's one line for every alert on that
 * check ("…so your 3 alerts about it could not be judged."); without, one alert's own history line ("…so this could
 * not be judged.").
 */
export function notJudgedSentence(check: DigestCheck, date: string, alerts?: number): string {
  const [name, verb, pronoun] = CHECK_SUBJECT[check];
  const what = alerts === undefined ? 'this'
    : alerts === 1 ? `your alert about ${pronoun}` : `your ${count(alerts)} alerts about ${pronoun}`;
  return `${name} ${verb} not checked on ${dayLabel(date)}, so ${what} could not be judged.`;
}

// --- the wrapper the panel does not need -------------------------------------

/** Deliberately a count, not a verdict. "3 things to look at" is arithmetic on
 *  the findings the job stored; "3 problems" would be a judgement no detector
 *  made. */
// Owner 2026-10-20 (support@ audit): the site first, in the subject and on the first line, so an
// owner of several sites sees which one this is about (site-label.ts).
export function dailySubject(findingCount: number, date: string, site: string): string {
  if (findingCount === 0) return `${site}: all quiet on ${dayLabel(date)}`;
  return (
    `${site}: ${count(findingCount)} ${plural(findingCount, 'thing', 'things')} ` +
    `to look at on ${dayLabel(date)}`
  );
}

export function weeklySubject(date: string, site: string): string {
  return `${site}: your week to ${dayLabel(date)}`;
}

export function dailyIntro(date: string, site: string): string {
  return `About ${site}, ${dayLabel(date)}.`;
}

/**
 * The week in one measured sentence.
 *
 * It counts DAYS WE ACTUALLY READ, never seven by assumption: a workspace that
 * started on Thursday gets "We read 4 days", and padding the week to seven would
 * imply we watched days that had no briefing.
 *
 * Visits are deliberately NOT summed across the week. Each day's figure is that
 * day's distinct sessions, and a visit that crossed midnight is in two of them,
 * so a total would be a number that means nothing anybody asked for.
 */
export function weeklySummary(input: {
  daysRead: number;
  findings: number;
  daysWithFindings: number;
  from: string;
  to: string;
  /** The days actually read. Named when they are not every day from `from` to `to`, because "3 days
   *  from 15 Oct to 18 Oct" read like a miscount (support@ audit, 2026-10-20). */
  days?: string[];
}): string {
  const span = Math.round((Date.parse(`${input.to}T00:00:00Z`) - Date.parse(`${input.from}T00:00:00Z`)) / 86_400_000) + 1;
  const named = input.days && input.days.length !== span
    ? input.days.map(dayLabel).join(', ').replace(/, ([^,]*)$/, ' and $1')
    : null;
  const window = named
    ? `We read ${count(input.daysRead)} ${plural(input.daysRead, 'day', 'days')}: ${named}`
    : `We read ${count(input.daysRead)} ${plural(input.daysRead, 'day', 'days')} from ${dayLabel(input.from)} to ${dayLabel(input.to)}`;
  if (input.findings === 0) return `${window} and found nothing worth naming.`;
  return (
    `${window} — ${count(input.findings)} ${plural(input.findings, 'thing', 'things')} ` +
    `worth naming across ${count(input.daysWithFindings)} of them.`
  );
}

/** How often one finding came back over the week it is being reported for. */
export function weeklyRepeat(daysSeen: number, daysRead: number): string {
  return `Seen on ${count(daysSeen)} of the ${count(daysRead)} ${plural(daysRead, 'day', 'days')} we read.`;
}

/** The 24 hours a new-error finding counted, on the site's clock. */
export function newIssueWindow(finding: NewIssueFinding, zone = 'UTC'): string {
  return `the ${NEW_ISSUE_WINDOW_HOURS} hours to ${instantLabel(finding.window_end, zone)}`;
}

/** Owner 2026-10-20: new errors one person each hit are ONE line, not a block each. */
export function singlePersonErrors(n: number, window: string): RenderedFinding {
  return {
    type: 'new_issue',
    tone: 'broken',
    headline: `${count(n)} new errors, each hit by one person in ${window}.`,
    next_step: `Open ${ROOMS.errors.menu} and read the ones on the pages that matter most to you.`,
    path: null,
    action: { label: TODO_WORDS.seeErrors, page: 'errors', params: {} },
    detail: [],
  };
}

/** Owner 2026-10-20: an email lists at most 3 items; the rest is this one link. */
export const seeAllLabel = (n: number): string => `See all ${count(n)} in ${ROOMS.digests.menu}`;

export function emailFooter(workspaceName: string): string {
  return `You get this email as a member of ${workspaceName}.`;
}

export const EMAIL_NEXT_STEP_LABEL = 'What to do next:';
export const EMAIL_OPEN_LABEL = `Open ${ROOMS.home.menu}`;
export const EMAIL_UNSUBSCRIBE_LABEL = 'Stop sending me these emails';

// --- the alerts block (owner spec item 6) ------------------------------------
//
// The alerts the owner set ride THIS briefing rather than arriving as a second
// message. That is the spec's own instruction ("i expect this to be part of the
// 'Digest' aspect that's being sent"), and it is also the single best decision
// available against noise: one scheduled message a day is a message people keep
// reading, and every alerting product worth copying warns that a second channel
// firing on its own is the one that gets muted.

export const EMAIL_ALERTS_HEADING = 'Alerts you asked for';

/** Never "all clear" — the whole reason the block separates these is that we
 *  could not check them, which is not the same as nothing having happened. */
export const EMAIL_ALERTS_UNCHECKED_LEAD = 'We could not check these:';

export const EMAIL_ALERTS_MANAGE_LABEL = 'Change which alerts you get';

/** The one line under the heading, naming what the block is and is not. */
export function alertsBlockLead(fired: number, resolved: number, unchecked = 0, judged = fired + resolved): string | null {
  // CVL-863: no all-clear over alerts nobody judged. Some judged and nothing changed: say so of those; none judged:
  // no lead, only the "could not check" lines.
  if (fired === 0 && resolved === 0 && unchecked > 0) return judged > 0 ? 'Nothing changed in the alerts we could check.' : null;
  if (fired === 0 && resolved === 0) return 'Nothing you asked to be told about changed today.';
  const parts: string[] = [];
  if (fired > 0) parts.push(`${count(fired)} ${plural(fired, 'thing', 'things')} you asked about started`);
  if (resolved > 0) parts.push(`${count(resolved)} stopped`);
  return `${parts.join(', ')}.`;
}

// --- the SEO block (S20) -----------------------------------------------------
//
// Monday only. It rides the weekly briefing for the same reason the alerts do:
// one scheduled message a week is a message people keep reading, and a second
// channel firing on its own is the one that gets muted.

export const EMAIL_SEO_HEADING = 'Search';

/**
 * What the cycle wrote this week.
 *
 * ZERO IS SAID, NOT HIDDEN — but only when there is a rank sentence beside it,
 * because `seoDigestSection` returns null for a week with neither and the block
 * never renders at all. A week where the crawl found nothing worth drafting is
 * a real and good outcome, and an owner who is told "nothing this week" knows
 * the agent ran; silence would leave him wondering whether it did.
 */
export function seoBlockLead(newProposals: number): string {
  if (newProposals === 0) return 'No new fixes were written for you this week.';
  return `${count(newProposals)} new ${plural(newProposals, 'fix', 'fixes')} ${plural(newProposals, 'is', 'are')} waiting for you.`;
}
