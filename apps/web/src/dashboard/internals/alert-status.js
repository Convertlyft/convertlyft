import { dayLabel } from '../../../../../packages/db/src/alert-copy';
import { count, hm, plural } from './alert-lines';
import { siteDay, utcClockAtSite } from './reportZone';

// The two sentences at the top of the Alerts page (app audit 2026-09-30,
// 06-follow-up/alerts): the status sentence, which says first whether anything
// is wrong and what is covered, and the delivery line, which says who gets an
// alert and when the last one went. Pure, so both are tested without a browser.

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The workspace's last alert email: the newest check whose email reached anyone. */
export function workspaceLastEmail(checks) {
  let best = null;
  for (const c of Array.isArray(checks) ? checks : []) {
    if (!(c.sent > 0) || !c.first_attempt_at) continue;
    if (!best || c.first_attempt_at > best.first_attempt_at) best = c;
  }
  return best;
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * gets it." and, once one has gone, when the last alert email went and to how
 * many. In parts, because "daily briefing" is a link. Counts only: who the
 * people are is not this page's to print.
 */
export function deliveryParts(siteName, last) {
  const tail = last
    ? `The last alert email went to ${count(last.sent)} ${plural(last.sent, 'person', 'people')} on ${dayLabel(siteDay(last.first_attempt_at))} at ${hm(last.first_attempt_at)}.`
    : null;
  return { before: 'By email only, inside your ', link: 'daily briefing', after: `, to everyone on ${siteName} who gets it.`, tail };
}

const visits = (n) => `${count(n)} ${plural(n, 'visit', 'visits')}`;
const lowerOf = (rule) => (rule.condition_key === 'traffic_outside' ? num(rule.params?.lower) : null);

/**
 * The one-line answer to "is anything wrong, and what is covered?".
 *
 * `live` is [{ rule, model }] for every rule that is on (alert-history.js
 * liveModel). Never "now" for something happening: the newest evidence can be
 * older than yesterday, so it names the last day read. A day our check skipped
 * that should have emailed is said as our fault, because it is.
 */
export function statusSentence({ live, suggested, siteName, sessions }) {
  const sugTail = suggested > 0 ? ` ${count(suggested)} suggested for ${siteName}, from what we have seen on it.` : '';
  if (live.length === 0) {
    if (suggested > 0) return `No alerts on yet.${sugTail}`;
    return sessions === 0
      ? 'No alerts on yet, and nothing to suggest: we suggest from what a site has done, and we have not seen a visit on this one yet.'
      : 'No alerts on yet, and nothing to suggest yet.';
  }
  const head = `${count(live.length)} ${plural(live.length, 'alert', 'alerts')} on`;

  const firing = live.filter((e) => e.model.firing);
  if (firing.length) {
    const { rule, model } = firing[0];
    const lr = model.lastRead;
    const who = firing.length === 1 ? 'it was' : `${count(firing.length)} of them were`;
    let detail = '';
    const lower = lowerOf(rule);
    if (firing.length === 1 && lower !== null && lr) {
      const v = lr.chk ? num(lr.chk.reason?.visits) : num(lr.digest?.watched?.visits);
      if (v !== null) detail = `: ${visits(v)}, under your ${count(lower)}${model.startDay ? `, since ${dayLabel(model.startDay.date)}` : ''}`;
    }
    const due = model.days.find((d) => d.kind === 'due');
    const dueTail = due ? ` ${dayLabel(due.date)} is read at about ${utcClockAtSite('06:00')}.` : '';
    const on = lr ? `${dayLabel(lr.date)}, the last day we have read` : 'the last day we have read';
    return `${head}, and ${who} still happening on ${on}${detail}.${dueTail}${sugTail}`;
  }

  const missed = live.filter((e) => e.model.kind === 'missed');
  if (missed.length) {
    const { rule, model } = missed[0];
    const md = model.missedDay;
    const lower = lowerOf(rule);
    const v = num(md.digest?.watched?.visits);
    const same = missed.every((e) => lowerOf(e.rule) === lower && e.model.missedDay.date === md.date);
    const who = missed.length === 1 && live.length === 1 ? 'It' : `${count(missed.length)} of them`;
    const what = lower !== null && v !== null && same
      ? `your briefing counted ${visits(v)} that day, under your ${count(lower)}`
      : `your briefing for that day met what ${missed.length === 1 ? 'it watches' : 'they watch'} for`;
    return `${head}. ${who} should have told you about ${dayLabel(md.date)}: ${what}, but our check did not run, so no alert email went. That is a fault on our side, not yours.${sugTail}`;
  }

  const notChecked = live.filter((e) => e.model.notChecked);
  if (notChecked.length) {
    const of = live.length > 1 ? ` on ${count(notChecked.length)} of them` : '';
    return `${head}. Nothing happening now that we know of: the check for ${dayLabel(notChecked[0].model.yest)} has not run${of}.${sugTail}`;
  }
  if (live.every((e) => e.model.kind === 'new')) return `${head}. The first check runs with the next daily briefing.${sugTail}`;
  return `${head}. Nothing happening now.${sugTail}`;
}
