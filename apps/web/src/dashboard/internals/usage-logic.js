// Agent Surface S11 — the in-app usage panel's words (D17 amended, P13, D31).
// Pure: no fetch, no JSX. EVERY FIGURE COMES OFF `/connect/usage`, which is the
// same read as the `cvl_usage` tool (packages/db/src/usage.ts). Nothing here
// knows a price, a ceiling or a conversion rate.
import { reportZone, siteClock, siteDay } from './reportZone';
import { DAILY_LIMIT, PRICING, ROOMS } from '../../../../../packages/db/src/owner-words';

/** `Sep 15`. A refill date is a day, never a minute. */
export function fmtDay(iso, now = new Date()) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  // A day in another year says so: a yearly renewal on today's date read as today (walked 2026-10-14).
  const otherYear = d.getFullYear() !== now.getFullYear();
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(otherYear ? { year: 'numeric' } : {}) });
}

/** Spec §5.7: the grace banner. Null when nothing failed. */
export function paymentFailedLine(payment) {
  const failed = fmtDay(payment?.failed_at);
  if (!failed) return null;
  const until = fmtDay(payment?.grace_until);
  return `Your payment on ${failed} did not go through. Update your card${until ? ` by ${until}` : ''} or the plan ends and this account returns to Free. Nothing is deleted.`;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => Number(v).toLocaleString('en-US');

/** What the ledger calls each spend, in the room's words (as in
 *  apps/connect-server/lib/billing-payload.ts). Unknown actions are "Other usage", never the key. */
const ACTION_LABELS = {
  'run:seo_research': 'SEO research (agents)',
  'run:seo_flow_auto': 'Automatic SEO run',
  'run:seo_manual_pull': 'SEO checks you asked for',
  'run:seo_rank_batch': 'SEO data refreshes',
  'run:crawl_estimates': 'Crawl estimates',
  'run:error_owner_estimates': 'Error owner estimates',
  'crawl-pages': 'Crawled pages',
  ask: 'Ask',
  'content-draft': 'Content drafts',
  'error-fix-draft': 'Fix drafts',
  'swap-propose': 'Wording suggestions',
  'replay-summary': 'Replay summaries',
};

export const actionLabel = (action) => ACTION_LABELS[action] ?? 'Other usage';

/**
 * Today's limit, ROUNDED (CVL-446 #7): the server's own words for its step (daily-limit.ts limitStep), never a
 * figure worked out here. Near the limit it says big lookups may wait; used up, the server's words say when it
 * comes back.
 */
export function limitLine(dl) {
  if (!dl || typeof dl.used_words !== 'string') return null;
  if (dl.used_step === 'used_up') return `${dl.used_words} ${DAILY_LIMIT.storedStill}`;
  return `${dl.used_words} Resets at midnight, site time.${dl.near_limit ? ` ${DAILY_LIMIT.nearLine}` : ''}`;
}

/** Midnight UTC (when spending resets) on the site's clock, with its day when that is not plain midnight. */
function platformResumes(zone, now) {
  const next = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`).getTime() + 86_400_000;
  const clock = siteClock(next, zone);
  if (clock === '00:00') return 'midnight';
  return `${clock} ${siteDay(next, zone) === siteDay(now.getTime(), zone) ? 'today' : 'tomorrow'}`;
}

export function pausedLine(paused, zone = reportZone(), now = new Date()) {
  if (paused === 'suspended') return 'Paid work is stopped: this account is suspended by Convertlyft.';
  if (paused === 'site_limit') return 'Paid work is paused for today: this site has used today’s limit. It resumes at midnight, site time, or move up a plan step for a higher daily limit.';
  if (paused === 'platform') return `Paid work is paused across Convertlyft today while we check spending. It resumes at ${platformResumes(zone, now)}.`;
  return null;
}

export function researchLine(r) {
  if (!r || !isNum(r.bought_this_month) || !isNum(r.stored_answers)) return null;
  // Research is included (fair use); the line says what was bought, not what it cost (CVL-448: one wording).
  return `${num(r.bought_this_month)} research answers bought this month, ${num(r.stored_answers)} stored. Asking a stored question again is instant.`;
}

export function answersLine(t) {
  if (!t?.today || !t?.this_month) return null;
  return `Today: ${num(t.today.calls)} answers, about ${num(t.today.tokens)} tokens. This month: ${num(t.this_month.calls)} answers, about ${num(t.this_month.tokens)} tokens.`;
}

/**
 * 0267 — the three meters, one line each. A tier without a quota shows the
 * count alone; with one, the count against it and the share, and the state
 * names the step the owner is on (80%, the limit, twice the limit). Figures
 * come off the payload; nothing here knows a quota.
 */
const METER_NAMES = { visits: 'Visits', pages: PRICING.pagesScanned, replays: ROOMS.sessions.menu };

export function meterLine(kind, meter) {
  if (!meter || !isNum(meter.used)) return null;
  const name = METER_NAMES[kind] ?? kind;
  if (!isNum(meter.quota)) return `${name} this month: ${num(meter.used)}.`;
  const tail = meter.state === 'double' ? ' — more than twice the plan’s limit'
    : meter.state === 'over' ? ' — the plan’s limit is reached'
      : meter.state === 'near' ? ' — nearing the plan’s limit' : '';
  return `${name} this month: ${num(meter.used)} of ${num(meter.quota)} (${meter.percent}%)${tail}.`;
}

/** Amber when a meter is at or past 80% of its quota: a leak to act on, never decoration. */
export const meterWarns = (meter) => Boolean(meter && isNum(meter.quota) && meter.state !== 'ok');

/**
 * Spec §5.5: the lines the shell's banner shows on every room — a meter at 80%
 * or past its limit. Nothing when all is well, and nothing for a meter with no
 * quota. Pauses have their own line (`pausedLine`).
 * CVL-388 S38 (owner: no banner on every page): visits leave the banner; past the
 * month's visits, one card on Home says so (components/upgrade/VisitsLimitCard.jsx).
 */
export function quotaBannerLines(usage) {
  const meters = usage?.meters;
  if (!meters) return [];
  const lines = [];
  for (const kind of ['pages']) {
    if (meterWarns(meters[kind])) lines.push(meterLine(kind, meters[kind]));
  }
  return lines.filter(Boolean);
}

// CVL-447 (owner 2026-10-22): the one recording-state line, paused past twice the plan until the 1st, is upgrade-logic.js recordingPausedPrompt.
