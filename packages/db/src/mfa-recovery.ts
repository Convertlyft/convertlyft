import { createHash, randomBytes } from 'node:crypto';
import type { PgDriver } from './driver';

/**
 * H7 (SPEED-SCALE-BUILD): recovery codes for customer two-step sign-in (0296).
 * Kept apart from the gate (mfa.ts) on purpose: only the staging auth function
 * (api/auth/mfa.mjs) issues or spends them, so the connect server, which reads
 * the gate, never names this table (0211's grant test holds it to that).
 */
const CODE_COUNT = 10;

function hashCode(code: string): string {
  return createHash('sha256').update(code.replace(/[\s-]/g, '').toLowerCase()).digest('hex');
}

/** Ten fresh codes like `k7m2-9xq4`; replaces any the person had. Returns the plain codes, once. */
export async function issueRecoveryCodes(db: Pick<PgDriver, 'query' | 'exec'>, userId: string): Promise<string[]> {
  const codes = Array.from({ length: CODE_COUNT }, () => {
    const raw = randomBytes(5).toString('hex'); // 10 hex chars, 40 bits each
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
  await db.exec('delete from mfa_recovery_codes where user_id = $1', [userId]);
  await db.exec(
    `insert into mfa_recovery_codes (user_id, code_hash) select $1, h from unnest($2::text[]) as h`,
    [userId, codes.map(hashCode)],
  );
  return codes;
}

/** Spend one code: true once per code, false for a wrong or spent one. */
export async function spendRecoveryCode(db: Pick<PgDriver, 'query'>, userId: string, code: string): Promise<boolean> {
  const rows = await db.query<{ id: number }>(
    `update mfa_recovery_codes set used_at = now()
      where user_id = $1 and code_hash = $2 and used_at is null
      returning id`,
    [userId, hashCode(code)],
  );
  return rows.length > 0;
}

/** How many unspent codes the person has left. */
export async function recoveryCodesLeft(db: Pick<PgDriver, 'query'>, userId: string): Promise<number> {
  const rows = await db.query<{ n: number | string }>(
    'select count(*)::int as n from mfa_recovery_codes where user_id = $1 and used_at is null',
    [userId],
  );
  return Number(rows[0]?.n ?? 0);
}
