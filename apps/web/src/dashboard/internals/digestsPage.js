// The Digests page, redesigned (app audit 2026-09-30, 06-follow-up/digests): every decision the page
// makes, as pure functions over the /digests answer (apps/web/digests-sql.mjs). No fetch, no JSX.
// Pinned by tests/digests-page.test.ts.
//
// ONE VOCABULARY. The sentences are the EMAIL's — renderFinding / quietSummary / dailySubject from
// packages/db/src/digest-email-copy.ts — so the page and the inbox cannot describe one finding two
// ways. What is added here is only what the page has and the email does not: the delivery record,
// the grouping of a day's errors, and the limit beside a rate.
//
// ONE CLOCK: the site's (TZ-1, CVL-388). A digest counts a UTC day and the jobs run on UTC; every
// time a person reads here is the site's report zone (internals/reportZone.js), with no zone suffix.
import {
  CONVERSION_MIN_ENTERING_SESSIONS,
  NEW_ISSUE_WINDOW_HOURS,
} from '../../../../../packages/db/src/digest';
import {
  dailySubject,
  dayLabel,
  notCheckedSentence,
  quietSummary,
  renderFinding,
  vitalsValue,
} from '../../../../../packages/db/src/digest-email-copy';
import { VITAL_LIMITS } from './healthReport';
import { reportZone, siteClock, siteDay, utcClockAtSite } from './reportZone';
import { EMAIL_KINDS, MONDAY_REPORT_AT } from '../../../../../packages/db/src/email-prefs';

// The send times. The daily email: "0 6 * * *" UTC (scripts/railway-fleet.mjs digest-cron), a rule,
// not a measurement. The Monday report (S22): 07:30 on every site's own clock (packages/db/src/monday-report.ts).
export const DAILY_SEND_UTC = '06:00';
const MIN = CONVERSION_MIN_ENTERING_SESSIONS;

const num = (v) => Number(v).toLocaleString('en-US');
const plural = (n, one, many) => (n === 1 ? one : many);
const counted = (n, one, many) => `${num(n)} ${plural(n, one, many)}`;
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const diffDays = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

/** "Sun 4 Oct" — the UTC date, the email's own day format with its weekday. */
export const dayTitle = (date) => `${WD[new Date(`${date}T00:00:00Z`).getUTCDay()]} ${dayLabel(date)}`;

/** "28 Sep – 1 Oct", or "2 – 13 Sep" inside one month. */
export const spanLabel = (from, to) =>
  from.slice(0, 7) === to.slice(0, 7) ? `${Number(from.slice(8, 10))} – ${dayLabel(to)}` : `${dayLabel(from)} – ${dayLabel(to)}`;

/** The daily send time on the site's clock. `opts` names the zone and today only in tests. */
export const dailySendAtSite = ({ zone, now } = {}) => utcClockAtSite(DAILY_SEND_UTC, zone, now);

// ---- the header -------------------------------------------------------------------------------

export function scheduleParts(lastSent, { zone, now } = {}) {
  // The daily email counts one UTC day. On a UTC site that is "the day before"; elsewhere it is the 24 hours to that
  // day's end on the site's clock: west of UTC it ends the SAME evening the email goes out (LA: 17:00, sent 23:00).
  const end = utcClockAtSite('00:00', zone, now);
  const about = end === '00:00' ? 'about the day before' : `about the 24 hours to ${end}`;
  const parts = [`Monday report: Mondays at ${MONDAY_REPORT_AT}`, `Daily email, if you turn it on: at ${dailySendAtSite({ zone, now })} on days with something new, ${about}`];
  const d = lastSent?.daily;
  if (d?.at) parts.push(`Last daily email: ${dayLabel(siteDay(d.at, zone))} at ${siteClock(d.at, zone)} to ${counted(d.sent, 'person', 'people')}`);
  return parts;
}

const KIND_NAME = Object.fromEntries(EMAIL_KINDS.map((k) => [k.key, k.name]));

/** The toast after one of the viewer's switches moved (S22). */
export function prefToast(category, on, { zone, now } = {}) {
  const name = KIND_NAME[category] ?? category;
  if (!on) return `${name}: off for you. The rest of the team keeps theirs.`;
  if (category === 'weekly_report') return `${name}: on. The next one comes Monday at ${MONDAY_REPORT_AT}.`;
  if (category === 'daily_brief') return `${name}: on. It comes at ${dailySendAtSite({ zone, now })} on days with something new.`;
  return `${name}: on.`;
}

// ---- delivery -----------------------------------------------------------------------------------

const WHY = {
  skipped_no_members: 'the site had no team members yet',
  skipped_unmailable: 'nobody on the team has an address that can receive mail',
  // 0406, owner 2026-10-20: no email when nothing happened.
  skipped_nothing_new: 'nothing new happened, so there was nothing to tell',
};
// "Everyone turned these off" only when the read proved it (digests-sql.mjs `optedOut`).
const why = (d) =>
  d.skipped === 'skipped_no_recipients'
    ? d.optedOut ? 'everyone on the team had turned these off' : 'nobody on the team could receive it'
    : WHY[d.skipped] ?? d.skipped.replace(/_/g, ' ');

/** What happened to a day's daily email. `each` is a run's one line for all its days. */
export function deliveryLine(d, date, { each = false, zone } = {}) {
  if (d && d.sent > 0) {
    if (each) return { text: `Emailed each day to ${counted(d.sent, 'person', 'people')}`, bad: false };
    const sentDay = siteDay(d.at, zone);
    const on = sentDay === addDays(date, 1) ? '' : ` on ${dayLabel(sentDay)}`;
    const failed = d.failed > 0 ? ` · failed for ${num(d.failed)}` : '';
    return { text: `Emailed to ${counted(d.sent, 'person', 'people')} · ${siteClock(d.at, zone)}${on}${failed}`, bad: d.failed > 0 };
  }
  if (d && d.failed > 0) return { text: 'Email failed to send', bad: true };
  if (d && d.skipped) return { text: `Not emailed: ${why(d)}`, bad: false };
  return { text: `No record of an email for ${each ? 'these days' : 'this day'}`, bad: false };
}

/** The Monday report (D15) rides the Sunday its week ends on. A skip is not repeated: the daily says it. */
export function weeklyLine(w, zone) {
  if (!w) return null;
  if (w.sent > 0) return `${KIND_NAME.weekly_report} also sent · ${siteClock(w.at, zone)}`;
  if (w.failed > 0) return `${KIND_NAME.weekly_report} failed to send`;
  return null;
}

const deliveryKey = (d) =>
  !d ? 'none' : d.sent > 0 ? `sent:${d.sent}:${d.failed}` : d.failed > 0 ? 'failed' : `${d.skipped}:${d.optedOut}`;

/**
 * When a day was computed again AFTER its email went out, so the email may have said otherwise.
 * The job's own run writes the row and sends within the same minute (production, 4 Oct: both
 * 06:02:29Z), so only a later run counts: a recount is hours after the send, never seconds.
 */
const SAME_RUN_MS = 10 * 60_000;
export function recountedAt(day) {
  const d = day.delivery?.daily;
  if (!d || !(d.sent > 0) || !d.at || !day.computedAt) return null;
  return Date.parse(day.computedAt) - Date.parse(d.at) > SAME_RUN_MS ? day.computedAt : null;
}
const instant = (iso, zone) => `${siteClock(iso, zone)} on ${dayLabel(siteDay(iso, zone))}`;
export const recountCaption = (iso, zone) => `Recounted at ${instant(iso, zone)}, after the email went out.`;
export function recountLead(day, zone) {
  const at = recountedAt(day);
  const sent = day.delivery.daily.at;
  const sentWhen = siteDay(sent, zone) === siteDay(at, zone) ? siteClock(sent, zone) : instant(sent, zone);
  return `We recounted this day at ${instant(at, zone)}, after the email went out at ${sentWhen}, so the email may have said something different. Below is the recounted day.`;
}

// ---- the list -----------------------------------------------------------------------------------

const findingsOf = (day) => (Array.isArray(day.findings) ? day.findings : []);
const isQuiet = (day) => findingsOf(day).length === 0;
/** CVL-863 (owner Q45): a day whose checks did not all run is "Partly checked", never folded into a quiet group. */
const partlyChecked = (day) => Array.isArray(day.watched?.not_checked) && day.watched.not_checked.length > 0;

/**
 * Days newest first → rows: a day, a run of back-to-back quiet days with the same delivery result,
 * or a gap where no digest was stored. The newest day and a recounted day always stand alone.
 */
export function buildItems(digests) {
  const items = [];
  digests.forEach((day, k) => {
    if (k > 0) {
      const newer = digests[k - 1];
      const n = diffDays(newer.date, day.date) - 1;
      if (n > 0) items.push({ type: 'gap', from: addDays(day.date, 1), to: addDays(newer.date, -1), n });
    }
    const key = deliveryKey(day.delivery?.daily);
    const can = k > 0 && isQuiet(day) && !recountedAt(day) && !partlyChecked(day);
    const last = items[items.length - 1];
    if (can && last && last.can && last.key === key) {
      if (last.type === 'day') items[items.length - 1] = { type: 'run', days: [last.day, day], key, can: true };
      else last.days.push(day);
    } else items.push({ type: 'day', day, key, can });
  });
  return items;
}

export function gapLine(g) {
  if (g.n === 1) return { when: dayTitle(g.from), text: 'No email was written for this day, so none went out.' };
  return { when: spanLabel(g.from, g.to), text: `No email was written for these ${num(g.n)} days, so none went out.` };
}

const range = (lo, hi) => (lo === hi ? num(lo) : `${num(lo)} to ${num(hi)}`);

// CVL-863: a check that did not run that day (watched.not_checked); what it would have counted is absent, never 0.
const notRun = (w, check) => Array.isArray(w?.not_checked) && w.not_checked.includes(check);
const visitsRead = (w) => Number.isFinite(w?.visits) && !notRun(w, 'watched_numbers');

export function runSummary(run) {
  const days = run.days;
  const read = days.filter((d) => visitsRead(d.watched));
  const visits = read.length ? read.map((d) => d.watched.visits) : [0];
  const lo = Math.min(...visits);
  const hi = Math.max(...visits);
  const none = days.every((d) => !(d.watched?.transitions_checked > 0));
  const limit = !none
    ? null
    : hi < MIN
      ? `No funnel step was judged on these days: a step needs ${MIN} visits in a day, and the busiest of them had ${num(hi)}.`
      : `No funnel step reached the ${MIN} visits a day it needs to be judged on any of these days.`;
  return {
    dates: spanLabel(days[days.length - 1].date, days[0].date),
    summary: read.length ? `${num(days.length)} quiet days · ${range(lo, hi)} visits a day` : `${num(days.length)} quiet days`,
    lines: days.map((d) => {
      const w = d.watched ?? {};
      const errors = notRun(w, 'new_errors') ? 'new errors not checked'
        : w.new_issues > 0 ? counted(w.new_issues, 'new error', 'new errors') : 'no new errors';
      const seen = visitsRead(w) ? counted(w.visits, 'visit', 'visits') : 'visits not checked';
      return `${dayTitle(d.date)} · ${seen} · ${errors}${w.held_transition ? ` · ${w.held_transition} held` : ''}`;
    }),
    limit,
  };
}

/** One notice above the list when no day on screen was ever judged — the lead-gen site's case. */
export function limitNotice(digests) {
  if (!digests.length || digests.some((d) => d.watched?.transitions_checked > 0)) return null;
  const busiest = Math.max(...digests.map((d) => d.watched?.visits ?? 0));
  const why = busiest < MIN
    ? `A step needs ${MIN} visits in a day before we compare it, and your busiest day had ${num(busiest)}.`
    : `No step reached the ${MIN} visits in a day it needs before we compare it.`;
  return `Your funnel has not been judged on any day here. ${why} Until then this email still tells you about new errors.`;
}

// ---- a day's chips ------------------------------------------------------------------------------

const SEV_ORDER = { broken: 0, warn: 1, win: 2, null: 3 };
const KINDS = [
  ['new_issue', 'broken', (n) => counted(n, 'new error', 'new errors')],
  ['error_came_back', 'broken', (n) => `${num(n)} came back`],
  ['error_escalating', 'broken', (n) => `${num(n)} getting worse`],
  ['channel_reauth', 'broken', (n) => `${num(n)} reconnect needed`],
  ['leak', 'warn', (n) => counted(n, 'leak', 'leaks')],
  ['dead_page', 'warn', (n) => `${counted(n, 'page', 'pages')} nobody used`],
  ['vitals_regression', 'warn', (n) => `${num(n)} slower ${plural(n, 'page', 'pages')}`],
  ['lift', 'win', (n) => counted(n, 'win', 'wins')],
];

/** A slower page still inside Google's published good line (healthReport VITAL_LIMITS). */
const insideGood = (f) => VITAL_LIMITS[f.metric]?.good != null && f.p75 <= VITAL_LIMITS[f.metric].good;

export function goodLine(f) {
  if (f?.type !== 'vitals_regression' || !insideGood(f)) return null;
  return `${vitalsValue(f.metric, f.p75)} is still inside the ${vitalsValue(f.metric, VITAL_LIMITS[f.metric].good)} Google counts as good.`;
}

/** The day's own error count: the detector's, which can be more than the email names. */
const errorTotal = (day, stored) => (Number.isFinite(day.watched?.new_issues) ? Math.max(day.watched.new_issues, stored) : stored);

/** One chip per kind of news, word and colour together. A quiet day is grey, never green. */
export function dayChips(day) {
  const fs = findingsOf(day);
  if (!fs.length) return [{ sev: null, label: partlyChecked(day) ? 'Partly checked' : 'All quiet' }];
  const out = [];
  for (const [type, sev, words] of KINDS) {
    const mine = fs.filter((f) => f?.type === type);
    if (!mine.length) continue;
    const n = type === 'new_issue' ? errorTotal(day, mine.length) : mine.length;
    out.push({ sev: type === 'vitals_regression' && mine.every(insideGood) ? null : sev, label: words(n) });
  }
  return out.sort((a, b) => SEV_ORDER[a.sev] - SEV_ORDER[b.sev]);
}

// ---- an open day --------------------------------------------------------------------------------

// A day with nothing new sends no email (owner 2026-10-20), so it has no subject to show.
export const subjectLine = (day, site) =>
  findingsOf(day).length === 0 ? null : `Subject: ${dailySubject(findingsOf(day).length, day.date, site)}`;
export const quietLine = (day) => quietSummary(day.watched ?? { visits: 0 }, day.date);
/** CVL-863: the checks that could not finish that day, in the email's own sentence; null when all ran. */
export const notCheckedLine = (day) => notCheckedSentence(day.watched, day.date);

/** The series days dated before the digest's day, with their quietest and busiest. */
function prior(watched, date) {
  const s = (watched?.series ?? []).filter((x) => x.date < date);
  if (!s.length) return null;
  const v = s.map((x) => x.visits);
  return { n: s.length, min: Math.min(...v), max: Math.max(...v), from: s[0].date, to: s[s.length - 1].date };
}

export function funnelLine(w) {
  if (notRun(w, 'funnel')) return null; // CVL-863: notCheckedLine names it
  const tc = w?.transitions_checked ?? 0;
  if (tc > 0) return `${counted(tc, 'funnel step', 'funnel steps')} had the ${MIN} visits a day ${plural(tc, 'it needs', 'they need')} to be judged.`;
  if ((w?.visits ?? 0) < MIN) return `No funnel step was judged: a step needs ${MIN} visits in a day, and the whole site had ${num(w?.visits ?? 0)}.`;
  return `No funnel step reached the ${MIN} visits a day it needs to be judged.`;
}
export const quietLimit = (w) => (w?.transitions_checked > 0 ? null : funnelLine(w));

/** "368 visits · 309 pageviews · 86 pages. 28 Sep to 3 Oct: 43 to 88 visits a day." */
export function footerLine(w, date) {
  if (!visitsRead(w)) return null; // CVL-863: the numbers were not read that day
  const head = `${counted(w.visits ?? 0, 'visit', 'visits')} · ${counted(w.pageviews ?? 0, 'pageview', 'pageviews')} · ${counted(w.pages ?? 0, 'page', 'pages')}.`;
  const p = prior(w, date);
  if (!p) return head;
  if (p.n === 1) return `${head} ${dayLabel(p.from)}: ${counted(p.min, 'visit', 'visits')}.`;
  return `${head} ${dayLabel(p.from)} to ${dayLabel(p.to)}: ${range(p.min, p.max)} visits a day.`;
}

/** The limit beside a rate change: how many arrived, against the days before, and what a rate cannot say. */
export function conversionLimit(f, w, date) {
  const p = prior(w, date);
  const against = !p ? '' : p.n === 1 ? `, against ${num(p.min)} the day before` : `, against ${range(p.min, p.max)} a day on the ${num(p.n)} days before`;
  const crowd = p && (w.visits ?? 0) > p.max
    ? ` More people came than on ${p.n === 1 ? 'the day before' : `any of the ${num(p.n)} days before`}, and when the crowd changes, this rate can ${
      f.type === 'leak' ? 'drop without anything on the site breaking' : 'rise without anything on the site getting better'}.`
    : '';
  // CVL-863: past the rollup sketch's size the count is an estimate (owner 23 Nov: "about N").
  return `That day ${f.entering_sessions_estimated ? 'about ' : ''}${counted(f.entering_sessions, 'visit', 'visits')} entered ${f.from_stage}${visitsRead(w) ? ` and the whole site had ${counted(w.visits, 'visit', 'visits')}` : ''}${against}.${crowd} It is a ratio, not a path.`;
}

const BLOCK = {
  leak: ['warn', 'Leak'],
  lift: ['win', 'Win'],
  dead_page: ['warn', 'Leak'],
  vitals_regression: ['warn', 'Slower page'],
  channel_reauth: ['broken', 'Broken'],
  error_escalating: ['broken', 'Broken'],
  error_came_back: ['broken', 'Broken'],
};
const TO_ERRORS = { label: 'See it in Errors', page: 'errors', params: {} };

/** The open day's blocks, in the order of its chips: broken, the day's errors, leaks, wins, grey. */
export function findingBlocks(day) {
  const fs = findingsOf(day);
  const blocks = [];
  for (const f of fs) {
    if (!f || f.type === 'new_issue' || !BLOCK[f.type]) continue;
    const rendered = renderFinding(f, day.date, reportZone());
    if (!rendered) continue;
    const [sev, word] = BLOCK[f.type];
    blocks.push({
      kind: 'finding', sev: f.type === 'vitals_regression' && insideGood(f) ? null : sev, word, finding: f, rendered,
      // An error whose group was regrouped since cannot open by itself: the list can.
      action: f.fingerprint && f.listed !== true ? TO_ERRORS : rendered.action,
      limit: f.type === 'leak' || f.type === 'lift' ? conversionLimit(f, day.watched ?? {}, day.date) : goodLine(f),
    });
  }
  if (fs.some((f) => f?.type === 'new_issue')) blocks.push({ kind: 'errors', sev: 'broken', word: 'Broken' });
  // Stable: broken findings keep their place ahead of the errors group, which was pushed last.
  return blocks.sort((a, b) => SEV_ORDER[a.sev] - SEV_ORDER[b.sev] || (a.kind === 'errors') - (b.kind === 'errors'));
}

// ---- a day's new errors, as one group -----------------------------------------------------------

const KIND_PHRASE = {
  resource: (n) => (n === 1 ? "a file didn't load" : `${num(n)} files didn't load`),
  exception: (n) => (n === 1 ? 'a JS error' : `${num(n)} JS errors`),
  request: (n) => (n === 1 ? 'a request failed' : `${num(n)} requests failed`),
};

function fileName(title) {
  try {
    const seg = new URL(title).pathname.split('/').filter(Boolean).pop();
    return seg ? decodeURIComponent(seg) : title;
  } catch {
    return title;
  }
}
/** A file that didn't load by its file name (the full address stays in the hover title); else the message. */
const errorName = (f) => {
  const title = String(f.title ?? '');
  const file = f.kind === 'resource' || (f.kind == null && /^https?:\/\//i.test(title));
  return file ? fileName(title) : title;
};

export const ERRORS_SHOWN = 3;

export function errorGroup(day, { all }) {
  const errs = findingsOf(day).filter((f) => f?.type === 'new_issue');
  const stored = errs.length;
  const total = errorTotal(day, stored);
  // Most people first; ties keep the email's own order. A row with no count goes last.
  const sorted = [...errs].sort((a, b) => (b.people ?? -1) - (a.people ?? -1));
  const names = sorted.map(errorName);
  const twice = (name) => names.filter((n) => n === name).length > 1;

  let kinds = '';
  if (errs.every((f) => KIND_PHRASE[f.kind])) {
    const by = {};
    for (const f of errs) by[f.kind] = (by[f.kind] ?? 0) + 1;
    kinds = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => KIND_PHRASE[k](n)).join(', ');
  }
  const head = total > stored
    ? `${counted(total, 'new error', 'new errors')}.${kinds ? ` The ${num(stored)} this email names: ${kinds}.` : ''}`
    : `${counted(total, 'new error', 'new errors')}${kinds ? `: ${kinds}` : ''}.`;

  const rows = (all ? sorted : sorted.slice(0, ERRORS_SHOWN)).map((f, i) => ({
    key: f.fingerprint ?? String(i),
    name: twice(names[i]) && f.path ? `${names[i]} on ${f.path}` : names[i],
    full: `${f.title}${f.path ? ` — on ${f.path}` : ''}`,
    people: f.people == null ? 'no count' : counted(f.people, 'person', 'people'),
    issue: f.listed === true ? f.fingerprint : null,
  }));
  const unlisted = errs.filter((f) => f.listed !== true).length;
  const regrouped = unlisted === 0
    ? null
    : unlisted < stored
      ? 'Some of these errors were regrouped after this email went out, so those open the Errors list, not one by one.'
      : stored > 1
        ? 'These errors were regrouped after this email went out, so they open the Errors list, not one by one.'
        : 'This error was regrouped after this email went out, so it opens the Errors list.';
  const end = sorted[0]?.window_end;
  const beyond = total - stored;
  return {
    head,
    see: total > 1 ? 'See them in Errors' : 'See it in Errors',
    rows,
    more: stored > ERRORS_SHOWN ? (all ? 'Show fewer' : `Show ${num(stored - ERRORS_SHOWN)} more from this email`) : null,
    beyond: beyond > 0 ? `${num(beyond)} more ${plural(beyond, 'is', 'are')} only in Errors.` : null,
    window: end
      ? `Counted in the ${NEW_ISSUE_WINDOW_HOURS} hours to ${instant(end)}.${stored > 1 ? ' One person can hit several errors, so these counts do not add up to a total.' : ''}`
      : null,
    regrouped,
  };
}
