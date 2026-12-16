/**
 * THE PRICE BOOK AT THE CUSTOMER'S DOOR (admin module A4; decisions R7 A+D).
 *
 * Checkout, the plan change, the Billing read and the webhook all price an
 * account at its PINNED, published price book version. These helpers are the
 * one place that pin is read and moved on the connect-server side.
 */
import type { PgDriver } from './connections-store.ts';
import type { PriceBook, Purchase } from './stripe-client.ts';
import {
  loadPublishedVersion,
  versionAmountCents,
  workspacePriceVersion,
  type PriceVersion,
} from '../../../packages/db/src/price-book.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The workspace's account's pinned, published version, or null. */
export async function pinnedBook(store: PgDriver, ws: string): Promise<PriceVersion | null> {
  const pinned = await workspacePriceVersion(store, ws);
  return pinned?.version == null ? null : loadPublishedVersion(store, pinned.version);
}

/**
 * THE PRICE THE ROOM SHOWED IS THE PRICE THE SESSION CHARGES (R7 D). The room
 * sends the version it rendered; a room left open across a publish that moved
 * the account is refused with the version now in force, so it re-reads before
 * anyone is charged a figure they did not see. A version with no row for the
 * purchase is refused too, never priced from somewhere else.
 */
export async function checkoutBook(
  store: PgDriver,
  ws: string,
  shown: unknown,
  purchase: Purchase,
): Promise<{ ok: true; book: PriceVersion } | { ok: false; status: number; body: Record<string, unknown> }> {
  const pinned = await workspacePriceVersion(store, ws);
  if (pinned === null || pinned.version === null || shown !== pinned.version) {
    return { ok: false, status: 409, body: { error: 'price_changed', price_version: pinned?.version ?? null } };
  }
  const book = await loadPublishedVersion(store, pinned.version);
  if (book === null || versionAmountCents(book, purchase) === null) {
    return { ok: false, status: 409, body: { error: 'not_in_price_book' } };
  }
  return { ok: true, book };
}

/**
 * The version a session or subscription is priced at (R7 A). A named
 * `cvl_price_version` must be a PUBLISHED version or the event is refused —
 * never priced against something else. One that names none (created before
 * price books) is priced at the account's pinned version.
 */
export async function bookFor(
  store: PgDriver,
  metadata: Record<string, unknown>,
): Promise<{ ok: true; book: PriceBook | null } | { ok: false; reason: string }> {
  const named = metadata.cvl_price_version;
  if (named !== undefined) {
    const v = typeof named === 'string' && /^\d{1,9}$/.test(named) ? Number(named) : Number.NaN;
    const book = Number.isInteger(v) ? await loadPublishedVersion(store, v) : null;
    return book === null ? { ok: false, reason: 'the event names a price version we do not publish' } : { ok: true, book };
  }
  const ws = metadata.workspace_id;
  if (typeof ws !== 'string' || !UUID_RE.test(ws)) return { ok: true, book: null };
  return { ok: true, book: await pinnedBook(store, ws) };
}

/** The pin follows what Stripe has just been paid at, inside the caller's transaction. */
export async function pinVersion(tx: Pick<PgDriver, 'exec'>, workspaceId: string, book: PriceBook | null): Promise<void> {
  if (book === null) return;
  await tx.exec(
    'UPDATE billing_accounts SET price_book_version = $1 WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $2)',
    [book.version, workspaceId]);
}
