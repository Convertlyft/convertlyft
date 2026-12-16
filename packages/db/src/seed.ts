import { randomUUID } from 'node:crypto';
import type { PgDriver } from './driver';
import { hashSecretKey, newKey } from './keys';
import { SHOPIFY_ACCOUNT_SKIP } from './recording-paths';
import { DEFAULT_FUNNEL_NAME, DEFAULT_MAPPINGS, DEFAULT_STAGES } from './schema';
import { canonicalTimezone } from './workspace-timezone';

export interface CreatedWorkspace {
  workspace_id: string;
  funnel_id: string;
  public_key: string;
  /** The PLAINTEXT secret key — the only time it exists outside the caller's
   *  hands. The row stores its sha256 (CVL-25 / H3), so this value cannot be
   *  recovered afterwards; the rotation route is the way back. */
  secret_key: string;
}

/**
 * Create workspace + seeded funnel/stages/mappings in one transaction.
 * `siteUrl` (CVL-66 / S2, column from migration 0022) is captured by the
 * onboarding wizard and feeds S8's screenshot cron; absent stays NULL.
 */
export async function createWorkspace(
  db: PgDriver,
  name: string,
  siteUrl: string | null = null,
  /** D21 — the browser's IANA zone, already normalized. null = never captured,
   *  which is a different fact from any particular zone (migration 0129). */
  timezone: string | null = null,
  /** 0329 — 'shopify' for a workspace a Shopify install makes; NULL for every other door. */
  origin: 'shopify' | null = null,
): Promise<CreatedWorkspace> {
  return db.transaction((tx) => createWorkspaceIn(tx, name, siteUrl, timezone, origin));
}

/**
 * createWorkspace's inserts, inside a transaction the CALLER holds (CVL-462 row 19: a Shopify install
 * makes its workspace under its own per-shop lock). The pool driver refuses a nested transaction, so a
 * caller already in one must use this, never createWorkspace.
 */
export async function createWorkspaceIn(
  tx: PgDriver,
  name: string,
  siteUrl: string | null = null,
  timezone: string | null = null,
  origin: 'shopify' | null = null,
): Promise<CreatedWorkspace> {
  const createdAt = new Date().toISOString();
  const workspaceId = randomUUID();
  const funnelId = randomUUID();
  const publicKey = newKey('pk_');
  const secretKey = newKey('sk_');

  await tx.exec(
    // origin is named only when set, so every other door's insert is the same
    // statement as before 0329 and runs against a database 0329 has not reached.
    // Q102 (0558): a Shopify install starts with the customer account area skipped in recordings.
    origin
      ? 'INSERT INTO workspaces (id, name, public_key, secret_key, created_at, site_url, timezone, origin, tracker_config) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)'
      : 'INSERT INTO workspaces (id, name, public_key, secret_key, created_at, site_url, timezone) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    // The DIGEST is what the row holds; the plaintext leaves in the return.
    [workspaceId, name, publicKey, hashSecretKey(secretKey), createdAt, siteUrl, timezone,
      ...(origin ? [origin, JSON.stringify({ skip_paths: SHOPIFY_ACCOUNT_SKIP })] : [])],
  );
  // CVL-921 S9 (owner ruling 2026-11-15): a new site counts its report days in the zone sign-up captured, not UTC;
  // canonically spelled, as Settings stores it (K3). No zone captured: the column's default, UTC.
  const reportZone = canonicalTimezone(timezone);
  if (reportZone) await tx.exec('UPDATE workspaces SET report_timezone = $2 WHERE id = $1', [workspaceId, reportZone]);
  await tx.exec(
    'INSERT INTO funnels (id, workspace_id, name, created_at) VALUES ($1, $2, $3, $4)',
    [funnelId, workspaceId, DEFAULT_FUNNEL_NAME, createdAt],
  );
  const stageIdByKey = new Map<string, string>();
  for (const stage of DEFAULT_STAGES) {
    const stageId = randomUUID();
    stageIdByKey.set(stage.key, stageId);
    await tx.exec(
      'INSERT INTO stages (id, funnel_id, key, name, position) VALUES ($1, $2, $3, $4, $5)',
      [stageId, funnelId, stage.key, stage.name, stage.position],
    );
  }
  for (const mapping of DEFAULT_MAPPINGS) {
    await tx.exec(
      'INSERT INTO event_mappings (workspace_id, event_key, stage_id) VALUES ($1, $2, $3)',
      [workspaceId, mapping.event_key, stageIdByKey.get(mapping.stage_key)!],
    );
  }

  return {
    workspace_id: workspaceId,
    funnel_id: funnelId,
    public_key: publicKey,
    secret_key: secretKey,
  };
}

