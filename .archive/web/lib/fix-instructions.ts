import {
  NEW_ISSUE_WINDOW_HOURS,
  TRAILING_DAYS,
  VITALS_THRESHOLDS,
  type ChannelReauthFinding,
  type ConversionFinding,
  type DeadPageFinding,
  type DigestFinding,
  type ErrorStateFinding,
  type FunnelTemplate,
  type NewIssueFinding,
  type VitalMetric,
  type VitalsRegressionFinding,
} from '@convertlyft/db';
import { channelTitle, dayLabel } from './digest-copy';
import { rateText } from '../../../packages/db/src/rate-text';

/**
 * CVL-78 / T3 — "Copy fix instructions for my builder".
 *
 * The manual leg of the loop. A customer with no repo connected still has to
 * be able to act on a finding, and what they have is a chat box with whatever
 * built their site, or a person who will read a message. This module turns one
 * finding into one paste-ready message.
 *
 * NO MODEL. Every instruction is a template, and every specific in it —
 * the path, the percentages, the day, the error's own title, the stack frame,
 * the threshold — is interpolated from the finding's stored fields. A template
 * cannot hallucinate a file it never saw, and there is no sentence here that a
 * finding without the matching field can reach: null people, a missing path
 * and an unmapped stack all DROP their clause rather than fill it in.
 *
 * THE SAME CLAIMS BOUNDARY AS THE DIGEST. These sentences are read by somebody
 * who will change a live site, which makes an invented diagnosis more
 * expensive here than anywhere else in the product. So an instruction restates
 * what was measured and then asks for the generic, honest remedy for that
 * measurement. It never says why the number moved, never names a device or a
 * browser the detectors do not carry, and never claims a specific line of the
 * [removed when published: a note that named a real site or a private business detail]
 *
 * TEMPLATE VARIANTS. Ecommerce and lead-gen sites differ in what "the next
 * step" IS — a product page and a cart, versus a service page and an enquiry —
 * so the two conversion-shaped instructions (leak, dead page) carry both
 * wordings. Errors and page speed read identically for both, and are
 * deliberately not forked to look thorough.
 */

/** The workspace's picked template; null = created before the picker, which is
 *  a real state (migration 0025). Null falls back to the neutral wording. */
export type FixTemplate = FunnelTemplate | null;

/** Closes every instruction: the loop back to the change marker (CVL-77 / T2),
 *  which is what turns "I changed something" into a verdict once the 7 days after it are over. */
const TELL_ME =
  'Please tell me exactly what you changed, so I can mark the change and read the verdict.';

const NEXT_STEP_BY_TEMPLATE: Record<'ecommerce' | 'lead_gen' | 'neutral', string> = {
  ecommerce: 'the product they were heading for',
  lead_gen: 'the service page or the enquiry form they were heading for',
  neutral: 'the next step they were heading for',
};

function templateKey(template: FixTemplate): 'ecommerce' | 'lead_gen' | 'neutral' {
  return template === 'ecommerce' || template === 'lead_gen' ? template : 'neutral';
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

/** Joins the clauses that survived their null guards. */
function sentences(parts: Array<string | null>): string {
  return parts.filter((part): part is string => part !== null && part.length > 0).join(' ');
}

// --- conversion --------------------------------------------------------------

function conversionInstruction(
  finding: ConversionFinding,
  date: string,
  template: FixTemplate,
): string {
  const measured =
    `On my site, ${finding.type === 'leak' ? 'fewer' : 'more'} people are getting from ` +
    `${finding.from_stage} to ${finding.to_stage} than usual — ${percent(finding.rate)} on ` +
    `${dayLabel(date)}, against ${percent(finding.baseline_rate)} over the ${TRAILING_DAYS} days before.`;

  if (finding.type === 'lift') {
    // There is nothing to fix. Asking for a fix anyway would be the template
    // pretending every finding is a problem.
    //
    // AND NOTHING TO CREDIT. The lift detector holds exactly one fact — a rate
    // above its own trailing mean. No change marker, no page dimension, no
    // control. So this asks what changed rather than asserting that something
    // did, and never tells a builder to preserve a change on the strength of a
    // cause this module cannot see.
    return sentences([
      measured,
      `I do not know what caused this, and neither does the tool — it only compares the rate ` +
        `with the ${TRAILING_DAYS} days before.`,
      `If you changed anything on the pages between those two steps in the last ` +
        `${TRAILING_DAYS} days, tell me what it was.`,
      TELL_ME,
    ]);
  }

  return sentences([
    measured,
    `Please look at the pages people see before ${finding.to_stage} and make ` +
      `${NEXT_STEP_BY_TEMPLATE[templateKey(template)]} obvious: one clear button they can see ` +
      `without scrolling, links that work, and nothing new in the way of it.`,
    'Do not change what the page promises — only how easy the next step is to take.',
    TELL_ME,
  ]);
}

// --- errors ------------------------------------------------------------------

/** The one frame a builder should be pointed at, spelled the way the Errors
 *  view spells it: the original source when a map resolved it, the file the
 *  browser reported when nothing did, and nothing at all when there is no
 *  stack. */
export interface FixFrame {
  fn?: string;
  file?: string;
  line?: number;
  orig?: { source: string; line: number; column: number; name: string | null } | null;
}

export interface IssueFixSubject {
  title: string;
  path: string | null;
  site_wide: boolean;
  people: number;
  events: number;
  first_seen: string;
  release: string | null;
  frames: FixFrame[];
  /** The stored kind (Errors room): a `resource` is a file that failed to load, said as one (story 11). */
  kind?: string | null;
  /** The browser of the latest occurrence, when the reader has it. */
  browser?: string | null;
}

function frameLine(frames: FixFrame[]): string | null {
  const frame = frames[0];
  if (!frame) return null;
  if (frame.orig) {
    return (
      `The top of the stack is ${frame.orig.name || frame.fn || 'an unnamed function'} in ` +
      `${frame.orig.source} at line ${frame.orig.line}.`
    );
  }
  if (!frame.file) return null;
  return (
    `The top of the stack is ${frame.fn || 'an unnamed function'} in ${frame.file}` +
    `${frame.line ? ` at line ${frame.line}` : ''}. That file is the built version, ` +
    `so the fault is in whatever it was built from.`
  );
}

/** An error group as the Errors section holds it (CVL-78 / T3). */
export function issueFixInstruction(issue: IssueFixSubject): string {
  if (issue.kind === 'resource') return resourceFixInstruction(issue);
  return sentences([
    `My site is throwing this error: "${issue.title}".`,
    issue.site_wide
      ? 'It fires across the whole site, not on one page.'
      : issue.path
        ? `It fires on ${issue.path}.`
        : null,
    issue.people > 0
      ? `${count(issue.people)} ${plural(issue.people, 'person has', 'people have')} hit it, ` +
        `${count(issue.events)} ${plural(issue.events, 'time', 'times')} in total, ` +
        `first seen on ${dayLabel(issue.first_seen.slice(0, 10))}.`
      : `First seen on ${dayLabel(issue.first_seen.slice(0, 10))}.`,
    issue.release ? `The build it came from is tagged ${issue.release}.` : null,
    frameLine(issue.frames),
    'Please reproduce it, fix it, and tell me what the fault was.',
    TELL_ME,
  ]);
}

/**
 * MCP usability story 11 — a file that failed to load is not an error the site "throws". Measured: a video's
 * address came back as "My site is throwing this error: <url>", with no page and no browser. It names the
 * file, the page it failed on and the browser, and asks for the remedy that fits a missing or blocked file.
 */
function resourceFixInstruction(issue: IssueFixSubject): string {
  return sentences([
    `A file on my site failed to load for visitors: "${issue.title}".`,
    issue.site_wide ? 'It fails across the whole site, not on one page.' : issue.path ? `It failed on ${issue.path}.` : null,
    issue.browser ? `The latest time was in ${issue.browser}.` : null,
    issue.people > 0
      ? `${count(issue.people)} ${plural(issue.people, 'person has', 'people have')} hit it, ` +
        `${count(issue.events)} ${plural(issue.events, 'time', 'times')} in total, ` +
        `first seen on ${dayLabel(issue.first_seen.slice(0, 10))}.`
      : `First seen on ${dayLabel(issue.first_seen.slice(0, 10))}.`,
    'Please check the file is at that address and loads in that browser, fix it, and tell me what the fault was.',
    TELL_ME,
  ]);
}

/** The same error, as the DIGEST holds it — fewer fields, so fewer clauses.
 *  The digest's new-issue finding carries no stack and no release, and this
 *  template does not invent either. */
function newIssueInstruction(finding: NewIssueFinding): string {
  const window = `the ${NEW_ISSUE_WINDOW_HOURS} hours to ${finding.window_end.slice(11, 16)} UTC on ${dayLabel(finding.window_end.slice(0, 10))}`;
  return sentences([
    `My site started throwing a new error: "${finding.title}".`,
    finding.path ? `It fires most often on ${finding.path}.` : null,
    finding.people !== null && finding.people > 0
      ? `${count(finding.people)} ${plural(finding.people, 'person', 'people')} hit it in ${window}.`
      : `It first appeared in ${window}.`,
    'Please reproduce it, fix it, and tell me what the fault was.',
    TELL_ME,
  ]);
}

/** An error that escalated, or came back after it was marked fixed (Errors room Task 13). The finding
 *  carries the title and when it moved — no count, no stack — and this template invents neither. */
function errorStateInstruction(finding: ErrorStateFinding): string {
  const when = `${finding.at.slice(11, 16)} UTC on ${dayLabel(finding.at.slice(0, 10))}`;
  return finding.type === 'error_escalating'
    ? sentences([
        `An error on my site started happening far more often than usual at ${when}: "${finding.title}".`,
        'Please find what changed, fix it, and tell me what the fault was.',
        TELL_ME,
      ])
    : sentences([
        `An error on my site that I had marked fixed came back at ${when}: "${finding.title}".`,
        'Please check the fix reached the live site, find why it did not hold, and tell me what the fault was.',
        TELL_ME,
      ]);
}

// --- page speed --------------------------------------------------------------

const VITALS_FIX: Record<
  VitalMetric,
  { measured: string; format: (value: number) => string; remedy: string }
> = {
  lcp: {
    measured: 'the biggest thing on screen took',
    format: (value) => `${(value / 1000).toFixed(1)}s`,
    remedy:
      'compress and correctly size the images on that page, let anything not needed for the ' +
      'first screen load later, and remove render-blocking scripts',
  },
  inp: {
    measured: 'it took',
    format: (value) => `${Math.round(value)}ms`,
    remedy:
      'cut the work that runs when somebody taps or clicks — split the long scripts up and ' +
      'drop anything on that page that is not doing a job',
  },
  cls: {
    measured: 'things moved around on screen while it loaded, scoring',
    format: (value) => value.toFixed(2),
    remedy:
      'reserve the space images, banners and embeds will take before they load, so nothing ' +
      'shoves the page down under the reader',
  },
};

function target(metric: VitalMetric): string {
  return VITALS_FIX[metric].format(VITALS_THRESHOLDS[metric].good);
}

function vitalsInstruction(finding: VitalsRegressionFinding, date: string): string {
  const copy = VITALS_FIX[finding.metric];
  return sentences([
    `The page ${finding.path} got worse for real visitors: ${copy.measured} ` +
      `${copy.format(finding.p75)} for 3 of 4 of them on ${dayLabel(date)}, against ` +
      `${copy.format(finding.baseline_p75)} over the ${TRAILING_DAYS} days before.`,
    `Please get it back under ${target(finding.metric)}: ${copy.remedy}.`,
    'Do not change what the page says.',
    TELL_ME,
  ]);
}

// --- dead pages --------------------------------------------------------------

const DEAD_PAGE_REMEDY: Record<'ecommerce' | 'lead_gen' | 'neutral', string> = {
  ecommerce: 'a link to the products that page is talking about',
  lead_gen: 'a way to get in touch, or a link to the service that page is talking about',
  neutral: 'one link to wherever you want people to go next',
};

function deadPageInstruction(
  finding: DeadPageFinding,
  date: string,
  template: FixTemplate,
): string {
  return sentences([
    `The page ${finding.path} got ${count(finding.pageviews)} views over the ${finding.days} days ` +
      `to ${dayLabel(date)}, and nobody clicked, scrolled or used a form on it.`,
    `Please give that page one clear next step — ${DEAD_PAGE_REMEDY[templateKey(template)]} — ` +
      'and put it where people can see it without scrolling.',
    TELL_ME,
  ]);
}

// --- entry point -------------------------------------------------------------

export function findingFixInstruction(
  finding: DigestFinding,
  date: string,
  template: FixTemplate,
): string {
  switch (finding.type) {
    case 'leak':
    case 'lift':
      return conversionInstruction(finding, date, template);
    case 'new_issue':
      return newIssueInstruction(finding);
    case 'vitals_regression':
      return vitalsInstruction(finding, date);
    case 'dead_page':
      return deadPageInstruction(finding, date, template);
    case 'channel_reauth':
      return channelReauthInstruction(finding);
    case 'error_escalating':
    case 'error_came_back':
      return errorStateInstruction(finding);
  }
}

/**
 * CVL-127: a broken channel is an owner action, not a code change — the
 * instruction says so instead of sending a builder hunting for a bug.
 */
function channelReauthInstruction(finding: ChannelReauthFinding): string {
  const title = channelTitle(finding.provider);
  return (
    `${title} stopped accepting Convertlyft's access — this is an account permission, not a site bug. ` +
    `No code change is needed: the site owner opens the Channels page and presses Reconnect on ${title}, ` +
    `approving once on the provider's own consent screen. Data reads from ${title} resume immediately after.`
  );
}
