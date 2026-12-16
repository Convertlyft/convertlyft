import { evaluateAlert } from '../../../../../packages/db/src/alert-evaluate';
import { nextAlertState } from '../../../../../packages/db/src/alert-state';

// One live rule's last 14 days, and what can honestly be said about it (app
// audit 2026-09-30, 06-follow-up/alerts).
//
// A DAY WITH NO CHECK IS READ THE WAY THE CHECK WOULD HAVE READ IT. The daily
// check reads one stored digest row (alert-run.ts) with evaluateAlert, and the
// repeat limit is nextAlertState (alert-state.ts). Both are pure, both are the
// cron's own functions, and /alerts carries the digests of the last 15 days —
// so for a day whose check never ran, this replays exactly what that check
// would have concluded and whether it would have emailed, instead of saying
// "we cannot say" about a day the product has already read. Nothing here is a
// second judge: it is the first one, run again on the same row.

const DAY_MS = 86_400_000;
export const STRIP_DAYS = 14;
/** After this UTC time, yesterday with no check is "not checked", not "due".
 *  The briefing run starts at 06:00 UTC (scripts/digest-cron.ts). */
export const LATE_UTC = '07:00';

export const addDays = (iso, n) => new Date(Date.parse(`${String(iso).slice(0, 10)}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Checks grouped ONCE by rule, newest first — each row reads its own slice
 * [removed when published: a note that named a real site or a private business detail] */
export function checksByRule(checks) {
  const map = new Map();
  for (const c of Array.isArray(checks) ? checks : []) {
    if (!map.has(c.alert_rule_id)) map.set(c.alert_rule_id, []);
    map.get(c.alert_rule_id).push(c);
  }
  for (const list of map.values()) list.sort((a, b) => b.period_end.localeCompare(a.period_end));
  return map;
}

/** The stored digests by day. */
export function digestsByDay(days) {
  return new Map((Array.isArray(days) ? days : []).map((d) => [d.period_end, d]));
}

/** When the email for a check went: its first attempt, or the check itself. */
const mailedAt = (c) => c.first_attempt_at ?? c.checked_at;

/**
 * The 14 days, oldest first, each one of:
 *   fired · fine · could (a check that reached no verdict) — a check ran;
 *   missed — no check ran, and that day's digest meets what the rule watches;
 *   none — no check ran, and the digest does not (or there is no digest);
 *   due — yesterday, before the morning run has had time to check it;
 *   before — the rule did not exist yet, or had never been checked.
 * A missed or none day carries `owed`: what the check would have emailed
 * ('fire' or 'resolve') once the repeat limit is applied, or null.
 */
/**
 * @typedef {{ date: string, kind: string, chk?: any, digest?: any, verdict?: any,
 *   owed?: 'fire' | 'resolve' | null, held?: any }} AlertDay
 */

/** @returns {AlertDay[]} */
export function ruleDays(rule, checks, digests, nowIso) {
  const today = nowIso.slice(0, 10);
  const yest = addDays(today, -1);
  const pastLate = nowIso.slice(11, 16) >= LATE_UTC;
  const byDay = new Map(checks.map((c) => [c.period_end, c]));
  const firstCheck = [...checks].sort((a, b) => a.period_end.localeCompare(b.period_end))[0] ?? null;
  // Before the first check in the window, a day counts only when the rule is
  // known to have been on: an alert the owner made themselves exists from its
  // created_at. A suggestion switched on later carries its suggestion date, not
  // the day it was switched on, so days before its first check are "before".
  const since = rule.origin === 'custom' && !rule.suggested_because && rule.created_at ? rule.created_at.slice(0, 10) : null;
  const neverChecked = !rule.last_checked_at && checks.length === 0;
  /** @type {AlertDay[]} */
  const days = [];
  for (let k = STRIP_DAYS - 1; k >= 0; k -= 1) {
    const date = addDays(yest, -k);
    const chk = byDay.get(date) ?? null;
    if (chk) {
      days.push({ date, chk, kind: chk.outcome === 'fire' ? 'fired' : chk.outcome === 'clear' ? 'fine' : 'could' });
    } else if (date === yest && !pastLate) {
      days.push({ date, kind: 'due' });
    } else if (neverChecked || (firstCheck && date < firstCheck.period_end && (!since || date < since)) || (!firstCheck && since && date < since)) {
      days.push({ date, kind: 'before' });
    } else {
      const digest = digests.get(date) ?? null;
      const verdict = digest ? evaluateAlert(rule, digest) : null;
      days.push({ date, kind: verdict?.outcome === 'fire' ? 'missed' : 'none', digest, verdict });
    }
  }
  replay(rule, days, firstCheck);
  return days;
}

/**
 * The repeat limit, replayed oldest to newest through nextAlertState: a checked
 * day takes its stored state_after (and its email, when it sent one, becomes the
 * last email); a day with no check takes what nextAlertState says the check
 * would have done at that day's briefing time. An email a missed day WOULD have
 * sent moves the last email too, so a run of missed days owes one email per
 * repeat window, not one a day.
 *
 * A first check that was itself held back ('throttled') proves an email went in
 * the throttle_days before it; its date is not kept, so a day before that check
 * is held against the check's own time, which is inside the same window. Before
 * the first check of an alert that was already happening, with no such proof,
 * nothing says when it last emailed — so no email is claimed owed there.
 */
function replay(rule, days, firstCheck) {
  let state = firstCheck ? firstCheck.state_before : rule.state;
  let streak = state === 'firing' || state === 'pending' ? 1 : 0;
  let last = firstCheck?.suppressed === 'throttled' ? { at: null, proof: firstCheck } : null;
  for (const d of days) {
    if (d.chk) {
      state = d.chk.state_after;
      streak = d.chk.outcome === 'fire' ? streak + 1 : d.chk.outcome === 'clear' ? 0 : streak;
      if (d.chk.notification === 'fire' || d.chk.notification === 'resolve') last = { at: mailedAt(d.chk) };
      continue;
    }
    if (d.kind !== 'missed' && d.kind !== 'none') continue;
    if (!d.verdict || d.verdict.outcome === 'inconclusive') continue;
    if (firstCheck && d.date < firstCheck.period_end && state === 'firing' && !last) continue;
    const now = d.digest.computed_at;
    const t = nextAlertState(
      {
        enabled: true,
        dismissedAt: null,
        state,
        consecutiveBreaches: streak,
        forDays: rule.for_days ?? 1,
        throttleDays: rule.throttle_days ?? 7,
        snoozedUntil: null,
        lastNotifiedAt: last ? (last.at ?? last.proof.checked_at) : null,
      },
      d.verdict.outcome,
      now,
    );
    d.held = d.kind === 'missed' && t.suppressed === 'throttled' ? last : null;
    d.owed = t.notification === 'none' ? null : t.notification;
    if (d.owed) last = { at: now, hypothetical: true, date: d.date };
    state = t.state;
    streak = t.consecutiveBreaches;
  }
}

/**
 * Everything a live row says, from its days: the chip's kind, the last check,
 * the last day read, where a run began, the gap after the last check.
 *
 * kind, in the chip's priority order: firing (the last check left it firing and
 * the last day read still meets it) · missed (a day after the last check meets
 * it and would have emailed) · notchecked (yesterday has no check after 07:00
 * UTC, or the last check reached no verdict) · snoozed · quiet · new.
 */
export function liveModel(rule, checks, digests, nowIso) {
  const days = ruleDays(rule, checks, digests, nowIso);
  const last = checks[0] ?? null;
  const readIdx = days.map((d, k) => (d.chk || d.digest ? k : -1)).filter((k) => k >= 0).pop();
  const lastRead = readIdx == null ? null : days[readIdx];
  const state = last ? last.state_after : rule.state;
  const firing = state === 'firing' && Boolean(lastRead) && (lastRead.kind === 'fired' || lastRead.kind === 'missed');
  const yesterday = days[STRIP_DAYS - 1];
  const notChecked = (yesterday.kind === 'none' && nowIso.slice(11, 16) >= LATE_UTC) || last?.outcome === 'inconclusive';
  const snoozed = Boolean(rule.snoozed_until) && Date.parse(rule.snoozed_until) > Date.parse(nowIso);
  let startDay = null;
  let startCheck = null;
  if (firing) {
    for (let k = readIdx; k >= 0 && (days[k].kind === 'fired' || days[k].kind === 'missed'); k -= 1) {
      startDay = days[k];
      if (days[k].chk) startCheck = days[k].chk;
    }
  }
  const lastIdx = last ? days.findIndex((d) => d.date === last.period_end) : -1;
  const gap = days.slice(lastIdx + 1).filter((d) => d.kind === 'none' || d.kind === 'missed').pop() ?? null;
  const missedDay = !firing && gap?.kind === 'missed' && gap.owed === 'fire' ? gap : null;
  const isNew = days.every((d) => d.kind === 'before' || d.kind === 'due');
  const kind = isNew ? 'new' : firing ? 'firing' : missedDay ? 'missed' : notChecked ? 'notchecked' : snoozed ? 'snoozed' : 'quiet';
  return { days, last, lastRead, state, firing, notChecked, snoozed, startDay, startCheck, gap, missedDay, kind, yest: addDays(nowIso, -1) };
}

/** The order of the On list, and of its filter chips. */
export const KIND_ORDER = ['firing', 'missed', 'notchecked', 'snoozed', 'quiet', 'new'];

/** How many live rules sit in each state, for the filter chips. */
export function kindCounts(models) {
  const counts = { all: models.length };
  for (const k of KIND_ORDER) counts[k] = 0;
  for (const m of models) counts[m.kind] += 1;
  return counts;
}

/** The On list in the order an owner needs it: happening first, quiet last. */
export function sortLive(entries) {
  return [...entries].sort((a, b) => KIND_ORDER.indexOf(a.model.kind) - KIND_ORDER.indexOf(b.model.kind));
}

/** The last email this rule sent, from its checks' delivery counts. */
export function lastEmail(checks) {
  let best = null;
  for (const c of checks) {
    if (!(c.sent > 0 || c.failed > 0) || !c.first_attempt_at) continue;
    if (!best || c.first_attempt_at > best.first_attempt_at) best = c;
  }
  return best;
}
