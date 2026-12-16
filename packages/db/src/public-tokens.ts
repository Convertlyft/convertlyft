import { randomBytes, randomUUID } from 'node:crypto';
import type { PgDriver } from './driver';

/**
 * Public funnel tokens (S10): unguessable (`cvl_pub_` + 32 hex chars),
 * revocable, one active per funnel — creating a new one rotates (revokes)
 * the old. The token IS the credential for the public aggregate endpoint.
 */

export interface PublicTokenRow {
  id: string;
  funnel_id: string;
  token: string;
  created_at: string;
  revoked_at: string | null;
}

export async function createOrRotatePublicToken(
  db: PgDriver,
  funnelId: string,
): Promise<PublicTokenRow> {
  const now = new Date().toISOString();
  const row: PublicTokenRow = {
    id: randomUUID(),
    funnel_id: funnelId,
    token: 'cvl_pub_' + randomBytes(16).toString('hex'),
    created_at: now,
    revoked_at: null,
  };
  await db.transaction(async (tx) => {
    await tx.exec(
      'UPDATE funnel_public_tokens SET revoked_at = $1 WHERE funnel_id = $2 AND revoked_at IS NULL',
      [now, funnelId],
    );
    await tx.exec(
      'INSERT INTO funnel_public_tokens (id, funnel_id, token, created_at) VALUES ($1, $2, $3, $4)',
      [row.id, row.funnel_id, row.token, row.created_at],
    );
  });
  return row;
}

/** Revoke the active token for a funnel. Returns true if one was active. */
export async function revokePublicToken(db: PgDriver, funnelId: string): Promise<boolean> {
  const now = new Date().toISOString();
  const rows = await db.query<{ id: string }>(
    'UPDATE funnel_public_tokens SET revoked_at = $1 WHERE funnel_id = $2 AND revoked_at IS NULL RETURNING id',
    [now, funnelId],
  );
  return rows.length > 0;
}

/** Resolve an active token to its funnel; unknown or revoked -> null. */
export async function findActivePublicToken(
  db: PgDriver,
  token: string,
): Promise<{ funnelId: string } | null> {
  const rows = await db.query<{ funnelId: string }>(
    'SELECT funnel_id AS "funnelId" FROM funnel_public_tokens WHERE token = $1 AND revoked_at IS NULL',
    [token],
  );
  return rows[0] ?? null;
}

/** The funnel's currently active token, for the dashboard share section. */
export async function getActivePublicToken(
  db: PgDriver,
  funnelId: string,
): Promise<PublicTokenRow | null> {
  const rows = await db.query<PublicTokenRow>(
    'SELECT * FROM funnel_public_tokens WHERE funnel_id = $1 AND revoked_at IS NULL',
    [funnelId],
  );
  return rows[0] ?? null;
}
