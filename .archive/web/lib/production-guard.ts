/**
 * CVL-25 / M2 — production can no longer silently run on dev-mode auth or
 * dev-mode signing.
 *
 * TWO FAILURES THAT LOOKED LIKE SUCCESS:
 *
 * 1. `getAuthProvider()` falls back to `localProvider` when SUPABASE_URL or
 *    SUPABASE_ANON_KEY is unset, with no warning. That local provider writes
 *    SCRYPT hashes into the real Supabase `auth.users` table, where GoTrue
 *    expects bcrypt — so every account created that way is locked out of the
 *    real login for good, while "forgot password" returns 200 and does
 *    nothing. Nothing anywhere says a word.
 *
 * 2. `session.ts`, `account.ts` and `unsubscribe-token.ts` each substitute a
 *    random per-boot `randomBytes(32)` when their secret is unset. That fails
 *    CLOSED — cookies simply stop verifying — but it hides the
 *    misconfiguration behind symptoms (random sign-outs, dead unsubscribe
 *    links) that read as bugs rather than as a missing variable.
 *
 * The shape of the fix is the one `scripts/digest-cron.ts:77` already uses for
 * DATABASE_URL: refuse to start, and name the variable. It throws at module
 * load so the failure arrives at deploy time, once, with the variable's name
 * in it — not later, per request, as somebody's locked-out account.
 *
 * WHEN IT APPLIES. `NODE_ENV === 'production'`, or DATABASE_URL being set at
 * all. The second test is the honest one: a process pointed at a real Postgres
 * is serving real tenants whatever it calls its environment, and a preview
 * deployment with prod's database is exactly where this silently mattered.
 * Dev and tests (pglite, no DATABASE_URL) keep the local fallbacks.
 */

/** The variables that must exist before this process may serve anyone. */
const REQUIRED: ReadonlyArray<{ name: string; because: string }> = [
  {
    name: 'SUPABASE_URL',
    because:
      'without it the LOCAL auth provider is used, which writes scrypt hashes into auth.users where GoTrue expects bcrypt — permanently locking out every account it creates',
  },
  {
    name: 'SUPABASE_ANON_KEY',
    because: 'same fallback as SUPABASE_URL — both are required to reach Supabase Auth',
  },
  {
    name: 'SUPABASE_SERVICE_ROLE_KEY',
    because:
      'signup creates accounts via the admin endpoint (CVL-133) — without it every signup fails at the last step, after the person already typed their invite',
  },
  {
    name: 'SUPABASE_JWT_SECRET',
    because:
      'without it the account cookie is verified against a random per-boot secret, so every session dies at the next restart and no instance agrees with any other',
  },
  {
    name: 'CONVERTLYFT_SESSION_SECRET',
    because:
      'signs the workspace cookie AND every digest unsubscribe link; a per-boot value means dead links in mail already sent',
  },
];

export interface GuardEnvironment {
  NODE_ENV?: string | undefined;
  DATABASE_URL?: string | undefined;
  NEXT_PHASE?: string | undefined;
  [key: string]: string | undefined;
}

/**
 * Is this process SERVING real tenants?
 *
 * `next build` runs with NODE_ENV=production and, on Vercel, with the whole
 * production environment including DATABASE_URL — and it imports every route
 * module to trace them. A guard that fired there would turn a missing variable
 * into a broken build rather than a refused boot, which moves the failure to
 * the wrong place and tempts the next person to delete the guard. The build
 * phase is therefore excluded explicitly, and only the build phase: a
 * production SERVER never carries NEXT_PHASE=phase-production-build.
 */
export function isProductionEnvironment(env: GuardEnvironment): boolean {
  if (env.NEXT_PHASE === 'phase-production-build') return false;
  return env.NODE_ENV === 'production' || Boolean(env.DATABASE_URL);
}

/** The variables that are required here and absent. Empty means fine. */
export function missingProductionEnv(env: GuardEnvironment): string[] {
  if (!isProductionEnvironment(env)) return [];
  return REQUIRED.filter(({ name }) => {
    const value = env[name];
    return value === undefined || value.trim().length === 0;
  }).map(({ name }) => name);
}

/** The message a deploy log should carry, naming each variable and why. */
export function productionGuardMessage(missing: readonly string[]): string {
  const lines = missing.map((name) => {
    const entry = REQUIRED.find((r) => r.name === name);
    return `  - ${name}: ${entry?.because ?? 'required in production'}`;
  });
  return [
    'convertlyft: refusing to start — this process is serving real data with development-mode auth or signing.',
    ...lines,
    'Set them, or unset DATABASE_URL to run against local pglite.',
  ].join('\n');
}

/**
 * Throw if this process is production-shaped and misconfigured. Called at
 * module load from the auth provider seam, so the refusal happens once, at
 * startup, rather than per request.
 */
export function assertProductionEnv(env: GuardEnvironment = process.env): void {
  const missing = missingProductionEnv(env);
  if (missing.length > 0) throw new Error(productionGuardMessage(missing));
}
