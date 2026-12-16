/**
 * Every sentence this product can say about an alert — on the page and in an
 * inbox — in one file, so the claims boundary is one read.
 *
 * THE RULE, inherited from the digest's own copy module and from
 * `.claude/rules/voice.md`: a sentence here may only state what the stored row
 * carries. The row is `alert_rules` plus one `alert_checks` row, both of which
 * hold numbers and no prose (migration 0119, same invariant as
 * `digests.findings`). Composition happens at READ time, so a wording fix
 * reaches last week's alert too.
 *
 * WHICH MEANS NO READER-RELATIVE WINDOWS. A check row may be days old, so every
 * window phrase is anchored to a stamp the row carries — the period it covers —
 * never to "the last 24 hours" measured from whenever somebody opens the page.
 *
 * AND NO INVENTED NUMBER. Every figure below is read out of `params`,
 * `suggested_because` or a check's `reason`. Where a number is absent the
 * sentence drops it rather than substituting a zero: "we could not attribute a
 * count" and "nobody was affected" are different facts.
 */
import { channelTitle } from './digest-action';
import type { AlertRuleRow } from './alerts';
import type { AlertOutcome, AlertSuppression } from './alert-state';
import { rateText } from './rate-text';
import { DEFAULT_STAGES } from './schema';
import { RESULTS } from './owner-words';
import type { DigestCheck } from './digest';
import { DIGEST_CHECK_NAMES, notJudgedSentence } from './digest-email-copy';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "19 Aug" — formatted by hand so a stale row names its real day rather than
 *  the reader's machine's idea of yesterday. */
export function dayLabel(date: string): string {
  const [, month, day] = date.split('-');
  return `${Number(day)} ${MONTHS[Number(month) - 1]}`;
}

const count = (value: number): string => Number(value).toLocaleString('en-US');
const percent = (rate: number): string => rateText(rate);
const plural = (value: number, one: string, many: string): string => (value === 1 ? one : many);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/**
 * CVL-634: a funnel step as the Funnels page names it (DEFAULT_STAGES), never its stored key ("got to purchase"). The
 * result step is the site's own result for a known non-shop type (RESULTS, as CVL-572); a shop, or a site whose type is
 * not known (yet), keeps Purchase. A key that is no default step is said as it is.
 */
export function stageName(key: string, siteType: string | null = null): string {
  const own = key === 'purchase' && siteType !== null && siteType !== 'shop' && siteType !== 'unknown'
    ? RESULTS[siteType as keyof typeof RESULTS] : undefined;
  if (own) return `${own.one[0]!.toUpperCase()}${own.one.slice(1)}`;
  return DEFAULT_STAGES.find((s) => s.key === key)?.name ?? key;
}

/** The tone a rule's alert wears, in the brand's own semantics: green = a win,
 *  amber = something leaking, red = something broken. Never decorative. */
export type AlertTone = 'lift' | 'leak' | 'broken' | 'info';

const TONES: Record<string, AlertTone> = {
  conversion_leak: 'leak',
  conversion_lift: 'lift',
  new_error: 'broken',
  vitals_regression: 'leak',
  dead_page: 'leak',
  channel_disconnected: 'broken',
  traffic_outside: 'leak',
  error_escalating: 'broken',
  error_came_back: 'broken',
};

export function alertTone(conditionKey: string): AlertTone {
  return TONES[conditionKey] ?? 'info';
}

/**
 * What this rule watches, as the owner would describe it.
 *
 * The subject is printed when the rule has one, because "a page nobody uses"
 * and "/pricing gets traffic and nobody uses it" are different subscriptions
 * and the page has to be able to show both in one list.
 */
export function alertTitle(rule: Pick<AlertRuleRow, 'condition_key' | 'subject' | 'params'>, siteType: string | null = null): string {
  const where = rule.subject === '' ? null : rule.subject;
  switch (rule.condition_key) {
    case 'conversion_leak':
      return where
        ? `Fewer people reaching the ${stageName(where, siteType)} step than usual`
        : 'Fewer people getting through a funnel step than usual';
    case 'conversion_lift':
      return where
        ? `More people reaching the ${stageName(where, siteType)} step than usual`
        : 'More people getting through a funnel step than usual';
    case 'new_error': {
      const floor = num(rule.params.min_people);
      return floor === null
        ? 'A new error on the site'
        : `A new error that hit at least ${count(floor)} ${plural(floor, 'person', 'people')}`;
    }
    case 'vitals_regression':
      return where ? `${where} getting slower than usual` : 'A page getting slower than usual';
    case 'dead_page':
      return where
        ? `${where} getting traffic that nobody acts on`
        : 'A page getting traffic that nobody acts on';
    case 'channel_disconnected':
      return where
        ? `${channelTitle(where)} stops accepting our access`
        : 'A connected account stops accepting our access';
    case 'traffic_outside': {
      const lower = num(rule.params.lower);
      const upper = num(rule.params.upper);
      if (lower !== null && upper !== null) {
        return `A day outside ${count(lower)}–${count(upper)} visits`;
      }
      if (lower !== null) return `A day under ${count(lower)} ${plural(lower, 'visit', 'visits')}`;
      if (upper !== null) return `A day over ${count(upper)} ${plural(upper, 'visit', 'visits')}`;
      // No bound set: say that, rather than describing a watch that cannot run.
      return 'Visits outside a range — no range set yet';
    }
    case 'error_escalating':
      return 'An error in your code happening far more often than usual';
    case 'error_came_back':
      return 'An error in your code coming back after it was marked fixed';
    default:
      return String(rule.condition_key).replace(/_/g, ' ');
  }
}

/** How the alert is set up, in one line the owner can check against what they
 *  meant — said once per rule on the page, not repeated on every card. Every
 *  clause is a stored column. */
export function alertRuleLine(
  rule: Pick<AlertRuleRow, 'for_days' | 'throttle_days' | 'check_interval_days'>,
): string {
  const every = rule.check_interval_days > 1 ? `Checked every ${count(rule.check_interval_days)} days` : 'Checked once a day';
  const first = rule.for_days > 1 ? `once it has lasted ${count(rule.for_days)} days in a row` : 'the first day it happens';
  const again = rule.throttle_days > 1
    ? `again at most every ${count(rule.throttle_days)} days while it lasts`
    : 'again each day it lasts';
  return `${every} · emailed ${first}, ${again}, and once when it stops.`;
}

/** "Google Ads, Google Business Profile and Google Search Console". */
const listJoin = (items: string[]): string =>
  items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items.join('');

/** A page by its path, with the home page named rather than printed as "/". */
export const pageName = (path: string): string => (path === '/' ? 'the home page (/)' : path);

/** The suggestion's day, when the row says it. */
const suggestedOn = (createdAt: unknown): string | null =>
  typeof createdAt === 'string' && createdAt.length >= 10 ? dayLabel(createdAt.slice(0, 10)) : null;

/**
 * A suggestion whose evidence is gone (`syncSuggestedAlerts` marks it lapsed):
 * what the days read since show, and when it was suggested. Never last month's
 * reason presented as today's.
 */
function lapsedReason(
  conditionKey: string,
  why: Record<string, unknown>,
  createdAt: unknown,
): string {
  const daysRead = num(why.days_read);
  const read = daysRead === null ? 'the days we have read' : `the ${count(daysRead)} ${plural(daysRead, 'day', 'days')} we have read`;
  const on = suggestedOn(createdAt);
  const first = why.first != null && typeof why.first === 'object' ? (why.first as Record<string, unknown>) : {};
  const firstRead = num(first.days_read);
  const tail = on === null ? '' : ` We suggested this on ${on}.`;
  switch (conditionKey) {
    case 'new_error': {
      const was = num(first.days_with_a_new_error);
      const then = on !== null && was !== null && firstRead !== null
        ? ` We suggested this on ${on}, when there had been ${count(was)} in ${count(firstRead)} days.`
        : tail;
      return `No new error in ${read}.${then}`;
    }
    case 'conversion_leak':
    case 'conversion_lift':
      return `Your funnel has not had enough traffic to be judged on any of ${read}: a step needs 50 visits in a day.${tail}`;
    case 'vitals_regression':
      return `No page got slower than its own normal in ${read}.${tail}`;
    case 'error_escalating':
      return `No error in your code ran far above its usual level in ${read}.${tail}`;
    case 'error_came_back':
      return `No error in your code came back after it was marked fixed in ${read}.${tail}`;
    case 'channel_disconnected':
      return `You have no account connected now.${tail}`;
    default:
      return `We would not suggest this from ${read}.${tail}`;
  }
}

/**
 * Why this was suggested — read out of `suggested_because`, which holds only
 * counted numbers.
 *
 * Returns null for a rule the owner added themselves: there is nothing for us
 * to explain about their own choice.
 */
export function suggestionReason(
  rule: Pick<AlertRuleRow, 'origin' | 'condition_key' | 'suggested_because'> & { created_at?: string },
): string | null {
  const why = rule.suggested_because;
  if (rule.origin !== 'suggested' || why == null || typeof why !== 'object') return null;
  if (why.lapsed === true) return lapsedReason(rule.condition_key, why, rule.created_at);
  const daysRead = num(why.days_read);
  const readClause = daysRead === null ? 'the days we have read' : `the ${count(daysRead)} ${plural(daysRead, 'day', 'days')} we have read`;
  const ofDays = daysRead === null ? 'the days we have read' : `the ${count(daysRead)} ${plural(daysRead, 'day', 'days')}`;
  const lead = 'Why we suggest it:';

  switch (rule.condition_key) {
    case 'conversion_leak': {
      const judged = num(why.days_with_a_judged_step) ?? 0;
      const leaks = num(why.days_with_a_leak) ?? 0;
      if (judged === 0 && leaks === 0) return lapsedReason('conversion_leak', why, null);
      const base = `${lead} your funnel had enough traffic to be judged on ${count(judged)} of ${ofDays}`;
      return leaks > 0
        ? `${base}, and a step moved against its own normal on ${count(leaks)} of them.`
        : `${base}. No step has moved against its own normal yet.`;
    }
    case 'new_error': {
      const days = num(why.days_with_a_new_error) ?? 0;
      return `${lead} a new error appeared on ${count(days)} of ${readClause}.`;
    }
    case 'vitals_regression': {
      const days = num(why.days_with_a_slower_page) ?? 0;
      const pages = Array.isArray(why.pages) ? why.pages.filter((p): p is string => typeof p === 'string') : [];
      const named = pages.length === 0 ? '' : `: ${listJoin(pages.map(pageName))}`;
      return `${lead} a page got slower than its own normal on ${count(days)} of ${ofDays}${named}.`;
    }
    case 'dead_page': {
      const days = num(why.days_seen) ?? 0;
      const views = num(why.most_pageviews_in_a_window);
      const seen = `${lead} this page came up on ${count(days)} of ${readClause}`;
      return views === null
        ? `${seen}.`
        : `${seen}, with up to ${count(views)} views in a window and nobody acting on it.`;
    }
    case 'channel_disconnected': {
      const connected = Array.isArray(why.connected)
        ? why.connected.filter((p): p is string => typeof p === 'string').map(channelTitle)
        : [];
      if (connected.length === 0) return `${lead} you have a connected account.`;
      return `${lead} you have ${listJoin(connected)} connected.`;
    }
    case 'traffic_outside': {
      const quietest = num(why.quietest_day_visits);
      const day = str(why.quietest_day);
      const basis = num(why.basis_days);
      const busiest = num(why.busiest_day_visits);
      if (quietest === null) return `${lead} from ${readClause}.`;
      const on = day === null ? '' : ` (${dayLabel(day)})`;
      const over = basis === null ? ofDays : `the ${count(basis)} ${plural(basis, 'day', 'days')}`;
      const top = busiest === null ? '' : `; your busiest had ${count(busiest)}`;
      return `${lead} your quietest day in ${over} was ${count(quietest)} ${plural(quietest, 'visit', 'visits')}${on}${top}.`;
    }
    case 'error_escalating': {
      const days = num(why.days_escalating) ?? 0;
      return `${lead} an error in your code ran far above its usual level on ${count(days)} of ${readClause}.`;
    }
    case 'error_came_back': {
      const days = num(why.days_came_back) ?? 0;
      return `${lead} an error in your code came back after it was marked fixed on ${count(days)} of ${readClause}.`;
    }
    default:
      return `${lead} from ${readClause}.`;
  }
}

/**
 * What one check actually found, from its `reason`.
 *
 * This is the sentence that reaches an inbox, so it is the least forgiving one
 * in the product. Every number in it is read out of the check row; where the
 * row does not carry one, the clause is dropped.
 */
export function alertFiredSentence(
  rule: Pick<AlertRuleRow, 'condition_key' | 'subject'>,
  reason: Record<string, unknown>,
  periodEnd: string,
  siteType: string | null = null,
): string {
  const day = dayLabel(periodEnd);
  switch (rule.condition_key) {
    case 'conversion_leak':
    case 'conversion_lift': {
      const leak = rule.condition_key === 'conversion_leak';
      const to = str(reason.to_stage_key) ?? rule.subject;
      const rate = num(reason.rate);
      const baseline = num(reason.baseline_rate);
      const days = num(reason.baseline_days);
      const head = `${leak ? 'Fewer' : 'More'} people got to ${to ? `the ${stageName(to, siteType)} step` : 'the next step'} than usual on ${day}`;
      if (rate === null || baseline === null) return `${head}.`;
      const against =
        days === null
          ? `against ${percent(baseline)} over the days before`
          : `against ${percent(baseline)} over the ${count(days)} ${plural(days, 'day', 'days')} with traffic before`;
      return `${head} — ${percent(rate)}, ${against}.`;
    }
    case 'new_error': {
      const people = num(reason.people);
      const total = num(reason.new_issues);
      const head = total !== null && total > 1
        ? `${count(total)} new errors appeared on ${day}`
        : `A new error appeared on ${day}`;
      // people is null when no occurrence could be attributed — the sentence
      // drops the count rather than claiming nobody was affected.
      return people === null || people === 0
        ? `${head}.`
        : `${head}. ${count(people)} ${plural(people, 'person', 'people')} hit it.`;
    }
    case 'vitals_regression': {
      const path = str(reason.path) ?? rule.subject;
      const metric = str(reason.metric);
      const verb =
        metric === 'cls' ? 'moved around more as it loaded' : metric === 'inp' ? 'responded slower' : 'loaded slower';
      return `${path || 'A page'} ${verb} than its own normal on ${day}.`;
    }
    case 'dead_page': {
      const path = str(reason.path) ?? rule.subject;
      const views = num(reason.pageviews);
      const days = num(reason.days);
      if (views === null || days === null) return `${path || 'A page'} got traffic that nobody acted on.`;
      return `${path} got ${count(views)} views over the ${count(days)} ${plural(days, 'day', 'days')} to ${day} and nobody clicked, scrolled or used a form on it.`;
    }
    case 'channel_disconnected': {
      const provider = str(reason.provider) ?? rule.subject;
      const title = provider ? channelTitle(provider) : 'A connected account';
      return `${title} stopped accepting our access. Reads from it are paused until you reconnect; nothing else is affected.`;
    }
    case 'traffic_outside': {
      const visits = num(reason.visits);
      const breached = str(reason.breached);
      const bound = num(breached === 'upper' ? reason.upper : reason.lower);
      if (visits === null || bound === null) return `Visits on ${day} were outside the range you set.`;
      return breached === 'upper'
        ? `${count(visits)} ${plural(visits, 'visit', 'visits')} on ${day}, over your ${count(bound)}.`
        : `${count(visits)} ${plural(visits, 'visit', 'visits')} on ${day}, under your ${count(bound)}.`;
    }
    case 'error_escalating':
    case 'error_came_back': {
      // How many moved is the check's own count; without one the sentence is about one error.
      const issues = num(reason.issues);
      const many = issues !== null && issues > 1;
      const who = many ? `${count(issues)} errors in your code` : 'An error in your code';
      return rule.condition_key === 'error_escalating'
        ? `${who} started happening far more often than usual on ${day}.`
        : `${who} came back on ${day}, after ${many ? 'they were' : 'it was'} marked fixed.`;
    }
    default:
      return `Something you asked to be told about happened on ${day}.`;
  }
}

/**
 * The alert stopping. Grafana routes this transition for notification and so
 * do we: an alert that never says it stopped is one you have to go and check.
 *
 * WITH THE CHECK'S OWN NUMBERS where it carries them ("1 visit on 3 Oct, not
 * under your 1 — this stopped."), and the rule's own numbers otherwise. It used
 * to call alertTitle with params {}, so a visits rule with a floor of 1 was
 * emailed as "Visits outside a range — no range set yet — this stopped on
 * 3 Oct." (app audit 2026-09-30).
 */
export function alertResolvedSentence(
  rule: Pick<AlertRuleRow, 'condition_key' | 'subject'> & { params?: Record<string, unknown> },
  periodEnd: string,
  reason: Record<string, unknown> = {},
  siteType: string | null = null,
): string {
  const day = dayLabel(periodEnd);
  const visits = num(reason.visits);
  const lower = num(reason.lower);
  const upper = num(reason.upper);
  if (rule.condition_key === 'traffic_outside' && visits !== null && (lower !== null || upper !== null)) {
    const side = lower !== null && upper !== null
      ? `inside your ${count(lower)}–${count(upper)}`
      : lower !== null ? `not under your ${count(lower)}` : `not over your ${count(upper as number)}`;
    return `${count(visits)} ${plural(visits, 'visit', 'visits')} on ${day}, ${side} — this stopped.`;
  }
  return `${alertTitle({ ...rule, params: rule.params ?? {} }, siteType)} — this stopped on ${day}.`;
}

/**
 * Why a check reached no verdict, in the owner's words.
 *
 * This is the sentence the whole three-verdict design exists for. Silence would
 * read as good news; this says which thing we could not see, and why.
 */
export function alertInconclusiveSentence(reason: Record<string, unknown>, periodEnd: string): string {
  const day = dayLabel(periodEnd);
  switch (str(reason.why)) {
    case 'no_digest':
      return `We have no reading for ${day}, so this could not be checked. Nothing about it is known either way.`;
    case 'no_transition_cleared_the_sample_floor':
      return `No funnel step had enough visits on ${day} to be judged, so we cannot say whether this happened.`;
    case 'no_transition_count':
      return `The reading for ${day} carries no record of which funnel steps were checked, so this could not be judged.`;
    case 'new_error_without_a_people_count':
      return `A new error appeared on ${day}, but we could not attribute anybody to it — so we cannot tell whether it cleared the number you set.`;
    case 'dead_page_list_was_capped': {
      const cap = num(reason.cap);
      const limit = cap === null ? 'its limit' : `its limit of ${count(cap)}`;
      return `The list of quiet pages for ${day} reached ${limit}, so this page may simply not have been reached. We are not calling it clear.`;
    }
    case 'no_threshold_set':
      return 'This has no number to watch yet, so it cannot be checked. Set one and it starts working.';
    case 'bounds_inverted':
      return 'The bottom of this range is above the top, so nothing could ever sit inside it. Fix the two numbers and it starts working.';
    case 'no_visit_count':
      return `The reading for ${day} carries no visit count, so this could not be checked.`;
    case 'not_checked': {
      // CVL-863: the digest check this alert reads could not finish that day (owner Q45 wording).
      const check = str(reason.check);
      if (check && check in DIGEST_CHECK_NAMES) return notJudgedSentence(check as DigestCheck, periodEnd);
      return `This could not be checked for ${day}.`;
    }
    case 'unknown_condition':
      return 'This alert watches something this version no longer knows how to check. It is switched off in effect — tell us and we will sort it.';
    default:
      return `This could not be checked for ${day}.`;
  }
}

/** Why nothing was sent although something happened. The honest answer to
 *  "why did I not hear about that", straight off the check row. */
export function suppressionSentence(suppressed: AlertSuppression, periodEnd: string): string {
  const day = dayLabel(periodEnd);
  switch (suppressed) {
    case 'disabled':
      return `This was switched off on ${day}, so nothing was sent.`;
    case 'dismissed':
      return `You turned this suggestion down, so nothing was sent for ${day}.`;
    case 'snoozed':
      return `This happened on ${day} and you had it snoozed, so nothing was sent.`;
    case 'pending':
      return `This happened on ${day} but not for long enough yet to be worth telling you about.`;
    case 'throttled':
      return `This was still happening on ${day}. You have already been told, so we did not tell you again.`;
  }
}

/** The sentence for one check, whatever it concluded. Used by the email and the
 *  page, so the two can never describe one check differently. */
export function alertCheckSentence(
  rule: Pick<AlertRuleRow, 'condition_key' | 'subject'> & { params?: Record<string, unknown> },
  check: { outcome: AlertOutcome; reason: Record<string, unknown>; period_end: string },
  siteType: string | null = null,
): string {
  if (check.outcome === 'inconclusive') return alertInconclusiveSentence(check.reason, check.period_end);
  if (check.outcome === 'clear') return alertResolvedSentence(rule, check.period_end, check.reason, siteType);
  return alertFiredSentence(rule, check.reason, check.period_end, siteType);
}
