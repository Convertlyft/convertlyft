import { ALERT_CONDITIONS } from '../../../../../packages/db/src/alerts';
import { alertTone, dayLabel, stageName } from '../../../../../packages/db/src/alert-copy';
import { CONVERSION_MIN_ENTERING_SESSIONS } from '../../../../../packages/db/src/digest';
import { channelTitle } from '../../../../../packages/db/src/digest-action';
import { DEFAULT_STAGES } from '../../../../../packages/db/src/schema';
import { ROOMS } from '../../../../../packages/db/src/owner-words';

// What the Alerts page can watch, in the page's words (app audit 2026-09-30,
// 06-follow-up/alerts). The catalogue itself — which conditions exist, whether
// one takes a subject, which page answers it — is ALERT_CONDITIONS, the list the
// write route validates against; only the words live here. The tone is
// alertTone, the same map the email's dot uses: broken = red, leak = amber,
// a win = green.

/** The nine conditions in the page's order: broken first, then leaks, then the win. */
const WORDS = [
  ['new_error', 'A new error on the site', 'Tells you the morning after an error we have not seen before shows up.', 'See errors'],
  ['error_escalating', 'An error in your code happening far more often than usual', 'Tells you when an error you already have starts happening far more often than usual.', 'See errors'],
  ['error_came_back', 'An error in your code coming back after it was marked fixed', 'Tells you when an error you marked fixed shows up again.', 'See errors'],
  ['channel_disconnected', 'A connected account stops accepting our access', 'Tells you when an account you connected stops letting us read from it.', `See ${ROOMS.connections.menu}`],
  ['conversion_leak', 'Fewer people getting through a funnel step than usual', 'Tells you the morning after fewer people than usual got from one step of your funnel to the next.', 'See the funnel'],
  ['traffic_outside', 'Visits outside a range you set', 'Tells you when a day has fewer, or more, visits than numbers you choose.', `See visits in ${ROOMS.analytics.menu}`],
  ['vitals_regression', 'A page getting slower than usual', 'Tells you when a page loads slower than its own normal.', 'See page speed'],
  ['dead_page', 'A page getting traffic that nobody acts on', 'Tells you when a page gets visits but nobody clicks, scrolls or uses a form on it.', 'See heatmaps'],
  ['conversion_lift', 'More people getting through a funnel step than usual', 'Tells you the morning after more people than usual got through a step, so you can see what changed.', 'See the funnel'],
];

export const CATALOGUE = WORDS.map(([key, name, tells, see], order) => ({
  key,
  name,
  tells,
  see,
  order,
  tone: alertTone(key),
  page: ALERT_CONDITIONS[key].page,
  subjectKind: ALERT_CONDITIONS[key].subjectKind,
  numbers: ALERT_CONDITIONS[key].needsThreshold,
}));

const BY_KEY = new Map(CATALOGUE.map((c) => [c.key, c]));

/** One condition's entry, or a plain fallback for a key this build no longer ships. */
export function catalogueEntry(key) {
  return BY_KEY.get(key) ?? { key, name: String(key).replace(/_/g, ' '), tells: '', see: '', order: 99, tone: 'info', page: null, subjectKind: 'none', numbers: false };
}

/** The tone chip: the word and the severity it wears. Never colour alone. */
export const TONE_CHIP = {
  broken: { label: 'Broken', severity: 'broken' },
  leak: { label: 'Leak', severity: 'warn' },
  lift: { label: 'Win', severity: 'win' },
  info: { label: 'Note', severity: 'info' },
};
export const TONE_RANK = { broken: 0, leak: 1, lift: 2, info: 3 };

/** What one subject is called on a button: "Only one page…". */
export const SUBJECT_UNIT = { stage: 'step', path: 'page', provider: 'account' };

/**
 * The funnel steps a rule can watch, named as the Funnels page names them. CVL-572 place 3: the last is the step set
 * up to count the site's result (Home's word for it), so a sign-up, enquiry or content site names its own result
 * (RESULTS, as CVL-571). A shop, or a site whose type is not known (yet), keeps Purchase, as #1803 does.
 */
/** @param {string | null} [siteType] */
export function stageChoices(siteType = null) {
  return DEFAULT_STAGES
    .filter((s) => ['interest', 'consideration', 'intent', 'purchase'].includes(s.key))
    .map((s) => ({ value: s.key, label: stageName(s.key, siteType) })); // CVL-634: the emails' words too (alert-copy.ts)
}

/** A long path cut in the middle, so its start and its end both stay readable. */
export function midCut(path, max = 52) {
  const p = String(path ?? '');
  if (p.length <= max) return p;
  return `${p.slice(0, 22)}…${p.slice(-(max - 23))}`;
}

/** A page by its path, with the home page named rather than printed as "/". */
export function pageName(path) {
  return path === '/' ? 'the home page (/)' : midCut(path);
}

/** A rule's subject as the owner would say it. */
/** @param {string} kind @param {string} subject @param {string | null} [siteType] */
export function subjectName(kind, subject, siteType = null) {
  if (!subject) return '';
  if (kind === 'path') return pageName(subject);
  if (kind === 'provider') return channelTitle(subject);
  if (kind === 'stage') return stageChoices(siteType).find((s) => s.value === subject)?.label ?? subject;
  return subject;
}

/**
 * The page that answers a rule, on this site: ALERT_CONDITIONS[key].page with
 * ?ws=, and the page itself when the rule watches one — the same target the
 * email's "Take a look" opens (alert-run.ts linkFor).
 */
export function alertHref(rule, ws) {
  const c = catalogueEntry(rule?.condition_key);
  if (!c.page) return null;
  const params = new URLSearchParams({ ws: ws ?? '' });
  if (c.subjectKind === 'path' && rule.subject) params.set('path', rule.subject);
  return `#/${c.page}?${params}`;
}

/**
 * The three parts of the page, from one rule list.
 *
 *   on         switched on and not turned down
 *   suggested  ours, still off, never turned down
 *   rest       every condition not already on or suggested, one row each — a
 *              row carries the rule when one exists (switched off, turned down),
 *              so switching it back on is the same switch. A condition whose
 *              general rule is on or suggested stays only when it can take a
 *              subject: then the row adds one for a single page, step or
 *              account, because a rule's subject is part of what it is
 *              (alert-store.ts upsertAlertRule's conflict target).
 */
export function alertSections(rules) {
  const all = Array.isArray(rules) ? rules : [];
  const on = all.filter((r) => r.enabled && !r.dismissed_at);
  const suggested = all.filter((r) => r.origin === 'suggested' && !r.enabled && !r.dismissed_at);
  const taken = new Set([...on, ...suggested].filter((r) => !r.subject).map((r) => r.condition_key));
  const rest = CATALOGUE.filter((c) => !taken.has(c.key) || c.subjectKind !== 'none').map((c) =>
    taken.has(c.key)
      ? { entry: c, rule: null, forOne: true }
      : {
          entry: c,
          rule: all.find((r) => r.condition_key === c.key && !r.subject && !(r.enabled && !r.dismissed_at)) ?? null,
          forOne: false,
        },
  );
  return { on, suggested, rest };
}

/* [removed when published: a note that named a real site or a private business detail] */
export function ungroup(value) {
  return String(value ?? '').replace(/[,\s]/g, '');
}

/* [removed when published: a note that named a real site or a private business detail] */
export function regroup(value) {
  const raw = ungroup(value);
  return /^\d+$/.test(raw) ? Number(raw).toLocaleString('en-US') : String(value ?? '');
}

/**
 * The visits band as the write route reads it. The numbers go across with
 * their grouping stripped and are otherwise unparsed: alert-routes.ts decides
 * what a band may be and says why when it refuses, and a second judge here
 * could only disagree with it.
 */
export function bandParams(lower, upper) {
  const params = {};
  if (ungroup(lower) !== '') params.lower = ungroup(lower);
  if (ungroup(upper) !== '') params.upper = ungroup(upper);
  return params;
}

/** The order suggestions read in: broken, then leaks, then wins; within a tone
 *  the most evidence first; a suggestion whose evidence is gone goes last. */
export function sortSuggestions(rules) {
  const evidence = (r) => {
    const b = r.suggested_because ?? {};
    if (b.lapsed) return 0;
    switch (r.condition_key) {
      case 'new_error': return Number(b.days_with_a_new_error) || 0;
      case 'conversion_leak': return Number(b.days_with_a_judged_step) > 0 ? Number(b.days_with_a_leak) || 0 : 0;
      case 'vitals_regression': return Number(b.days_with_a_slower_page) || 0;
      case 'channel_disconnected': return Array.isArray(b.connected) ? b.connected.length : 0;
      case 'dead_page': return Number(b.days_seen) || 0;
      case 'error_escalating': return Number(b.days_escalating) || 0;
      case 'error_came_back': return Number(b.days_came_back) || 0;
      default: return 1;
    }
  };
  return [...rules]
    .map((r) => ({ r, ev: evidence(r), c: catalogueEntry(r.condition_key) }))
    .sort((a, b) => ((a.ev === 0) - (b.ev === 0)) || (TONE_RANK[a.c.tone] - TONE_RANK[b.c.tone])
      || (b.ev - a.ev) || (a.c.order - b.c.order))
    .map((o) => o.r);
}

const count = (n) => Number(n).toLocaleString('en-US');
const readOf = (rules) => rules
  .map((r) => r.suggested_because ?? {})
  .find((b) => b.window_from && b.window_to && Number(b.days_read) > 0) ?? null;

/**
 * The Suggested section's lead: the window its evidence was read from, and how
 * each one emails — said once here instead of on every card. The window rides
 * on each suggestion's `because` (alert-suggest.ts); a row written before it
 * did says only where it came from.
 */
export function suggestionsLead(sorted, siteName) {
  const first = sorted[0] ?? {};
  const pending = Number(first.for_days) > 1 ? `once it has lasted ${count(first.for_days)} days in a row` : 'the first day it happens';
  const emails = `Each one emails you ${pending}, again at most every ${count(first.throttle_days ?? 7)} days while it lasts, and once when it stops.`;
  const read = readOf(sorted);
  if (!read) return `From what we have seen on ${siteName}. ${emails}`;
  return `From the ${count(read.days_read)} days we have read on ${siteName}, ${dayLabel(read.window_from)} to ${dayLabel(read.window_to)}. ${emails}`;
}

/**
 * The funnel's limit, beside the switch that would watch it: a step is judged
 * only on a day it had CONVERSION_MIN_ENTERING_SESSIONS visits. Said only when
 * the rows prove it — the site has no visits at all, or the latest read
 * proposed no funnel alert (it proposes one whenever any step was judged) —
 * and never as a guess.
 */
export function funnelLimit({ rules, sessions }) {
  const floor = count(CONVERSION_MIN_ENTERING_SESSIONS);
  if (sessions === 0) return `Your funnel cannot be judged yet: a step needs ${floor} visits in a day, and we have not seen a visit on this site yet.`;
  const all = Array.isArray(rules) ? rules : [];
  const read = readOf(all);
  if (!read) return null;
  const funnel = all.find((r) => r.origin === 'suggested' && !r.subject && (r.condition_key === 'conversion_leak' || r.condition_key === 'conversion_lift'));
  const b = funnel?.suggested_because ?? null;
  const notJudged = !funnel || b?.lapsed === true || (Number(b?.days_with_a_judged_step) === 0 && !(Number(b?.days_with_a_leak) > 0));
  if (!notJudged) return null;
  const traffic = all.find((r) => r.condition_key === 'traffic_outside' && r.suggested_because && !r.suggested_because.lapsed);
  const busiest = Number(traffic?.suggested_because?.busiest_day_visits);
  const tail = Number.isFinite(busiest) && busiest < CONVERSION_MIN_ENTERING_SESSIONS ? `, and your busiest day had ${count(busiest)}` : '';
  return `Your funnel has not had enough traffic to be judged on any of the ${count(read.days_read)} days we have read: a step needs ${floor} visits in a day${tail}.`;
}
