// Owner decision 1 (2026-11-01): the per-site Ask switch in Admin › Ask & MCP. One runtime flag per workspace,
// named by packages/db/src/ask-switch.ts (the one name the start route and GET /connect/ask/on read), flipped through
// the audited POST /api/admin/flags: a reason and confirm on every flip, an admin_audit row behind each.
import { askSiteFlag } from '../../../../../packages/db/src/ask-switch';
import { adminFetch } from './api.js';

const WORKSPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The flags request for one site, or why it cannot be sent. */
export function askSiteRequest(workspaceId, enabled, reason) {
  const ws = String(workspaceId ?? '').trim().toLowerCase();
  if (!WORKSPACE_ID.test(ws)) return { error: 'Paste the site’s workspace id (a uuid).' };
  const why = String(reason ?? '').trim();
  if (!why) return { error: 'Say why: it goes in the audit log.' };
  if (why.length > 500) return { error: 'Keep the reason under 500 characters.' };
  return { body: { name: askSiteFlag(ws), enabled: enabled === true, reason: why, confirm: true } };
}

/** Switch Ask on or off for one site. Throws the reason it was not sent, or the server's refusal. */
export async function flipAskSite(workspaceId, enabled, reason, { fetchImpl, cookie } = {}) {
  const r = askSiteRequest(workspaceId, enabled, reason);
  if (r.error) throw new Error(r.error);
  return adminFetch('/api/admin/flags', { method: 'POST', body: r.body, fetchImpl, cookie });
}

/** One row of the tab's askSites: its state chip and when it last changed (UTC). */
export function askSiteLine(site) {
  return {
    state: site.enabled ? { label: 'On', tone: 'success' } : { label: 'Off', tone: 'default' },
    changed: site.changed_at ? `${String(site.changed_at).slice(0, 16).replace('T', ' ')} UTC` : '—',
    by: site.actor_email ?? site.changed_by ?? 'not recorded',
  };
}
