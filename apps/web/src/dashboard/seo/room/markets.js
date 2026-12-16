// App touch-ups #8 / #10 (2026-10-11) — one market key and one rank calendar
// for the room, the SEO service and the machine door. Pure: no React, no I/O.
import { fmtDate, fmtTime } from './format.js';
import { reportZone, zoneIso } from '../../internals/reportZone.js';
import { getLanguageLabel, getLocationLabel } from '../locations.js';

/**
 * THE MARKET KEY: country + language + device, e.g. "2784-en-desktop". A market
 * is the full triple (0114's primary key); keying the room by country alone
 * picked the wrong row whenever a site tracks one country on two devices.
 */
export function marketKey(m) {
  if (!m) return '';
  return `${m.locationCode}-${m.languageCode}-${m.device}`;
}

/**
 * The URL's `market` back into its parts. A bare location code (older links,
 * the MCP door's integer) gives the country only; anything unreadable is null.
 */
export function parseMarketKey(value) {
  if (value == null || value === '') return null;
  const [loc, lang, device] = String(value).split('-');
  const locationCode = Number(loc);
  if (!Number.isInteger(locationCode) || locationCode <= 0) return null;
  const out = { locationCode };
  if (lang && /^[a-z]{2,3}$/i.test(lang)) out.languageCode = lang.toLowerCase();
  if (device === 'desktop' || device === 'mobile') out.device = device;
  return out;
}

/** The market a key names, out of the room's list; null when it is not there. */
export function findMarket(markets, value) {
  const k = parseMarketKey(value);
  if (!k) return null;
  return (markets ?? []).find((m) => Number(m.locationCode) === k.locationCode
    && (!k.languageCode || m.languageCode === k.languageCode)
    && (!k.device || m.device === k.device)) ?? null;
}

/** "United States · English · mobile". */
export function marketLabel(m) {
  if (!m) return '';
  return [m.name ?? getLocationLabel(m.locationCode), m.languageCode ? getLanguageLabel(m.languageCode) : null, m.device].filter(Boolean).join(' · ');
}

/** The UTC hour the rank batch fires at (rank-cron, `0 2 * * *`). */
export const RANK_CHECK_HOUR_UTC = 2;
/** Mirrors RANK_CHECK_WEEKDAY in packages/db/src/seo-rank-schedule.ts (0 = Sunday). */
const RANK_CHECK_WEEKDAY = 1;

/**
 * Mirrors `rankMarketDueOn` (packages/db/src/seo-rank-schedule.ts) for code
 * that cannot import TypeScript (the SEO service runs plain Node).
 * `tests/seo-rank-section.test.ts` holds the two equal day by day.
 */
export function rankDueOn(schedule, runDate) {
  const day = new Date(`${runDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(runDate)) || Number.isNaN(day.getTime())) return false;
  switch (schedule ?? 'weekly') {
    case 'daily': return true;
    case 'weekly': return day.getUTCDay() === RANK_CHECK_WEEKDAY;
    case 'monthly': return day.getUTCDay() === RANK_CHECK_WEEKDAY && day.getUTCDate() <= 7;
    default: return false;
  }
}

/**
 * CVL-388: the schedule the rank job actually buys on (seo-rank-schedule.ts rankMarketsDueOn): under pricing v2 the
 * plan's cadence (Pro daily, Free weekly) replaces the stored one, except a market set to manual. `planCadence` is
 * null when the switch is off or the account has no keywords allowance; then the stored schedule stands.
 * @param {string|null|undefined} schedule the market's stored schedule
 * @param {string|null} [planCadence] cvl_account_allowances' keywords cadence, or null
 */
export const effectiveSchedule = (schedule, planCadence = null) =>
  (planCadence && schedule !== 'manual' ? planCadence : (schedule ?? 'weekly'));

/** What a market with no keywords says instead of a check date: the job buys nothing for it (rankMarketsDueOn). */
export const ADD_KEYWORDS_LINE = 'Add keywords to start checks.';

/**
 * WHEN THE NEXT CHECK RUNS, from the schedule's calendar — never "last check +
 * 7 days", which drifts the day a check runs late. The batch fires every day at
 * 02:00 UTC and buys the markets due that day; a site whose rank batch has never
 * been attempted is bought on its first batch day whatever the schedule.
 * Answers an ISO instant ("2026-10-12T02:00:00Z"), or null for `manual` and for a market with no keywords
 * (`keywordCount` 0: nothing is bought). `planCadence` is the plan's cadence (effectiveSchedule above).
 * @param {{ schedule?: string|null, planCadence?: string|null, keywordCount?: number|null, now?: Date|string, siteRanBefore?: boolean }} input
 * @returns {string|null}
 */
export function nextRankCheck({ schedule: stored, planCadence = null, keywordCount = null, now = new Date(), siteRanBefore = true }) {
  if (keywordCount === 0) return null;
  const schedule = effectiveSchedule(stored, planCadence);
  if (schedule === 'manual') return null;
  const at = new Date(now);
  if (Number.isNaN(at.getTime())) return null;
  const start = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  // Today's batch counts only while 02:00 UTC is still ahead.
  if (at.getTime() >= start.getTime() + RANK_CHECK_HOUR_UTC * 3600e3) start.setUTCDate(start.getUTCDate() + 1);
  for (let i = 0; i < 40; i += 1) {
    const day = new Date(start.getTime() + i * 864e5).toISOString().slice(0, 10);
    if (!siteRanBefore || rankDueOn(schedule, day)) return `${day}T0${RANK_CHECK_HOUR_UTC}:00:00Z`;
  }
  return null;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const CADENCE = { daily: 'daily', weekly: 'weekly (Mondays)', monthly: 'monthly (first Monday)' };

/** "Mon 12 Oct 2026, 06:00" — the room's one date format, with the weekday, on the site's clock (S2-1). */
export function fmtCheckTime(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '—';
  const local = fmtDate(iso);
  const weekday = WEEKDAYS[new Date(`${zoneIso(d.getTime(), reportZone()).slice(0, 10)}T00:00:00Z`).getUTCDay()];
  return `${weekday} ${local}, ${fmtTime(iso)}`;
}

/**
 * "First check Mon 12 Oct 2026, 02:00 UTC, then weekly (Mondays)." `schedule` is the one the job buys on
 * (effectiveSchedule); a market with no keywords (`keywordCount` 0) says ADD_KEYWORDS_LINE, never a date.
 * @param {string|null} iso nextRankCheck's answer
 * @param {string|null} schedule
 * @param {{ keywordCount?: number|null }} [opts]
 */
export function firstCheckLine(iso, schedule, { keywordCount = null } = {}) {
  if (keywordCount === 0) return ADD_KEYWORDS_LINE;
  if (schedule === 'manual') return 'No check is scheduled: this market is checked only when you press Check now.';
  if (!iso) return null;
  const then = CADENCE[schedule] ? `, then ${CADENCE[schedule]}` : '';
  return `First check ${fmtCheckTime(iso)}${then}.`;
}
