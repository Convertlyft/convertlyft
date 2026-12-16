// THE APP-SHELL BANNER'S WORDS AND COLOURS (admin module A7; decisions §4, §6.3,
// §9 "Shared app-shell banner: paused, suspended, trial, promo, amend notice").
// Pure: takes GET /api/account-status's answer, returns the lines to show.
//
// Colour is meaning (voice.md): red = broken (an admin is in the account, or
// it is locked), amber = warn (soft suspend, paused collection), info for
// everything else. Every line carries its label beside its colour.
// A kind this file does not know is not shown: no guessed colour.

import { siteClock, siteDay } from '../dashboard/internals/reportZone';

const pad = (n) => String(n).padStart(2, '0');

/** "m:ss" until `iso`, never negative. */
export function countdown(iso, now = Date.now()) {
  const left = Math.max(0, Math.floor((Date.parse(iso) - now) / 1000));
  return `${Math.floor(left / 60)}:${pad(left % 60)}`;
}

// TZ-1: on the site's clock (its report zone), no zone suffix.
const utc = (iso) => `${siteDay(iso)} ${siteClock(iso)}`;

const FALLBACK = {
  soft: 'Convertlyft has suspended this account. You can still read your dashboards; changes, paid work and API access are stopped.',
  lock: 'Convertlyft has suspended and locked this account. Dashboards, data collection and API access are stopped.',
  paused: 'Convertlyft has paused data collection for this site, so visits are not being recorded.',
};

const NOTE_KINDS = ['amend', 'trial', 'promo'];
const NOTE_LABEL = { amend: 'Account notice', trial: 'Trial', promo: 'Promotion' };

/**
 * @param {null | { view_as, suspension, ingest_paused, notices }} status
 * @returns {Array<{ kind, tone, label, text, id?, dismiss?, exit? }>}
 */
export function bannerLines(status, now = Date.now()) {
  if (!status || typeof status !== 'object') return [];
  const notices = Array.isArray(status.notices) ? status.notices : [];
  const lines = [];
  if (status.view_as?.expires_at) {
    lines.push({
      kind: 'view_as', tone: 'broken', label: 'Read-only view', exit: true,
      text: `This is a Convertlyft admin view of the account: nothing can be changed. ${countdown(status.view_as.expires_at, now)} left.`,
    });
  }
  const kind = status.suspension?.kind;
  if (kind === 'soft' || kind === 'lock') {
    const n = notices.find((x) => x.kind === 'suspended');
    lines.push({
      kind: 'suspended', tone: kind === 'lock' ? 'broken' : 'warn', label: kind === 'lock' ? 'Locked' : 'Suspended',
      text: n?.message ?? FALLBACK[kind], ...(n ? { id: n.id, dismiss: false } : {}),
    });
  }
  if (status.ingest_paused && kind !== 'lock') {
    const n = notices.find((x) => x.kind === 'paused');
    lines.push({ kind: 'paused', tone: 'warn', label: 'Paused', text: n?.message ?? FALLBACK.paused, ...(n ? { id: n.id, dismiss: false } : {}) });
  }
  for (const n of notices) {
    if (!NOTE_KINDS.includes(n.kind)) continue;
    lines.push({
      kind: n.kind, tone: 'info', label: NOTE_LABEL[n.kind], id: n.id, dismiss: n.kind === 'amend',
      text: n.kind === 'amend' ? `${n.message} (${utc(n.created_at)})` : n.message,
    });
  }
  return lines;
}
