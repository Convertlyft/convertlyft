import type { PgDriver } from './driver';
import { SHOP_IDENTITY_DOMAIN } from './digest-email-store';
import { firstEventAt, kpiTotals } from './reports';
import { createWorkspaceIn } from './seed';
import { attachBillingAccount } from './workspace-plan';

/**
 * A Shopify install → its Convertlyft workspace (Shopify epic, owner ruling
 * D6, 2026-10-15). One shop = one workspace, made the first time the app is
 * opened on the shop.
 *
 * WHO OWNS IT. The shop's email, when Convertlyft has never seen it: a user is
 * made from it and owns the workspace, so "Open full Convertlyft" can later
 * sign that person in by magic link. When the email ALREADY has an account the
 * workspace is NOT attached to it: Shopify tells us the shop's email, it does
 * not prove the person installing controls our account with that address. The
 * workspace goes to an internal identity for the shop instead
 * (`shopIdentityEmail`), and joining it to the real account is an explicit
 * link that needs a real convertlyft.example sign-in.
 *
 * That choice is made by the main app's shop-user door
 * (staging/api/internal/shopify/shop-user.mjs), which holds the GoTrue admin
 * key; the Shopify app only asks it for the owner's id (`ShopOwners`).
 *
 * Either way the owner is a user with no other workspace, so the workspace is
 * fresh and its owner claims the fresh billing account, which is then marked
 * billing_source = 'shopify'.
 */

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/** Who owns a newly installed shop: the D6 choice, made outside this process. */
export interface ShopOwners {
  ownerFor(shop: ShopDetails): Promise<string>;
}

export interface ShopDetails {
  shopDomain: string;
  shopGid: string;
  name: string;
  email: string;
  primaryDomain: string | null;
}

export interface InstalledShop {
  workspaceId: string;
  publicKey: string;
  ownerUserId: string;
  /** False on a reinstall that reused the shop's workspace. */
  created: boolean;
}

/** The internal owner of a shop whose email already belongs to an account. */
export function shopIdentityEmail(shopGid: string): string {
  const id = shopGid.split('/').pop()!.replace(/[^0-9a-z]/gi, '');
  return `shop-${id}@${SHOP_IDENTITY_DOMAIN}`;
}

/** A shop already installed (a reinstall): its workspace, ingest restarted. Null when not installed. */
async function reinstall(db: PgDriver, shopDomain: string): Promise<InstalledShop | null> {
  const [known] = await db.query<{ workspace_id: string; owner_user_id: string; public_key: string }>(
    `SELECT s.workspace_id, s.owner_user_id, w.public_key FROM shopify_shops s
       JOIN workspaces w ON w.id = s.workspace_id
      WHERE s.shop_domain = $1 AND s.redacted_at IS NULL`,
    [shopDomain],
  );
  if (known) {
    // 0337: lift the uninstall's ingest stop only while the switch still holds
    // the uninstall's own instant; an admin's suspension (0259) stays.
    await db.exec(
      `UPDATE workspaces w SET ingest_disabled_at = NULL FROM shopify_shops s
        WHERE s.shop_domain = $1 AND w.id = s.workspace_id AND w.ingest_disabled_at = s.uninstalled_at`,
      [shopDomain],
    );
    await db.exec('UPDATE shopify_shops SET uninstalled_at = NULL, installed_at = now() WHERE shop_domain = $1', [
      shopDomain,
    ]);
    return { workspaceId: known.workspace_id, publicKey: known.public_key, ownerUserId: known.owner_user_id, created: false };
  }
  return null;
}

export async function installShop(db: PgDriver, owners: ShopOwners, shop: ShopDetails): Promise<InstalledShop> {
  const shopDomain = shop.shopDomain.toLowerCase();
  if (!SHOP_DOMAIN.test(shopDomain)) throw new Error(`installShop: not a shop domain: ${shop.shopDomain}`);

  const again = await reinstall(db, shopDomain);
  if (again) return again;

  const ownerUserId = await owners.ownerFor(shop);

  // CVL-400 (DB-169): installs of ONE shop run one at a time. Two at once (a double load, a
  // [removed when published: a note that named a real site or a private business detail]
  // took the shop row and orphaned the first. Under the lock the shop row is read again.
  return db.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`shopify-install:${shopDomain}`]);
    const raced = await reinstall(tx, shopDomain);
    if (raced) return raced;

    // provisionWorkspace's steps, run as the app's database role (cvl_shopify,
    // 0329): the workspace is born origin 'shopify', and the shop row is written
    // straight after it, because the role may read or change only workspaces a
    // shop row names. startEarlyAccess's two writes are inlined WITHOUT its
    // first credit grant: the role has no ledger access, so a Shopify account's
    // first grant comes from the daily refill.
    const made = await createWorkspaceIn(tx, shop.name, shop.primaryDomain, null, 'shopify');
    // A failure below rolls the whole transaction back: no ownerless workspace is left behind.
    // A redacted row for the same domain is history; the fresh install replaces it.
    await tx.exec(
      `INSERT INTO shopify_shops (shop_domain, shop_gid, workspace_id, owner_user_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (shop_domain) DO UPDATE SET shop_gid = excluded.shop_gid, workspace_id = excluded.workspace_id,
         owner_user_id = excluded.owner_user_id, installed_at = now(), uninstalled_at = NULL, redacted_at = NULL`,
      [shopDomain, shop.shopGid, made.workspace_id, ownerUserId],
    );
    // A plain INSERT, not addMembership's ON CONFLICT: the workspace is seconds old, and ON CONFLICT
    // would make cvl_shopify pass workspace_members' read policies, which call auth.uid() (0329).
    await tx.exec(
      `INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES ($1, $2, 'owner', now())`,
      [made.workspace_id, ownerUserId],
    );
    // Inside a transaction a duplicate key aborts it, so attachBillingAccount's own retry (two first
    // sites of one owner at once) cannot run; a savepoint undoes just that attempt, then it goes again.
    await tx.exec('SAVEPOINT attach_billing');
    try {
      await attachBillingAccount(tx, made.workspace_id, ownerUserId);
    } catch (cause) {
      if (!['23505', '25P02'].includes(String((cause as { code?: string }).code))) throw cause;
      await tx.exec('ROLLBACK TO SAVEPOINT attach_billing');
      await attachBillingAccount(tx, made.workspace_id, ownerUserId);
    }
    await tx.exec('RELEASE SAVEPOINT attach_billing');
    await tx.exec('UPDATE workspaces SET replay_enabled = true, heatmap_enabled = true WHERE id = $1', [
      made.workspace_id,
    ]);
    await tx.exec(
      `UPDATE billing_accounts SET billing_source = 'shopify', plan = coalesce(plan, 'free')
        WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`,
      [made.workspace_id],
    );
    return { workspaceId: made.workspace_id, publicKey: made.public_key, ownerUserId, created: true };
  });
}

export interface ShopWorkspace {
  workspaceId: string;
  name: string;
  publicKey: string;
  siteUrl: string | null;
  /** First counted event (reports.firstEventAt); null until the tag sends. */
  firstEventAt: string | null;
}

/** The installed shop's workspace, for the app home. Null when not installed. */
export async function shopWorkspace(db: PgDriver, shopDomain: string): Promise<ShopWorkspace | null> {
  const [row] = await db.query<{ id: string; name: string; public_key: string; site_url: string | null }>(
    `SELECT w.id, w.name, w.public_key, w.site_url FROM shopify_shops s JOIN workspaces w ON w.id = s.workspace_id
      WHERE s.shop_domain = $1 AND s.redacted_at IS NULL`,
    [shopDomain.toLowerCase()],
  );
  if (!row) return null;
  return {
    workspaceId: row.id,
    name: row.name,
    publicKey: row.public_key,
    siteUrl: row.site_url,
    firstEventAt: await firstEventAt(db, row.id),
  };
}

/** CVL-781 (owner grill Q15, 7 Nov): a shop is asked for an App Store review once it has had the app this long. */
export const REVIEW_ASK_AFTER_DAYS = 7;

/**
 * CVL-781: the shop's one App Store review ask, claimed by the app home's first eligible load. True only for the load
 * that wrote review_requested_at (0568): installed at least REVIEW_ASK_AFTER_DAYS by the database's clock (a reinstall
 * starts the days again), still installed, and never asked. One UPDATE, so two loads at once cannot both ask. The
 * caller claims only when its own gates hold (a tracked visit, the theme embed on), so an early load never uses it up.
 */
export async function claimReviewAsk(db: PgDriver, shopDomain: string): Promise<boolean> {
  const rows = await db.query<{ claimed: number }>(
    `UPDATE shopify_shops SET review_requested_at = now()
      WHERE shop_domain = $1 AND redacted_at IS NULL AND uninstalled_at IS NULL AND review_requested_at IS NULL
        AND installed_at <= now() - make_interval(days => $2)
      RETURNING 1 AS claimed`,
    [shopDomain.toLowerCase(), REVIEW_ASK_AFTER_DAYS],
  );
  return rows.length === 1;
}

/**
 * app/uninstalled (0337): stamp the shop and stop its workspace's ingest with
 * the existing switch, both at the same instant so a reinstall can tell its own
 * stop from an admin's. Data stays until shop/redact. A shop we never installed
 * (Shopify retries) changes nothing.
 */
export async function markShopUninstalled(db: PgDriver, shopDomain: string): Promise<void> {
  await db.exec(
    `WITH stamped AS (
       UPDATE shopify_shops SET uninstalled_at = now()
        WHERE shop_domain = $1 AND redacted_at IS NULL AND uninstalled_at IS NULL
        RETURNING workspace_id, uninstalled_at)
     UPDATE workspaces w SET ingest_disabled_at = stamped.uninstalled_at
       FROM stamped WHERE w.id = stamped.workspace_id AND w.ingest_disabled_at IS NULL`,
    [shopDomain.toLowerCase()],
  );
}

export type ComplianceTopic = 'customers/data_request' | 'customers/redact' | 'shop/redact';

/**
 * A mandatory compliance webhook, queued for the processor that holds eraser
 * rights (0337). Idempotent on Shopify's webhook id (a retried delivery queues
 * nothing), and a no-op for a shop this app never installed. Returns the
 * queued id, or null when nothing was queued.
 */
export async function recordComplianceRequest(
  db: PgDriver,
  webhookId: string,
  shopDomain: string,
  topic: ComplianceTopic,
  payload: unknown,
): Promise<string | null> {
  const [row] = await db.query<{ id: string }>(
    `INSERT INTO shopify_compliance_requests (webhook_id, shop_domain, topic, payload)
     SELECT $1, $2, $3, $4 WHERE shopify_app.is_our_shop($2)
     ON CONFLICT (webhook_id) DO NOTHING RETURNING id`,
    [webhookId, shopDomain.toLowerCase(), topic, JSON.stringify(payload)],
  );
  return row?.id ?? null;
}

export interface ShopDataRequest {
  id: string;
  customerId: number | string | null;
  receivedAt: string;
  /** waiting: not processed yet; ready: the export can be downloaded; purged: past 30 days. */
  status: 'waiting' | 'ready' | 'purged';
}

/** A shop's customers/data_request requests, newest first, for the app home (0337). */
export async function shopDataRequests(db: PgDriver, shopDomain: string): Promise<ShopDataRequest[]> {
  const rows = await db.query<{ id: string; customer_id: number | string | null; received_at: string; completed_at: string | null; has: boolean }>(
    `SELECT id, coalesce(payload->'customer'->'id', payload->'customer_id') AS customer_id,
            to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS received_at,
            completed_at, result IS NOT NULL AS has
       FROM shopify_compliance_requests
      WHERE shop_domain = $1 AND topic = 'customers/data_request'
      ORDER BY received_at DESC LIMIT 50`,
    [shopDomain.toLowerCase()],
  );
  return rows.map((r) => ({
    id: r.id,
    customerId: r.customer_id,
    receivedAt: r.received_at,
    status: !r.completed_at ? 'waiting' : r.has ? 'ready' : 'purged',
  }));
}

/** One finished export, only for the shop it belongs to; null otherwise. */
export async function shopDataRequestExport(db: PgDriver, shopDomain: string, id: string): Promise<unknown | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db.query<{ result: unknown }>(
    `SELECT result FROM shopify_compliance_requests
      WHERE id = $1 AND shop_domain = $2 AND topic = 'customers/data_request' AND result IS NOT NULL`,
    [id, shopDomain.toLowerCase()],
  );
  return row?.result ?? null;
}

export interface ShopKpis {
  days: number;
  from: string;
  to: string;
  visitors: number;
  sessions: number;
  converted_sessions: number;
  errored_sessions: number;
  purchase_events: number;
}

const KPI_DAYS = 28;

/**
 * The app home's key metrics (T14, Built for Shopify): the last 28 days, read
 * by the dashboard's own KPI query (reports.kpiTotals) so the two never
 * disagree, and the purchase stage found the dashboard's way (the first
 * funnel's 'purchase' stage). Internal traffic excluded. Null when the shop is
 * not installed.
 */
export async function shopKpis(db: PgDriver, shopDomain: string, now: Date): Promise<ShopKpis | null> {
  const ws = await shopWorkspace(db, shopDomain);
  if (!ws) return null;
  const [stage] = await db.query<{ id: string }>(
    `SELECT s.id FROM stages s JOIN funnels f ON f.id = s.funnel_id
      WHERE f.workspace_id = $1 AND s.key = 'purchase' ORDER BY f.created_at LIMIT 1`,
    [ws.workspaceId],
  );
  const to = now.toISOString();
  const from = new Date(now.getTime() - KPI_DAYS * 86_400_000).toISOString();
  const t = await kpiTotals(db, ws.workspaceId, stage?.id ?? null, { from, to, includeInternal: false });
  return {
    days: KPI_DAYS,
    from,
    to,
    visitors: t.visitors,
    sessions: t.sessions,
    converted_sessions: t.converted_sessions,
    errored_sessions: t.errored_sessions,
    purchase_events: t.purchase_events,
  };
}
