/**
 * Fixture-date shifter. The S5 skew clamp rejects occurred_at older than 30
 * days, so corpora can no longer pin absolute dates — S() slides the whole
 * historical corpus forward by WHOLE UTC DAYS (bucket boundaries and
 * time-of-day preserved) to land the 2026-02-10 anchor 20 days before the
 * test run. Relative spacing between all fixture dates is unchanged, so
 * every exact-number assertion still holds.
 */
const DAY = 86_400_000;
const ANCHOR = Date.parse('2026-02-10T00:00:00.000Z');
export const FIXTURE_SHIFT_MS = (Math.floor(Date.now() / DAY) - 20) * DAY - ANCHOR;

/** Shift an ISO timestamp (any offset form) into the recent past, Z-form. */
export function S(iso: string): string {
  return new Date(Date.parse(iso) + FIXTURE_SHIFT_MS).toISOString();
}

/** Shifted timestamp rendered in a fixed-offset form (e.g. hours=4 -> +04:00). */
export function SOffset(iso: string, hours: number): string {
  const ms = Date.parse(iso) + FIXTURE_SHIFT_MS;
  const sign = hours < 0 ? '-' : '+';
  const hh = String(Math.abs(hours)).padStart(2, '0');
  const local = new Date(ms + hours * 3_600_000).toISOString();
  return `${local.slice(0, 19)}${sign}${hh}:00`;
}

/** Shifted UTC date-only string (YYYY-MM-DD), whole-day aligned. */
export function SDay(day: string): string {
  return S(`${day}T00:00:00.000Z`).slice(0, 10);
}
