import type { PgDriver } from './driver';
import { countedFormSigsSql, formHoldsSigSql } from './page-types/form-store';

/**
 * FORMS S4 — THE NEXT MISCOUNT SURFACES ON ITS OWN (owner-approved 2026-10-16, platform-wide).
 *
 * Every form miscount found so far had one shape: many starts, nearly all "left unsent" (a Klaviyo popup
 * that focuses itself, collection filters, an app sign-in). Over the last 7 days, per site, counting only
 * the forms the reports count (CVL-403: named Contact, Lead or Sign-up), this says:
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 *                2,920 — its abandons were only 49%, so the left-unsent rule alone would have missed it);
 *   not_sorted   a form still Not sorted yet with 50 or more events — the rules and the model could not name it.
 * Numbers only from the query; the owner's own visits left out. The caller decides where the line goes.
 *
 * CVL-843: each read runs per workspace (LATERAL on e.workspace_id = w.id), so the events_v2 index
 * (workspace_id, event_key, received_at) is entered at its leading column. Without it, Postgres 17 (no skip scan) walked
 * the month partition's whole index: past the 10 s read cap on Vercel every tick from 8 Nov.
 */
export const GUARD_MIN_STARTS = 50;
export const GUARD_LEFT_SHARE = 0.9;
export const GUARD_SENT_SHARE = 0.05;

export interface FormsGuardLine {
  workspaceId: string;
  site: string;
  reason: 'left_unsent' | 'few_sent' | 'not_sorted';
  text: string;
}

const WINDOW = `e.received_at > now() - interval '7 days' and e.occurred_at > now() - interval '7 days' and not e.is_internal
  and e.event_key in ('form_start', 'form_submit', 'form_abandon')`;

export async function formsGuard(db: Pick<PgDriver, 'query'>): Promise<FormsGuardLine[]> {
  const left = await db.query<{ ws: string; site: string; starts: number; abandons: number; sent: number }>(
    `select w.id::text ws, w.name site, f.starts, f.abandons, f.sent
       from workspaces w cross join lateral (
         select count(*) filter (where e.event_key = 'form_start')::int starts,
                count(*) filter (where e.event_key = 'form_abandon')::int abandons,
                count(*) filter (where e.event_key = 'form_submit')::int sent
           from events_v2 e
          where e.workspace_id = w.id and ${WINDOW} and coalesce(e.properties->>'form_sig' in ${countedFormSigsSql('e.workspace_id')}, false)) f
      where f.starts >= $1 and (f.abandons > $2::numeric * f.starts or f.sent < $3::numeric * f.starts)
      order by 2`,
    [GUARD_MIN_STARTS, GUARD_LEFT_SHARE, GUARD_SENT_SHARE],
  );
  const unnamed = await db.query<{ ws: string; site: string; events: number }>(
    `select w.id::text ws, w.name site, f.events
       from workspaces w cross join lateral (
         select count(*)::int events
           from events_v2 e
           join form_purposes fp on fp.workspace_id = e.workspace_id and ${formHoldsSigSql('fp', "e.properties->>'form_sig'")} and fp.status = 'not_sorted'
          where e.workspace_id = w.id and ${WINDOW}
          group by fp.tag_sig having count(*) >= $1) f
      order by 2, 3 desc`,
    [GUARD_MIN_STARTS],
  );
  const out: FormsGuardLine[] = [];
  const n = (x: number) => x.toLocaleString('en-US');
  for (const r of left) {
    if (r.abandons > GUARD_LEFT_SHARE * r.starts) out.push({ workspaceId: r.ws, site: r.site, reason: 'left_unsent',
      text: `Forms on ${r.site} look miscounted: ${n(r.abandons)} of ${n(r.starts)} started forms were left unsent in 7 days.` });
    else out.push({ workspaceId: r.ws, site: r.site, reason: 'few_sent',
      text: `Forms on ${r.site} look miscounted: only ${n(r.sent)} of ${n(r.starts)} started forms were sent in 7 days.` });
  }
  for (const r of unnamed) out.push({ workspaceId: r.ws, site: r.site, reason: 'not_sorted',
    text: `Forms on ${r.site} look miscounted: a form we cannot name yet had ${r.events.toLocaleString('en-US')} events in 7 days. Name it in Page types.` });
  return out.sort((a, b) => a.site.localeCompare(b.site) || a.reason.localeCompare(b.reason));
}
