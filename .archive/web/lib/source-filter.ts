import type { PgDriver } from '../../../packages/db/src/driver';

/**
 * MCP/API backlog 47 (2026-10-10): a `source` filter nothing in this workspace
 * carries is refused, with the values that ARE there.
 *
 * Measured: `source=paid` returned zero sessions while cvl_sessions_search
 * found two paid visits — `paid` is a CHANNEL, and `source` matches the visit's
 * utm_source. A filter that matches nothing reads exactly like a source that
 * sent nobody, so the zero was a wrong answer, not an empty one.
 */
const CHANNELS = ['direct', 'organic_search', 'organic_shopping', 'paid', 'social', 'email', 'referral', 'campaign', 'llm_referral', 'ai_referral'];
const LISTED = 50;

export type SourceCheck = { ok: true } | { ok: false; error: string; valid: string[] };

export async function checkSourceFilter(
  db: PgDriver, workspaceId: string, source: string | null, filter: 'source' | 'campaign' = 'source',
  within?: { from: string | null; to: string | null },
): Promise<SourceCheck> {
  if (source === null) return { ok: true };
  // CVL-524: a campaign filter nothing carried read as zeros too; the same check on utm_campaign. Review of #1683: a
  // [removed when published: a note that named a real site or a private business detail]
  // check reads the asked window only and lists the campaigns of that window. The window is on occurred_at, as the
  // reports count; received_at only prunes partitions, widened by ingest's clamp (occurred_at sits within
  // [received_at - 30 days, received_at + 5 minutes], ingest/route.ts), so a late-arriving event is still seen.
  const column = filter === 'source' ? 'utm_source' : 'utm_campaign';
  const bound = within !== undefined;
  const [seen] = await db.query<{ hit: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM events_v2 WHERE workspace_id = $1 AND LOWER(${column}) = $2${bound
      ? ` AND occurred_at >= COALESCE($3::timestamptz, '-infinity') AND occurred_at <= COALESCE($4::timestamptz, 'infinity')
          AND received_at >= COALESCE($3::timestamptz - interval '5 minutes', '-infinity')
          AND received_at <= COALESCE($4::timestamptz + interval '30 days', 'infinity')` : ''}) AS hit`,
    bound ? [workspaceId, source, within.from, within.to] : [workspaceId, source],
  );
  if (seen?.hit === true) return { ok: true };
  const rows = await db.query<{ s: string }>(
    `SELECT LOWER(entry_${column}) AS s FROM sessions
      WHERE workspace_id = $1 AND entry_${column} IS NOT NULL AND NOT is_internal${bound
      ? ` AND started_at >= COALESCE($2::timestamptz, '-infinity') AND started_at <= COALESCE($3::timestamptz, 'infinity')` : ''}
      GROUP BY 1 ORDER BY count(*) DESC, 1 ASC LIMIT ${LISTED}`,
    bound ? [workspaceId, within.from, within.to] : [workspaceId],
  );
  const valid = rows.map((r) => r.s);
  const channel = filter === 'source' && CHANNELS.includes(source)
    ? ` ${source} is a channel, not a source: cvl_sessions_search filters visits by channel, and cvl_sessions_summary splits them by it.`
    : '';
  const when = bound ? ' in this window' : '';
  const listed = valid.length === 0 ? `No visit here has carried a ${column}${when}${bound ? '' : ' yet'}.` : `The ${filter === 'source' ? 'sources' : 'campaigns'} this site's visits carried${when}: ${valid.join(', ')}.`;
  return {
    ok: false,
    error: `no visit in this workspace carried ${column} ${source}${when}, so this filter would count nothing.${channel} ${listed}`,
    valid,
  };
}
