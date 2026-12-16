// CVL-640: the reverse trial's welcome note, once per trial in this browser. Its own module, not promo-logic.js:
// SignInGate loads promo-logic on /app's first download, and the words below come from owner-words, the signed-in
// copy chunk that must stay off that download (scripts/ci/bundle-budget.mjs). Only PromoNotice loads this file.

import { TRIAL_WELCOME } from '../../../../../packages/db/src/owner-words';

const DAY_MS = 86_400_000;

/** CVL-640: where this browser keeps "dismissed" for one trial's welcome note (its end instant names the trial). */
export const WELCOME_DISMISSED = (endsAt) => `cvl-trial-welcome-dismissed:${endsAt}`;

/** @typedef {{ getItem(key: string): string | null; setItem(key: string, value: string): void }} WelcomeStorage */

/**
 * Whether this trial's welcome was dismissed in `storage` (localStorage); a blocked storage reads as not dismissed.
 * @param {WelcomeStorage | null | undefined} storage @param {string} endsAt
 */
export function welcomeDismissed(storage, endsAt) {
  try {
    return storage?.getItem(WELCOME_DISMISSED(endsAt)) === '1';
  } catch {
    return false;
  }
}

/**
 * Remembers the dismissal in `storage`; a blocked storage shows the note once more next time.
 * @param {WelcomeStorage | null | undefined} storage @param {string} endsAt
 */
export function dismissWelcome(storage, endsAt) {
  try {
    storage?.setItem(WELCOME_DISMISSED(endsAt), '1');
  } catch {
    // blocked: shown again next time
  }
}

/** The trial's last days belong to the countdown bar (and the ending email, trial-emails.ts), not the welcome. */
const WELCOME_UNTIL_LEFT_MS = 2 * DAY_MS;

/**
 * CVL-640 (owner 2026-10-31): the welcome note on a reverse trial (the 14 days a new direct account starts with), until
 * the owner dismisses it in this browser (`storage`); never on a re-offer, a code's trial or a comp, and not in the
 * trial's last two days, when the countdown bar takes its place again. The end day is the reader's own (`timeZone`,
 * the browser's when unset): a late sign-up in New York ends on its evening, not on the UTC day after.
 * @param {any} o
 * @param {{ storage?: WelcomeStorage | null, now?: number, timeZone?: string }} [opts]
 */
export function welcomeLine(o, { storage, now = Date.now(), timeZone } = {}) {
  if (!o || o.source !== 'promo' || o.reverse_trial !== true) return null;
  const end = Date.parse(o.ends_at ?? '');
  if (Number.isNaN(end) || end - now <= WELCOME_UNTIL_LEFT_MS || welcomeDismissed(storage, o.ends_at)) return null;
  return TRIAL_WELCOME(new Date(end).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone }));
}
