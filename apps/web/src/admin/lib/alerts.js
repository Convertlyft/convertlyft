import { adminFetch } from './api.js';

// Tab 12, Alerts (admin module A8): the page's pure logic. Label and colour
// travel together (voice.md): green = ok, amber = never ran yet, red = broken.

/** A job's state as a chip: label + MUI colour, always together. */
export function jobStateChip(state) {
  switch (state) {
    case 'ok': return { label: 'OK', color: 'success' };
    case 'missed': return { label: 'Missed', color: 'error' };
    case 'failing': return { label: 'Failing', color: 'error' };
    case 'stale': return { label: 'No good run', color: 'error' };
    case 'never_ran': return { label: 'Never ran', color: 'warning' };
    default: return { label: 'Unknown', color: 'default' };
  }
}

/** CVL-388 S0: the red banner over every admin page — jobs with no good run inside their window, or null. */
export function staleBanner(registry) {
  const bad = (registry ?? []).filter((r) => ['stale', 'missed', 'failing'].includes(r.state)).map((r) => r.job);
  if (bad.length === 0) return null;
  return bad.length === 1
    ? `1 job has no good run inside its window: ${bad[0]}. See Alerts.`
    : `${bad.length} jobs have no good run inside their window: ${bad.join(', ')}. See Alerts.`;
}

/** What happened to a message, in words. */
export function deliveryLabel(delivery) {
  return { sent: 'Sent', not_connected: 'Not sent (ops bot not connected)', failed: 'Send failed', recorded: 'Recorded only (not sent)' }[delivery] ?? delivery;
}

/* [removed when published: a note that named a real site or a private business detail] */
export function countsLine(counts) {
  if (!counts) return '';
  const parts = [['railway', 'Railway'], ['ops-vps', 'ops-vps'], ['vercel', 'Vercel'], ['pg_cron', 'pg_cron']]
    .filter(([k]) => counts[k]).map(([k, label]) => `${counts[k]} ${label}`);
  return `${counts.total} jobs: ${parts.join(', ')}`;
}

/** "15 min", "3 h", "36 h", "8 d" for a window in minutes. */
export function windowLabel(minutes) {
  if (minutes === null || minutes === undefined) return '—';
  if (minutes < 60) return `${minutes} min`;
  if (minutes > 36 * 60 && minutes % (24 * 60) === 0) return `${minutes / (24 * 60)} d`;
  return `${minutes / 60} h`;
}

/** A threshold as the owner sees it: the amount, or that it is not set and so nothing alerts. */
export function thresholdText(t) {
  return t?.value === null || t?.value === undefined ? 'Not set — no alert' : `$${t.value} ${t.unit === 'USD' ? '' : t.unit}`.trim();
}

/** The first line of a stored message (the full text is in the row). */
export function headline(message) {
  return String(message ?? '').split('\n')[0];
}

export function loadAlerts({ fetchImpl } = {}) {
  return adminFetch('/api/admin/alerts', { fetchImpl });
}

/** Set (a number or numeric string) or clear (null / '') a threshold. */
export function saveThreshold(key, value, { fetchImpl, cookie } = {}) {
  const v = value === '' || value === null || value === undefined ? null : String(value).trim();
  return adminFetch('/api/admin/alerts', { method: 'POST', body: { key, value: v }, fetchImpl, cookie });
}
