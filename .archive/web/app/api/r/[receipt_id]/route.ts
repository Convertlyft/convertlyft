import { getDb, findReceiptMeta, getReceipt, isUuid } from '@convertlyft/db';
import { authenticateReader } from '../../../../lib/auth';
import type { ReadScope } from '../../../../lib/principal';

/**
 * GET /api/r/{receipt_id} — CVL-179 (the ticket's own shorthand writes
 * `/r/{receipt_id}`; this file lives under `app/api/`, the path every other
 * route.ts in this codebase uses, so the real path — and `receipt_url` in
 * every route that issues one — is `/api/r/{id}`). The scope required to
 * read a receipt is
 * PER ROW (whatever scopes its figures needed at write time), not a fixed
 * route constant, so metadata is read FIRST, then `authenticateReader` is
 * called with the receipt's own `scopes` — the same function every
 * `/api/reports/*` route reaches through `resolveReportScope`, so this
 * route gets the same audit row (CVL-174: a rejected read is "the more
 * interesting one") and the same durable quota ceiling (CVL-173) as every
 * other credentialed reader. An endpoint that accepts an arbitrary
 * client-supplied id is exactly the surface those two exist to cover —
 * calling `resolvePrincipal` bare here would have skipped both silently.
 *
 * A RECEIPT ID IS NOT AN EXISTENCE ORACLE AND NOT A BEARER CREDENTIAL.
 * Not-found, wrong-scope, cross-tenant and no-credential-at-all all answer
 * identically: 404. A 403 would confirm the id names a real row to anyone
 * who merely guessed it or found it in a log; nothing here ever reveals that
 * distinction. A 429 (over quota) is NOT masked — it is an honest signal
 * about the credential's own spend, orthogonal to whether the receipt
 * exists, and every other reader in this codebase surfaces it the same way.
 *
 * A FRESH Response.json(...) on every refusal, never a shared module-level
 * constant — a Response body is a stream, readable exactly once; a caller
 * that reads .json() on a reused instance a second time throws.
 */

function notFound(): Response {
  return Response.json({ error: 'receipt not found' }, { status: 404 });
}

export async function GET(req: Request, ctx: { params: Promise<{ receipt_id: string }> }): Promise<Response> {
  const { receipt_id: receiptId } = await ctx.params;
  if (!isUuid(receiptId)) return notFound();

  const db = await getDb();
  const driver = db.rawDriver();

  const meta = await findReceiptMeta(driver, receiptId);
  if (!meta || meta.scopes.length === 0) return notFound();

  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, meta.scopes as [ReadScope, ...ReadScope[]]);
  if (!auth.ok) {
    if (auth.status === 429) {
      // Over quota is a real, honest signal — never folded into the 404 mask.
      return Response.json(
        { error: auth.error, bucket: auth.bucket, limit: auth.limit },
        { status: 429, headers: { 'retry-after': String(auth.retryAfter) } },
      );
    }
    // No credential, wrong scope, revoked, expired — `authenticateReader`'s
    // own machine codes (401/403) never reach this response.
    return notFound();
  }
  // A credential that resolves to a DIFFERENT workspace than the receipt's own.
  if (auth.workspaceId !== meta.workspaceId) return notFound();

  const receipt = await getReceipt(driver, receiptId);
  if (!receipt) return notFound();

  return Response.json({
    receipt_id: receipt.id,
    operation: receipt.operation,
    query: receipt.query,
    figures: receipt.figures,
    created_at: receipt.created_at,
  });
}
