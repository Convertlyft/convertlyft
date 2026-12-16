import type { PgDriver } from '@convertlyft/db';

/**
 * CVL-1090: the admin's account suspension (0259) for one workspace — 'soft', 'lock', or null.
 * A join, not cvl_account_suspension(), as api-tokens.ts verifyApiToken does: every role that
 * reads workspaces and billing_accounts can ask without a function grant.
 */
export async function accountSuspension(driver: PgDriver, workspaceId: string): Promise<'soft' | 'lock' | null> {
  const [row] = await driver.query<{ kind: 'soft' | 'lock' | null }>(
    `SELECT a.suspend_kind AS kind FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id
      WHERE w.id = $1 AND a.suspended_at IS NOT NULL`,
    [workspaceId],
  );
  return row?.kind ?? null;
}
