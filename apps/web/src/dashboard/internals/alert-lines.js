import {
  alertCheckSentence,
  alertFiredSentence,
  alertInconclusiveSentence,
  alertTitle,
  dayLabel,
} from '../../../../../packages/db/src/alert-copy';
import { catalogueEntry, subjectName } from './alert-catalogue';
import { siteClock, siteDay, utcClockAtSite } from './reportZone';

// The Alerts page's sentences about one live rule and its days (app audit
// 2026-09-30, 06-follow-up/alerts). Every number is read off the rule, a check
// row, a delivery count or a stored digest; where a row carries none, the
// clause says so rather than inventing one. The sentence an EMAIL carried comes
// from alert-copy.ts, the module the briefing renders from, so the page quotes
// it exactly.

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const count = (n) => Number(n).toLocaleString('en-US');
export const plural = (n, one, many) => (Number(n) === 1 ? one : many);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** "Sun 4 Oct". */
export const weekdayLabel = (iso) => `${WEEKDAYS[new Date(`${iso.slice(0, 10)}T00:00:00.000Z`).getUTCDay()]} ${dayLabel(iso.slice(0, 10))}`;
/** "10:04", an ISO instant on the site's clock (TZ-1). */
export const hm = (iso) => siteClock(iso);
/** "5 Oct 10:04", an ISO instant's day and time on the site's clock. */
export const dayTime = (iso) => `${dayLabel(siteDay(iso))} ${siteClock(iso)}`;
/** When the morning briefing's checks run (06:00 UTC, scripts/digest-cron.ts), on the site's clock. */
const checkedAt = () => utcClockAtSite('06:00');
const visits = (n) => `${count(n)} ${plural(n, 'visit', 'visits')}`;
const isTraffic = (rule) => rule.condition_key === 'traffic_outside';
const bandOf = (rule) => ({ lower: num(rule.params?.lower), upper: num(rule.params?.upper) });
/** The band a CHECK judged against is the one in its own reason: the owner may
 *  have changed the rule's numbers since. */
const checkedRule = (rule, c) => (c?.reason && (num(c.reason.lower) !== null || num(c.reason.upper) !== null)
  ? { ...rule, params: { lower: num(c.reason.lower) ?? undefined, upper: num(c.reason.upper) ?? undefined } }
  : rule);

/** "under your 1" / "over your 2,000", or the side it stayed inside. */
function against(rule, v) {
  const { lower, upper } = bandOf(rule);
  if (lower !== null && v < lower) return `under your ${count(lower)}`;
  if (upper !== null && v > upper) return `over your ${count(upper)}`;
  if (lower !== null && upper !== null) return `inside your ${count(lower)}–${count(upper)}`;
  if (lower !== null) return `not under your ${count(lower)}`;
  return upper !== null ? `not over your ${count(upper)}` : 'with no range set';
}

/** What the rule watches, as its row's title. A subject is named in it, a long
 *  path cut in the middle; a band names its numbers ("A day under 1 visit"). */
/** @param {any} rule @param {string | null} [siteType] */
export function ruleTitle(rule, siteType = null) {
  const entry = catalogueEntry(rule.condition_key);
  if (rule.subject) return `${entry.name}: ${subjectName(entry.subjectKind, rule.subject, siteType)}`;
  if (isTraffic(rule) || (rule.condition_key === 'new_error' && num(rule.params?.min_people) !== null)) return alertTitle(rule);
  return entry.name;
}

/** "22, 24, 27, 29 Sep, 2 and 4 Oct": days in one month share it, the last takes "and". */
export function dayList(dates) {
  const toks = dates.map((d, k) => {
    const lastOfMonth = k === dates.length - 1 || dates[k + 1].slice(0, 7) !== d.slice(0, 7);
    return lastOfMonth ? dayLabel(d) : String(Number(d.slice(8, 10)));
  });
  return toks.length > 1 ? `${toks.slice(0, -1).join(', ')} and ${toks[toks.length - 1]}` : toks.join('');
}

const digestVisits = (day) => num(day.digest?.watched?.visits);

/** One checked day, as its history line says it. */
function checkedLine(rule, c, siteType) {
  if (c.outcome === 'inconclusive') return alertInconclusiveSentence(c.reason ?? {}, c.period_end);
  const v = num(c.reason?.visits);
  if (isTraffic(rule) && v !== null) {
    const stopped = c.outcome === 'clear' && c.notification === 'resolve' ? ' — this stopped' : '';
    return `${visits(v)}, ${against(checkedRule(rule, c), v)}${stopped}.`;
  }
  if (c.outcome === 'fire') return alertFiredSentence(rule, c.reason ?? {}, c.period_end, siteType);
  return c.notification === 'resolve' ? 'Nothing this day — this stopped.' : 'Nothing this day.';
}

/** When a held day had already been emailed about. */
function heldWhen(rule, held) {
  if (held.hypothetical) return `this should already have told you about ${dayLabel(held.date)}`;
  if (held.at) return `you had been emailed on ${dayLabel(held.at.slice(0, 10))}`;
  return `you had been emailed in the ${count(rule.throttle_days ?? 7)} days before (the check for ${dayLabel(held.proof.period_end)} shows it)`;
}

/** One day of the 14, as its history line and its strip cell say it. */
/** @param {any} rule @param {any} day @param {string | null} [siteType] */
export function dayLine(rule, day, siteType = null) {
  if (day.chk) return checkedLine(rule, day.chk, siteType);
  if (day.kind === 'due') return `Due at about ${checkedAt()}, with the daily briefing.`;
  if (day.kind === 'before') return 'Before this alert was on.';
  const v = digestVisits(day);
  const counted = isTraffic(rule) && v !== null ? `Your briefing counted ${visits(v)}, ${against(rule, v)}` : null;
  if (day.kind === 'missed') {
    const head = `No check ran. ${counted ?? 'Your briefing for this day showed it happening'}`;
    if (day.owed === 'fire') return `${head}, so this should have told you.`;
    if (day.held) return `${head}. It was already happening and ${heldWhen(rule, day.held)}, so no new email was due.`;
    return `${head}.`;
  }
  if (!day.digest) {
    const what = isTraffic(rule) ? `whether visits ${bandOf(rule).lower !== null ? `fell under ${count(bandOf(rule).lower)}` : 'left your range'}` : 'whether it happened';
    return `No check ran for this day, so we cannot say ${what}.`;
  }
  if (day.verdict?.outcome === 'inconclusive') {
    const said = alertInconclusiveSentence(day.verdict.reason ?? {}, day.date);
    // CVL-863: the not-checked sentence already says the check did not run; one statement, not two.
    return day.verdict.reason?.why === 'not_checked' ? said : `No check ran. ${said}`;
  }
  const head = `No check ran. ${counted ?? 'Your briefing for this day did not show it'}`;
  return day.owed === 'resolve' ? `${head}, so this should have told you it stopped.` : `${head}, so there was nothing to tell you.`;
}

/** Whether a day was emailed, in the delivery column. Counts only, never an address. */
export function deliveryLine(rule, day) {
  const repeat = `Not emailed: you already knew, and it repeats at most every ${count(rule.throttle_days ?? 7)} days`;
  if (!day.chk) {
    if (day.owed) return { text: 'Not emailed: the check did not run' };
    if (day.held) return { text: repeat };
    return { text: '—' };
  }
  const c = day.chk;
  if (c.suppressed === 'throttled') return { text: repeat };
  if (c.suppressed === 'snoozed') return { text: 'Not emailed: snoozed' };
  if (c.suppressed === 'pending') return { text: 'Not emailed: it has not lasted long enough yet' };
  if (c.suppressed === 'disabled' || c.suppressed === 'dismissed') return { text: 'Not emailed: switched off' };
  if (!c.notification || c.notification === 'none') return { text: 'Nothing to send' };
  if (c.failed > 0 && !(c.sent > 0)) return { text: 'Email failed to send', failed: true };
  if (!(c.sent > 0)) return { text: 'No email went' };
  return { text: `Emailed to ${count(c.sent)} ${plural(c.sent, 'person', 'people')} · ${dayTime(c.first_attempt_at)}` };
}

/** The line under the rule line: the last check, and what the record says since. */
/** @param {any} rule @param {any} m @param {string | null} [siteType] */
export function resultLine(rule, m, siteType = null) {
  if (m.kind === 'new') return `On. The first check runs with the next daily briefing, at about ${checkedAt()}.`;
  if (!m.last) return 'Not checked yet. The first check runs with the next daily briefing.';
  const x = m.last;
  const day = dayLabel(x.period_end);
  const v = num(x.reason?.visits);
  let s;
  if (x.outcome === 'inconclusive') s = `The last check, for ${day}, could not give a result.`;
  else if (isTraffic(rule) && v !== null) s = `The last check was for ${day}: ${visits(v)}, ${against(checkedRule(rule, x), v)}.`;
  else s = x.outcome === 'fire' ? `The last check was for ${day}: ${alertFiredSentence(rule, x.reason ?? {}, x.period_end, siteType)}` : `The last check was for ${day}: nothing to report.`;
  if (m.firing && m.startDay) {
    const sc = m.startCheck;
    const mailed = sc && sc.sent > 0 && sc.first_attempt_at
      ? `, and you were emailed on ${dayLabel(siteDay(sc.first_attempt_at))} at ${hm(sc.first_attempt_at)}.`
      : '.';
    s += ` It started on ${dayLabel(m.startDay.date)}`;
    s += sc && sc.period_end !== m.startDay.date ? `. The first check to catch it was for ${dayLabel(sc.period_end)}${mailed}` : mailed;
  }
  const g = m.gap;
  if (g) {
    const gd = dayLabel(g.date);
    const gv = digestVisits(g);
    const counted = isTraffic(rule) && gv !== null ? `your briefing counted ${visits(gv)} that day` : null;
    if (g.kind === 'missed') {
      if (m.firing) s += ` No check ran for ${gd}, but ${counted ?? 'your briefing for that day showed it'}, so it was still happening.`;
      else {
        const what = counted ? `${counted.replace(/^your/, 'Your')}, ${against(rule, gv)}` : 'Your briefing for that day showed it happening';
        s += ` No check ran for ${gd}. ${what}${g.owed === 'fire' ? ', so this should have told you.' : '. It was already happening and you had been emailed, so no new email was due.'}`;
      }
    } else if (g.digest && counted) {
      s += ` No check ran for ${gd}. ${counted.replace(/^your/, 'Your')}, ${against(rule, gv)}, so there was nothing to tell you.`;
    } else {
      s += m.firing
        ? ` No check has run for ${gd}, so we cannot say whether it is still happening.`
        : ` No check has run for ${gd}, so we cannot say whether ${isTraffic(rule) ? 'visits dropped' : 'it happened'}.`;
    }
  }
  return s;
}

/**
 * The strip's caption, in words, with full numbers: what each kind of cell
 * counts and which days had no check. Returns the parts so the row can put a
 * swatch before each.
 */
export function stripCaption(rule, m) {
  const of = (k) => m.days.filter((d) => d.kind === k);
  const days = (n) => plural(n, 'day', 'days');
  const fired = of('fired');
  const parts = [];
  const firedLabel = isTraffic(rule) && bandOf(rule).lower !== null && bandOf(rule).upper === null
    ? `under your ${count(bandOf(rule).lower)}` : 'it happened';
  parts.push({ kind: 'fired', text: `${firedLabel} on ${count(fired.length)} ${days(fired.length)}` });
  parts.push({ kind: 'fine', text: `fine on ${count(of('fine').length)}` });
  if (of('could').length) parts.push({ kind: 'could', text: `could not be checked on ${count(of('could').length)}` });
  const none = m.days.filter((d) => d.kind === 'none' || d.kind === 'missed');
  if (none.length) {
    let text = `no check ran on ${count(none.length)} (${dayList(none.map((d) => d.date))})`;
    const missed = of('missed');
    if (missed.length) {
      const what = isTraffic(rule) && bandOf(rule).lower !== null && bandOf(rule).upper === null
        ? `your briefing counted under ${count(bandOf(rule).lower)} ${plural(bandOf(rule).lower, 'visit', 'visits')}`
        : 'your briefing showed it happening';
      text += `; on ${count(missed.length)} of them ${what} (${dayList(missed.map((d) => d.date))})`;
      const owed = missed.filter((d) => d.owed === 'fire');
      if (owed.length) text += `; ${count(owed.length)} of those should have emailed you (${dayList(owed.map((d) => d.date))})`;
    }
    parts.push({ kind: 'none', text });
  }
  const due = of('due');
  if (due.length) parts.push({ kind: 'due', text: `${dayLabel(due[0].date)} is checked at about ${checkedAt()}` });
  return parts;
}

/** The last email this rule sent, and the sentence it carried (alert-copy.ts). */
/** @param {any} rule @param {any} c @param {string | null} [siteType] */
export function lastEmailLine(rule, c, siteType = null) {
  if (!c) return 'No email has gone for this alert yet.';
  const when = dayTime(c.first_attempt_at);
  if (!(c.sent > 0)) return `Last email, ${when}: it failed to send.`;
  const said = alertCheckSentence(rule, { outcome: c.outcome, reason: c.reason ?? {}, period_end: c.period_end }, siteType);
  return `Last email, ${when}, to ${count(c.sent)} ${plural(c.sent, 'person', 'people')}: “${said}”`;
}

/** The chip on a live row, in the priority order the state model decides. */
export function chipFor(rule, m) {
  if (m.kind === 'new') return { label: 'Starts tomorrow', tone: null };
  if (m.firing) return { label: `Happening on ${m.lastRead ? dayLabel(m.lastRead.date) : 'the last day read'}`, tone: 'rule' };
  if (m.missedDay) return { label: `Missed ${dayLabel(m.missedDay.date)}`, tone: 'rule' };
  if (m.notChecked) return { label: `Not checked for ${dayLabel(m.yest)}`, tone: null, dashed: true };
  if (m.snoozed) return { label: `Snoozed until ${dayLabel(rule.snoozed_until.slice(0, 10))}`, tone: null };
  return { label: 'Quiet', tone: null };
}
