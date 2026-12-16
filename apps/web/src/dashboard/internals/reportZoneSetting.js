// SETTINGS → THIS SITE → REPORT TIME ZONE (K3). The one save path for the zone a site's report days are
// counted in. PATCH /api/workspaces/<id> with `report_timezone` (the archived route production serves,
// like the site address: internals/site-address.js). The server decides what a zone is and who may set it;
// this module only turns its answer into a sentence. Pure over fetch, pinned by apps/web/tests/report-zone-k3.test.ts.

import { zoneWords } from './reportZone';

/** The same rule the route enforces: the Owner or an admin. */
export const canEditReportZone = (you) => you?.role === 'owner' || you?.role === 'admin';

/** "UTC+4", "UTC−3:30", "UTC" — the zone's offset now. */
function offsetWords(zone) {
  try {
    const off = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(Date.now()).find((p) => p.type === 'timeZoneName')?.value ?? '';
    return off.replace(/^GMT/, 'UTC').replace('-', '−') || 'UTC';
  } catch {
    return '';
  }
}

/** What a person reads for a zone in the list: the place first, its region and offset after. */
export function zoneLabel(zone) {
  if (zone === 'UTC') return 'UTC';
  const parts = zone.split('/');
  const place = parts.slice(1).reverse().join(', ').replace(/_/g, ' ') || zone;
  return `${place} (${parts[0].replace(/_/g, ' ')}) · ${offsetWords(zone)}`;
}

/**
 * Every zone this browser knows as { value, label }: UTC first, then by place name, so typing "Dub" jumps
 * [removed when published: a note that named a real site or a private business detail]
 */
export function zoneChoices(current) {
  let all = [];
  try {
    all = Intl.supportedValuesOf('timeZone');
  } catch {
    all = [];
  }
  const rest = [...new Set([current, ...all].filter((z) => z && z !== 'UTC'))].map((value) => ({ value, label: zoneLabel(value) }));
  rest.sort((a, b) => a.label.localeCompare(b.label));
  return [{ value: 'UTC', label: zoneLabel('UTC') }, ...rest];
}

/** { ok: true, zone } on 200, else { ok: false, message }. Never throws. */
export async function saveReportZone(ws, zone, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(`/api/workspaces/${ws}`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ report_timezone: zone }),
    });
  } catch {
    return { ok: false, message: 'We could not reach Convertlyft just now, so the time zone was not changed. Try again.' };
  }
  const body = await res.json().catch(() => null);
  if (res.status === 200 && body?.report_timezone) return { ok: true, zone: body.report_timezone };
  if (res.status === 400) return { ok: false, message: 'That is not a time zone we know. Pick one from the list.' };
  if (res.status === 401) return { ok: false, message: 'You are signed out, so the time zone was not changed. Sign in again, then save it.' };
  if (res.status === 403) return { ok: false, message: 'Only the owner or an admin can change the report time zone.' };
  return { ok: false, message: 'The time zone was not changed. Try again.' };
}

/** What the row says after a save: what changed, for whom, and when it shows. */
export const savedLine = (zone) =>
  `Saved. Every page counts days in ${zoneWords(zone)} for everyone on this site, past days included. Reload in a minute to see it.`;
