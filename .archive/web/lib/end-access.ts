import type { PgDriver } from '../../../packages/db/src/driver';

// Here, not in packages/db: the dashboard pools bundle packages/db, and cvl_dashboard (0211) is granted exactly the
// relations that code names. Only reset/confirm ends a person's access, and it runs as postgres (DATABASE_URL).

/**
 * CVL-1074: a password reset ends every live token the person made, in every workspace: personal keys, MCP OAuth
 * rows (0133 mints them here) and ask-step tokens alike. Returns how many it revoked; a user id that is no uuid owns
 * no row, so it revokes none.
 *
 * Grants come first (BL's F1 on #2770): an OAuth code the person consented to (120 s) or a device code they approved
 * (600 s) still mints a token when it is redeemed, so a grant made before the reset is spent here, and a code
 * redeemed in between is caught by the token revoke that follows. An expired code is refused at the token endpoint
 * and a denied device code answers access_denied at its next poll.
 */
export async function revokeAllAccessOf(db: PgDriver, userId: string): Promise<number> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) return 0;
  // A role that row security hides rows from updates none and says nothing (BL on #2770), and a count taken first is
  // just as blind. So the role must see past it on all three tables (owner, superuser or BYPASSRLS), or this throws
  // and the reset says it did not end everything.
  const seen = await db.query<{ all_rows: boolean }>(
    `SELECT bool_and(NOT c.relrowsecurity OR (c.relowner = r.oid AND NOT c.relforcerowsecurity) OR r.rolsuper OR r.rolbypassrls) AS all_rows
       FROM pg_class c CROSS JOIN pg_roles r
      WHERE r.rolname = current_user
        AND c.oid IN ('api_tokens'::regclass, 'oauth_authorization_codes'::regclass, 'device_codes'::regclass)`,
  );
  if (seen[0]?.all_rows !== true) throw new Error('revokeAllAccessOf: this role cannot see every row (row security)');
  await db.query(
    `UPDATE oauth_authorization_codes SET expires_at = now()
      WHERE user_id = $1 AND redeemed_at IS NULL AND expires_at > now()`,
    [userId],
  );
  await db.query(
    `UPDATE device_codes SET status = 'denied'
      WHERE approved_by = $1 AND status = 'approved' AND redeemed_at IS NULL AND expires_at > now()`,
    [userId],
  );
  const rows = await db.query<{ id: string }>(
    `UPDATE api_tokens SET revoked_at = now() WHERE created_by = $1 AND revoked_at IS NULL RETURNING id`,
    [userId],
  );
  return rows.length;
}
