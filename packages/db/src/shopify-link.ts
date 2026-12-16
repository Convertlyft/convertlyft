import { createHash, randomBytes } from 'node:crypto';
import type { PgDriver } from './driver';
import { SHOP_IDENTITY_DOMAIN } from './digest-email-store';
import { shopWorkspace } from './shopify-install';

/**
 * "Open full Convertlyft" (Shopify epic T15, owner ruling D6). The embedded
 * app, where a Shopify session proves the person controls the shop, mints a
 * one-time token for the shop's workspace. On convertlyft.example the person signs
 * in as themselves and spends it, which makes them an owner of that workspace.
 * That is how a shop whose email already had a Convertlyft account is joined
 * to it: never automatically, only by this proof.
 *
 * Single use, LINK_TTL_MINUTES long, and only its sha256 is stored
 * (shopify_link_tokens, 0365), so a database read cannot replay one.
 */

export const LINK_TTL_MINUTES = 10;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** Minted by the app (cvl_shopify). Throws for a shop that is not installed. */
export async function createShopLinkToken(db: PgDriver, shopDomain: string): Promise<string> {
  const ws = await shopWorkspace(db, shopDomain);
  if (!ws) throw new Error(`shop link: ${shopDomain} is not installed`);
  const token = randomBytes(32).toString('base64url');
  await db.exec(
    `INSERT INTO shopify_link_tokens (token_hash, shop_domain, workspace_id, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(mins => $4))`,
    [hash(token), shopDomain.toLowerCase(), ws.workspaceId, LINK_TTL_MINUTES],
  );
  return token;
}

/** `owned`: a real person owns the workspace already (CVL-462 DB-179): the link does not take it; they invite staff.
 *  `folded`: the person's own empty web workspace for this store was folded into the shop's (CVL-964 S1). */
export type ClaimResult = { ok: true; workspaceId: string; folded?: true } | { ok: false; reason: 'used_or_expired' | 'owned' };

/** A site address as a bare host: lower case, no scheme, no "www.", no path. Null when there is none. */
export function siteHost(url: string | null | undefined): string | null {
  const raw = String(url ?? '').trim().toLowerCase();
  if (!raw) return null;
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

/**
 * CVL-964 S1 (owner, 17 Nov, Q1 = B/B1, mechanism A): a person who signed up on the web, gave a Shopify store's
 * [removed when published: a note that named a real site or a private business detail]
 * they spend the shop link (both sides proven here: Shopify proved the shop, the sign-in proved the account), their
 * web workspace is folded into the shop's, but only when it is EMPTY and CHEAP to drop:
 *   - they own it, it was not made by the Shopify app, and its address is the store's (its own domain or .myshopify.com);
 *   - nothing has ever arrived at it (no events);
 *   - its billing account holds no other workspace and no Stripe subscription (B1: the web trial ends; Shopify bills);
 *   - nobody else is on it and it holds nothing the person would miss (KEPT_DATA below, other members, a second funnel):
 *     the delete cascades through all of it, so "empty" means untouched since sign-up, not only "no events".
 * Exactly one such workspace, or none is folded. What moves: its SEO markets (the country and any keywords), when
 * the shop's workspace has none. Its site audit does not move (it spans several tables); the shop's runs its own.
 */
/**
 * Tables whose rows mean the web workspace is in use even with no events (Bugs Lead on #2627): invites and AI or API
 * tokens, connections and what they imported (Search Console), keywords saved or researched (paid), alert rules,
 * AI-mention checks and the keyword-to-page map (paid; owner, 18 Nov). Any
 * row in any of them keeps the workspace. Exported for the test that proves each one alone refuses the fold.
 */
export const KEPT_DATA = [
  'invites', 'api_tokens', 'connections', 'gsc_page_day', 'seo_gsc_query_day',
  'seo_saved_keywords', 'seo_keyword_research', 'seo_keyword_discoveries', 'alert_rules',
  'seo_ai_mention_pulls', 'seo_keyword_page_map',
] as const;

async function emptyWebTwin(tx: PgDriver, userId: string, shopWorkspaceId: string): Promise<string | null> {
  const [shop] = await tx.query<{ site_url: string | null; shop_domain: string }>(
    `SELECT w.site_url, s.shop_domain FROM workspaces w JOIN shopify_shops s ON s.workspace_id = w.id WHERE w.id = $1`,
    [shopWorkspaceId],
  );
  if (!shop) return null;
  const hosts = new Set([siteHost(shop.site_url), siteHost(shop.shop_domain)].filter(Boolean));
  const candidates = await tx.query<{ id: string; site_url: string | null }>(
    `SELECT w.id::text AS id, w.site_url FROM workspaces w
       JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = $1 AND m.role = 'owner'
       LEFT JOIN billing_accounts b ON b.id = w.billing_account_id
      WHERE w.id <> $2 AND w.origin IS DISTINCT FROM 'shopify'
        AND NOT EXISTS (SELECT 1 FROM shopify_shops s WHERE s.workspace_id = w.id)
        AND NOT EXISTS (SELECT 1 FROM events_v2 e WHERE e.workspace_id = w.id)
        AND NOT EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = w.id AND o.user_id IS DISTINCT FROM $1)
        AND (SELECT count(*) FROM funnels f WHERE f.workspace_id = w.id) <= 1
        ${KEPT_DATA.map((t) => `AND NOT EXISTS (SELECT 1 FROM ${t} k WHERE k.workspace_id = w.id)`).join('\n        ')}
        AND b.stripe_subscription_id IS NULL AND w.stripe_subscription_id IS NULL
        AND (w.billing_account_id IS NULL
             OR NOT EXISTS (SELECT 1 FROM workspaces o WHERE o.billing_account_id = w.billing_account_id AND o.id <> w.id))`,
    [userId, shopWorkspaceId],
  );
  const twins = candidates.filter((c) => hosts.has(siteHost(c.site_url)));
  return twins.length === 1 ? twins[0]!.id : null;
}

/** The DB-179 exception: the shop's workspace is under a day old and its owner (made at install) has never signed in. */
async function freshUnclaimedShop(tx: PgDriver, shopWorkspaceId: string, holderId: string): Promise<boolean> {
  const [r] = await tx.query<{ fresh: boolean }>(
    `SELECT (w.created_at > now() - interval '1 day') AND u.last_sign_in_at IS NULL AS fresh
       FROM workspaces w, auth.users u WHERE w.id = $1 AND u.id = $2`,
    [shopWorkspaceId, holderId],
  );
  return r?.fresh === true;
}

/** One admin_audit row per claim (0253, append-only): ids only, never an address (gdpr.ts writeAudit's rule). */
async function auditClaim(db: Pick<PgDriver, 'exec'>, actor: string, workspaceId: string, outcome: 'ok' | 'refused', before: string | null, after: string | null, reason: string): Promise<void> {
  await db.exec(
    `INSERT INTO admin_audit (actor_id, action, target_type, target_id, before, after, reason, outcome, user_agent)
     VALUES ($1, 'shop_link.claim', 'workspace', $2, $3::jsonb, $4::jsonb, $5, $6, 'packages/db shopify-link')`,
    [actor, workspaceId, JSON.stringify({ owner: before }), JSON.stringify({ owner: after }), reason, outcome],
  );
}

/**
 * Spent on convertlyft.example by a signed-in person. The token is marked used in
 * the same statement that checks it, so two tabs cannot both spend it.
 */
export async function claimShopLink(db: PgDriver, token: string, userId: string): Promise<ClaimResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx.query<{ workspace_id: string }>(
      `UPDATE shopify_link_tokens SET used_at = now(), used_by = $2
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
        RETURNING workspace_id`,
      [hash(token), userId],
    );
    if (!row) return { ok: false, reason: 'used_or_expired' } as const;
    // CVL-462 DB-179 (owner, 7 Nov, option a): the link never takes a workspace from a real person. Only the shop's
    // internal identity (shopIdentityEmail, @SHOP_IDENTITY_DOMAIN: the shop's email had an account already, D6) gives
    // way. Any other owner keeps it and invites staff instead; the link is spent either way. Both are audited.
    const owners = await tx.query<{ user_id: string; email: string | null }>(
      `SELECT m.user_id::text AS user_id, u.email FROM workspace_members m LEFT JOIN auth.users u ON u.id = m.user_id
        WHERE m.workspace_id = $1 AND m.role = 'owner' AND m.user_id IS NOT NULL`,
      [row.workspace_id],
    );
    const held = owners.find((o) => o.user_id !== userId && !(o.email ?? '').toLowerCase().endsWith(`@${SHOP_IDENTITY_DOMAIN}`));
    const twin = await emptyWebTwin(tx, userId, row.workspace_id);
    // CVL-964 S1: the one exception to DB-179. The "real person" here is the user the install made from the shop's
    // email minutes ago, who has never signed in; the person spending the link has proved the shop AND brings that
    // store's empty web workspace. Anything older, or an owner who has signed in, keeps the old rule.
    if (held && !(twin && (await freshUnclaimedShop(tx, row.workspace_id, held.user_id)))) {
      await auditClaim(tx, userId, row.workspace_id, 'refused', held.user_id, held.user_id, 'a real person owns the workspace; the shop link takes it only from the shop\'s internal identity');
      return { ok: false, reason: 'owned' } as const;
    }
    // One owner per workspace (workspace_members_one_owner): the person who proved the shop takes
    // it, and whoever held it (the shop's own user, or its internal identity) stays on as admin.
    // The billing account does not move: it is the shop's, billed by Shopify.
    await tx.exec(
      `UPDATE workspace_members SET role = 'admin' WHERE workspace_id = $1 AND role = 'owner' AND user_id IS DISTINCT FROM $2`,
      [row.workspace_id, userId],
    );
    await tx.exec(
      `INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES ($1, $2, 'owner', now())
       ON CONFLICT (workspace_id, user_id) WHERE user_id IS NOT NULL DO UPDATE SET role = 'owner'`,
      [row.workspace_id, userId],
    );
    await auditClaim(tx, userId, row.workspace_id, 'ok', owners[0]?.user_id ?? null, userId, held ? 'shop link spent; the shop\'s unused install owner gave way (CVL-964)' : 'shop link spent');
    if (!twin) return { ok: true, workspaceId: row.workspace_id } as const;
    await tx.exec(
      `UPDATE seo_rank_targets SET workspace_id = $2, updated_at = now()
        WHERE workspace_id = $1 AND NOT EXISTS (SELECT 1 FROM seo_rank_targets WHERE workspace_id = $2)`,
      [twin, row.workspace_id],
    );
    // `on delete cascade` carries its members, settings and audit rows with it; it has no events by the rule above.
    // ponytail: 17 child tables have no index leading on workspace_id, so the cascade seq-scans each. All were under
    // 2,000 rows on prod on 17 Nov (booked read; the largest ask_steps, 17.5 MB). Index them if one grows.
    await tx.exec('DELETE FROM workspaces WHERE id = $1', [twin]);
    await tx.exec(
      `INSERT INTO admin_audit (actor_id, action, target_type, target_id, before, after, reason, outcome, user_agent)
       VALUES ($1, 'shop_link.fold', 'workspace', $2, $3::jsonb, $4::jsonb, $5, 'ok', 'packages/db shopify-link')`,
      [userId, twin, JSON.stringify({ workspace: twin }), JSON.stringify({ workspace: row.workspace_id }), 'the person\'s empty web workspace for this store folded into the shop\'s (CVL-964)'],
    );
    return { ok: true, workspaceId: row.workspace_id, folded: true } as const;
  });
}
