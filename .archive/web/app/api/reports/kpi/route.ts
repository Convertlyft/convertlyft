import { getDb, writeReceipt } from '@convertlyft/db';
import { KpiWindowTooLarge, composeKpi } from '../../../../lib/composers/kpi';
import { kpiReceiptFigures } from '../../../../lib/mcp/kpi-receipt';
import { archivedResponse, resolveReportScope } from '../../../../lib/report-scope';
import type { ReadScope } from '../../../../lib/principal';

const KPI_SCOPES = ['sessions:read', 'reports:read'] as const satisfies readonly ReadScope[];

/**
 * GET /api/reports/kpi — the adaptive KPI header (CVL-67 / S4).
 *
 * The formulas and their reasons moved to `lib/composers/kpi.ts` in CVL-181,
 * unchanged. What is left here is what is genuinely HTTP: resolving the
 * credential and the window from a URL, naming the operation on the receipt,
 * and turning the report into a body. The MCP door does all three differently
 * and reads the identical figures, which is the point — one implementation of
 * every number, and `361-composer-parity` fails if the two ever disagree.
 *
 * Auth: the reader model (secret_key OR an account that is a member of the
 * session workspace) — member -> 200, cross-tenant -> 403.
 */
export async function GET(req: Request): Promise<Response> {
  const resolved = await resolveReportScope(req, KPI_SCOPES);
  if (!resolved.ok) return resolved.response;
  const { scope } = resolved;
  const db = await getDb();

  let report: Awaited<ReturnType<typeof composeKpi>>;
  try {
    report = await composeKpi(db, scope);
  } catch (err) {
    // CVL-388 S6-1: too big to count in time is the caller's window to change — a 400 with the way out, never a 500.
    if (err instanceof KpiWindowTooLarge) return Response.json({ error: err.message, code: err.code }, { status: 400 });
    // CVL-582 S17c GATE 8: a read over an archived month (the range or its comparison window) is the scope's 400.
    return archivedResponse(err);
  }

  // CVL-179. Figures only — never the row-level totals a receipt reader
  // could otherwise mine for more than this response already shows. A write
  // failure never fails the read: writeReceipt fails open, and receipt_id is
  // simply absent from the body below rather than a placeholder or a hint.
  const receiptId = await writeReceipt(db.rawDriver(), {
    workspaceId: scope.workspaceId,
    scopes: KPI_SCOPES,
    operation: 'GET /api/reports/kpi',
    query: { window: report.window, filters: scope.filters },
    // CVL-596: the same figures as cvl_kpi's receipt, Home's tiles included.
    figures: kpiReceiptFigures(report),
  });

  return Response.json({
    ...report,
    ...(receiptId ? { receipt_id: receiptId, receipt_url: `/api/r/${receiptId}` } : {}),
  });
}
