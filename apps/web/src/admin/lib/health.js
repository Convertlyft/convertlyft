// Health tab (CVL-372 S2/S5): the words and the ordering. The statuses themselves come from the
// server (packages/db/src/ops-health.ts); nothing here judges or counts.

import { formatAt } from './time.js';

/** Label and colour always travel together (voice.md): green working, amber look, red broken. */
export function statusChip(status) {
  switch (status) {
    case 'pass': return { label: 'Working', color: 'success' };
    case 'warn': return { label: 'Look at this', color: 'warning' };
    case 'fail': return { label: 'Broken', color: 'error' };
    default: return { label: 'Not measured', color: 'default' };
  }
}

const KIND_ORDER = ['app', 'jobs', 'data', 'platform', 'vendor'];
export const KIND_TITLE = {
  app: 'What people use',
  jobs: 'Scheduled jobs',
  data: 'Data',
  platform: 'Platforms we run on',
  vendor: 'Outside services',
};
const RANK = { fail: 0, warn: 1, pass: 2, unmeasured: 3 };

/** Sections in a fixed order; inside each, broken first, then look-at, working, not measured. */
export function groupServices(services) {
  return KIND_ORDER.map((kind) => ({
    kind,
    title: KIND_TITLE[kind],
    rows: services.filter((s) => s.kind === kind)
      .slice()
      .sort((a, b) => RANK[a.status] - RANK[b.status] || a.name.localeCompare(b.name)),
  })).filter((g) => g.rows.length > 0);
}

/** The one line at the top. */
export function headline(body) {
  const c = body.counts;
  if (body.overall === 'fail') return `${c.fail} broken, ${c.warn} to look at, ${c.pass} working.`;
  if (body.overall === 'warn') return `Nothing broken. ${c.warn} to look at, ${c.pass} working.`;
  return `Everything measured is working (${c.pass}).`;
}

/** `#/health?subject=<id>` (an alert's link) picks the row to open and scroll to. */
export function focusFromHash(hash) {
  const q = String(hash ?? '').split('?')[1];
  if (!q) return null;
  const id = new URLSearchParams(q).get('subject');
  return id && /^[a-z0-9-]+$/.test(id) ? id : null;
}

/** Jobs that need a look, worst first; working ones are counted, not listed. */
export function jobsToLookAt(jobs) {
  return jobs.filter((j) => j.status !== 'pass').sort((a, b) => RANK[a.status] - RANK[b.status] || a.job.localeCompare(b.job));
}

/** Endpoints and API/MCP operations that need a look, worst first; the rest are counted, not listed. */
export function endpointsToLookAt(endpoints) {
  const bad = (rows) => rows.filter((r) => r.status === 'fail' || r.status === 'warn').sort((a, b) => RANK[a.status] - RANK[b.status]);
  return { routes: bad(endpoints.routes), operations: bad(endpoints.operations) };
}

/** "3 broken, 2 to look at, 40 working, 108 with no requests". */
export function endpointCounts(c) {
  return `${c.fail} broken, ${c.warn} to look at, ${c.pass} working, ${c.unmeasured} with no requests`;
}

/** CVL-444 S51: one runtime flag row (GET /api/admin/flags) — state, when it last changed, who changed it. */
export function flagLine(f, zone) {
  const who = f.actor_email ? `${f.actor_email}${f.reason ? ` (${f.reason})` : ''}` : `${f.changed_by} (SQL)`;
  return `${f.name} · ${f.enabled ? 'on' : 'off'} · changed ${formatAt(f.changed_at, zone)} by ${who}`;
}
