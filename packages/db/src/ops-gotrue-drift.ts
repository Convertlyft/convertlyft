/**
 * CVL-864 (from CVL-704): GOTRUE DRIFT, read once a day by the ops alerter.
 *
 * CVL-704's reset-confirm rule (.archive/web/lib/account.ts) was proven against GoTrue GOTRUE_CHECKED_VERSION's source
 * (mail.go, verify.go). auth is Supabase-hosted, so Supabase can upgrade GoTrue without us. A different version is told
 * to the owner channel once per version.
 *
 * One GET of GoTrue's /health with the anon key: nothing that sends mail (Supabase's 30 emails an hour). The reset
 * link's life (mailer_otp_exp) needs the account-wide Management token, which stays out of the web host: cron-health's
 * "reset link life" step reads it (scripts/ci/otp-exp-check.mjs).
 */

/** The same as .archive/web/lib/account.ts's (held equal by ops-gotrue-drift-cvl864.test.ts). */
export const GOTRUE_CHECKED_VERSION = 'v2.199.0';

/**
 * The alert for this version (null: unreadable), or null when it is the checked one. The key is the observed version,
 * so each change alerts once. ponytail: a version that goes away and later comes back is not told again.
 */
export function gotrueDrift(version: string | null): { key: string; text: string } | null {
  if (version === GOTRUE_CHECKED_VERSION) return null;
  const v = version ?? 'unreadable';
  return {
    key: `gotrue_drift:${v}`,
    text: `GoTrue drift: auth reports version ${v}; CVL-704's password-reset confirm rule was checked against ${GOTRUE_CHECKED_VERSION}.`
      + ' Re-check mail.go and verify.go at this version before trusting reset links (CVL-704, CVL-864).',
  };
}

/** GoTrue's version, or null when it cannot be read. Never throws. */
export async function readGotrue(env: Record<string, string | undefined>, fetchImpl: typeof fetch): Promise<string | null> {
  const base = (env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  if (!base) return null;
  try {
    const res = await fetchImpl(`${base}/auth/v1/health`, {
      method: 'GET', headers: { apikey: (env.SUPABASE_ANON_KEY ?? '').trim() }, signal: AbortSignal.timeout(8_000),
    });
    const body = res.ok ? ((await res.json()) as { version?: unknown }) : null;
    return typeof body?.version === 'string' ? body.version : null;
  } catch {
    return null;
  }
}
