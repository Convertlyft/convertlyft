import type { PgDriver } from './driver';
import { renderAuditReadyEmail } from './notice-email-templates';
import { siteLabel } from './site-label';
import type { RenderedEmail } from './w7-email';

/**
 * CVL-872 S4c (owner copy line 10, 2026-11-10): "Your site audit is ready", the template's first sender. A site that
 * claimed a free scan gets it once, when the claim's crawl ends: its first crawl, the one on the house (claim-scan,
 * apps/web/seo-actions-audit.mjs). Only a crawl that ended done in the last two days, so a run that failed says nothing
 * and the sites that claimed before this shipped are not mailed now. The tag step goes in only while nothing has
 * arrived from the site. Once per member: the sweep's ledger (lifecycle_email_log, kind audit_ready, 0582).
 */
export interface AuditReadySite {
  id: string;
  name: string;
  site_url: string | null;
  created_at: string;
  summary: { documents?: unknown; rowsStored?: unknown; rows?: unknown; score?: unknown } | null;
  tagless: boolean;
}

/** The crawler's overall, the head of its `display` and never recomputed (score-view.js), and only when all four parts
 *  are in it: a part-score is not the site's score, so the mail then says there is none. */
export function siteScore(score: unknown): number | null {
  const overall = (score as { overall?: { display?: unknown; pillarsInOverall?: unknown } } | null)?.overall;
  const n = Number(String(overall?.display ?? '').split(' — ')[0] || NaN); // no display is no score, never 0
  return Number(overall?.pillarsInOverall) >= 4 && Number.isInteger(n) ? n : null;
}

export async function sendAuditReadyNotices(ctx: {
  db: PgDriver;
  /** The sweep's now, ISO. */
  at: string;
  recipients: (ws: string) => Promise<Array<{ user_id: string; email: string }>>;
  /** The sweep's room link: `${origin}/app/#/<route>?ws=<id>`. */
  room: (route: string, ws: string) => string;
  notice: (ws: AuditReadySite, to: { user_id: string; email: string }, render: (unsub: string) => RenderedEmail) => Promise<void>;
}): Promise<void> {
  const sites = await ctx.db.query<AuditReadySite>(
    `SELECT w.id::text, w.name, w.site_url, w.created_at::text, a.summary,
            NOT EXISTS (SELECT 1 FROM events_v2 e WHERE e.workspace_id = w.id) AS tagless
       FROM seo_audit_runs a JOIN workspaces w ON w.id = a.workspace_id
      WHERE a.source = 'app' AND a.counts_against_quota = false AND a.status = 'done'
        AND a.finished_at > $1::timestamptz - interval '2 days'
        AND EXISTS (SELECT 1 FROM seo_audit_runs f WHERE f.workspace_id = w.id AND f.source = 'free-scan')
        AND NOT EXISTS (SELECT 1 FROM seo_audit_runs p WHERE p.workspace_id = w.id AND p.source = 'app' AND p.started_at < a.started_at)`,
    [ctx.at],
  );
  for (const ws of sites) {
    // The room's own counters: pages it read are the crawler's documents (audit-header.js).
    const pages = Number(ws.summary?.documents ?? ws.summary?.rowsStored ?? ws.summary?.rows ?? 0);
    for (const to of await ctx.recipients(ws.id)) {
      await ctx.notice(ws, to, (unsub) => renderAuditReadyEmail({
        workspaceName: siteLabel(ws),
        siteUrl: ws.site_url,
        auditUrl: `${ctx.room('seo', ws.id)}&area=site&view=findings`, // where a claim lands (pending-scan.js SCAN_LANDING)
        pagesCrawled: Number.isFinite(pages) ? pages : 0,
        onpageScore: siteScore(ws.summary?.score),
        installUrl: ws.tagless ? ctx.room('setup', ws.id) : null,
        unsubscribeUrl: unsub,
      }));
    }
  }
}
