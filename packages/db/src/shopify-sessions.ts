import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { PgDriver } from './driver';

/**
 * The Shopify app's session store (`shopify_sessions`, 0329). A session holds
 * the shop's offline access and refresh tokens, so the row keeps AES-256-GCM
 * ciphertext only, under a key derived from the app's SHOPIFY_TOKEN_KEY
 * (protected customer data Level 1: encryption at rest). Same sealing shape as
 * the admin sessions (`staging/api/_lib/admin-gotrue.mjs`).
 *
 * The payload is whatever the app hands in (Shopify's own Session as a plain
 * object); this module does not know its fields.
 */

type Payload = Record<string, unknown>;

function keyFrom(secret: string): Buffer {
  if (secret.length < 32) throw new Error('shopify sessions: the token key must be 32+ characters');
  return createHash('sha256').update(secret).digest();
}

function seal(secret: string, payload: Payload): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(secret), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

function unseal(secret: string, sealed: string): Payload | null {
  const [v, iv, tag, body] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || !body) return null;
  // GCM checks only as many tag bytes as it is handed: anything but the full 16 is refused.
  const authTag = Buffer.from(tag, 'base64url');
  if (authTag.length !== 16) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyFrom(secret), Buffer.from(iv, 'base64url'), { authTagLength: 16 });
    decipher.setAuthTag(authTag);
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8'));
  } catch {
    return null;
  }
}

export async function storeShopSession(db: PgDriver, secret: string, id: string, shop: string, payload: Payload) {
  await db.exec(
    `INSERT INTO shopify_sessions (id, shop, sealed, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (id) DO UPDATE SET shop = excluded.shop, sealed = excluded.sealed, updated_at = now()`,
    [id, shop, seal(secret, payload)],
  );
}

export async function loadShopSession(db: PgDriver, secret: string, id: string): Promise<Payload | null> {
  const [row] = await db.query<{ sealed: string }>('SELECT sealed FROM shopify_sessions WHERE id = $1', [id]);
  return row ? unseal(secret, row.sealed) : null;
}

export async function sessionsForShop(db: PgDriver, secret: string, shop: string): Promise<Payload[]> {
  const rows = await db.query<{ sealed: string }>('SELECT sealed FROM shopify_sessions WHERE shop = $1', [shop]);
  return rows.map((r) => unseal(secret, r.sealed)).filter((p): p is Payload => p !== null);
}

export async function deleteShopSessions(db: PgDriver, ids: string[]) {
  await db.exec('DELETE FROM shopify_sessions WHERE id = ANY($1)', [ids]);
}
