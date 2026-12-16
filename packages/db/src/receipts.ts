import { randomUUID } from 'node:crypto';
import type { PgDriver } from './driver';
import type { ApiScope } from './api-tokens';

/**
 * CVL-179 — receipts. A tool or REST response's figures, stored once and
 * handed a URL, so an agent gives its human evidence instead of re-narrating
 * numbers. Figures only, never row-level analytics — the same "digest, never
 * the value" discipline `api-audit.ts` applies to arguments, applied here to
 * the response.
 */

const RECEIPT_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days. Named, not inlined at each call site.

export interface ReceiptInput {
  workspaceId: string;
  /** The scopes a reader must hold to see these figures — checked per row at
   *  read time, not a route-level constant. */
  scopes: readonly ApiScope[];
  operation: string;
  query: Record<string, unknown>;
  figures: Record<string, unknown>;
}

export interface ReceiptRow {
  id: string;
  workspace_id: string;
  scopes: ApiScope[];
  operation: string;
  query: Record<string, unknown>;
  figures: Record<string, unknown>;
  created_at: string;
  expires_at: string;
}

/**
 * NEVER THROWS INTO THE CALLER. Same fail-open reasoning as
 * `recordApiAudit` (api-audit.ts) and the quota counter: a receipt that can
 * fail the read it rides on turns an evidence trail into a product outage.
 * Returns the new receipt's id, or null on failure — logged, not silent.
 */
export async function writeReceipt(db: PgDriver, input: ReceiptInput): Promise<string | null> {
  const id = randomUUID();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + RECEIPT_TTL_SECONDS * 1000);
  try {
    await db.query(
      `INSERT INTO api_receipts (id, workspace_id, scopes, operation, query, figures, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        input.workspaceId,
        input.scopes,
        input.operation,
        JSON.stringify(input.query),
        JSON.stringify(input.figures),
        createdAt.toISOString(),
        expiresAt.toISOString(),
      ],
    );
    return id;
  } catch (error) {
    console.error(`[cvl-receipt] not recorded for ${input.operation}:`, error);
    return null;
  }
}

/** Just enough to decide the auth check — never the figures. Read BEFORE
 *  authenticating, since the required scope is per-row, not known in
 *  advance; safe because only metadata leaves this function, and the route
 *  never lets its presence alone distinguish a 404 from anything else. */
export async function findReceiptMeta(
  db: PgDriver,
  id: string,
): Promise<{ workspaceId: string; scopes: ApiScope[] } | null> {
  const rows = await db.query<{ workspace_id: string; scopes: ApiScope[] }>(
    `SELECT workspace_id, scopes FROM api_receipts WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  return row ? { workspaceId: row.workspace_id, scopes: row.scopes } : null;
}

/** The full row, returned only after the route has already confirmed the
 *  presenting credential may see it. */
export async function getReceipt(db: PgDriver, id: string): Promise<ReceiptRow | null> {
  const rows = await db.query<ReceiptRow>(`SELECT * FROM api_receipts WHERE id = $1`, [id]);
  return rows[0] ?? null;
}
