// REPORTS MADE (SEO wave 5, unit C) — every share link the workspace has made,
// live, expired or revoked: open-seo's list of reports, read from what is
// already stored.
//
//   GET /seo/shares?ws=<id>&made=1[&before=<cursor>]
//     -> { reports: [...], next: <cursor> | null, canManage: boolean }
//
// WHAT RECORDS "A REPORT WAS MADE". A share link is the one report this room
// makes that leaves a row: `seo_report_shares` (0204) keeps it after a revoke
// (`revoked_at`) and after it expires (`expires_at`), so the row IS the record.
// The PDF is the report page printed by the owner's browser (report-page.js):
// nothing on our side sees it saved, so nothing lists it. Who made a link is
// not stored; only an owner can make one (seo-share.mjs), and the list does
// not guess further than that.
//
// ANY SEAT READS, ONLY THE OWNER HOLDS A LINK. A member may see what was
// shared, when, with which template and whether it still opens. A link's
// address is an access grant, so it travels only to the owner, and only for a
// link that still opens; revoking stays the owner's, through the existing
// POST /seo/shares {action:'revoke'} and its own gate.
//
// BOUNDED FOR MANY TENANTS. One workspace per read (`workspace_id` in the
// WHERE), at most REPORTS_MADE_PAGE rows, newest first, paged by a keyset
// cursor on (created_at, id) — microseconds kept, so links made in the same
// millisecond are neither skipped nor repeated. Index: 0234.

// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([0-9a-f-]{36})$/i;

/** Links per page: a screen's worth, never the whole history. */
export const REPORTS_MADE_PAGE = 25;

const MADE_SQL = `
  select s.id, s.token, s.run_id, s.created_at, s.expires_at, s.revoked_at, r.finished_at,
         s.password_hash is not null as password_protected, s.view_count, s.last_viewed_at,
         s.sections, t.name as template_name,
         case when s.revoked_at is not null then 'revoked'
              when s.expires_at <= now() then 'expired'
              else 'live' end as state,
         to_char(s.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_at
    from seo_report_shares s
    join seo_audit_runs r on r.id = s.run_id and r.workspace_id = s.workspace_id
    left join seo_report_templates t on t.id = s.template_id and t.workspace_id = s.workspace_id
   where s.workspace_id = $1
     and ($2::timestamptz is null or (s.created_at, s.id) < ($2::timestamptz, $3::uuid))
   order by s.created_at desc, s.id desc
   limit $4`;

const iso = (v) => (v instanceof Date ? v.toISOString() : v == null ? null : new Date(v).toISOString());

/** A cursor as { at, id }, null for the first page, or false when malformed. */
export function parseCursor(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const m = CURSOR_RE.exec(String(raw));
  return m && UUID_RE.test(m[2]) ? { at: m[1], id: m[2] } : false;
}

/** One row as the room reads it. `path` only for the owner, on a live link. */
function madeOf(row, canManage) {
  const out = {
    id: row.id,
    runId: row.run_id,
    state: row.state,
    createdAt: iso(row.created_at),
    expiresAt: iso(row.expires_at),
    revokedAt: iso(row.revoked_at),
    crawledAt: iso(row.finished_at),
    templateName: row.template_name ?? null,
    sections: Array.isArray(row.sections) ? row.sections : null,
    passwordProtected: row.password_protected === true,
    views: Number(row.view_count ?? 0),
    lastViewedAt: iso(row.last_viewed_at),
  };
  if (canManage && row.state === 'live') out.path = `/r/${row.token}`;
  return out;
}

/**
 * The list's GET, on a bare Node response. The caller has checked `ws` is a
 * uuid. deps: { pool, requireRole } — the server's own.
 */
export async function answerReportsMade({ pool, requireRole }, req, res, ws, before) {
  const json = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };
  // The gate first: a refusal says nothing about which links exist.
  const authz = await requireRole(req, ws, 'member');
  if (!authz.ok) return json(authz.status, { error: authz.error });
  const cursor = parseCursor(before);
  if (cursor === false) return json(400, { error: 'bad_cursor' });
  const { rows } = await pool.query(MADE_SQL, [ws, cursor?.at ?? null, cursor?.id ?? null, REPORTS_MADE_PAGE + 1]);
  const page = rows.slice(0, REPORTS_MADE_PAGE);
  const last = page.at(-1);
  const canManage = authz.role === 'owner';
  return json(200, {
    reports: page.map((row) => madeOf(row, canManage)),
    next: rows.length > REPORTS_MADE_PAGE && last ? `${last.cursor_at}|${last.id}` : null,
    canManage,
  });
}
