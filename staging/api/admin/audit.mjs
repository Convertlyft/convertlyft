import { adminRoute } from '../_lib/admin-guard.mjs';
import { allAudit, audit, listAudit } from '../_lib/admin-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/admin/audit?page=1&perPage=50 — tab 13, newest first.
 * GET /api/admin/audit?format=csv          — every row as CSV (the export is
 *   itself audited). Who / what / when / IP, as decisions doc §1.1 tab 13.
 */
export const CSV_COLUMNS = ['at', 'actor_email', 'actor_id', 'action', 'outcome', 'target_type', 'target_id', 'on_behalf_of', 'reason', 'ip', 'redacted_at'];

/** One CSV cell. Leading = + - @ (and tab/CR) are neutralised: the file opens in a spreadsheet. */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) lines.push(CSV_COLUMNS.map((c) => csvCell(r[c])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

function intParam(url, name, fallback, max) {
  const n = Number.parseInt(url.searchParams.get(name) ?? '', 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
}

export default adminRoute(async (req, res, { session, ip }) => {
  const url = new URL(req.url ?? '/', 'http://admin');
  if (url.searchParams.get('format') === 'csv') {
    const rows = await allAudit();
    await audit({
      actorId: session.actorId, actorEmail: session.email, action: 'admin.audit.export',
      after: { rows: rows.length }, ip, userAgent: req.headers?.['user-agent'] ?? null,
    });
    res.statusCode = 200;
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="convertlyft-admin-audit-${new Date().toISOString().slice(0, 10)}.csv"`);
    return res.end(toCsv(rows));
  }
  const perPage = intParam(url, 'perPage', 50, 200);
  const page = intParam(url, 'page', 1, 100000);
  const { rows, total } = await listAudit({ limit: perPage, offset: (page - 1) * perPage });
  return json(res, 200, { data: rows, total });
});
