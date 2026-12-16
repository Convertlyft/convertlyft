/**
 * Which Supabase project a pooler connection dials, and the fail-closed rule that keeps every
 * non-production deployment off the production one.
 *
 * WHY (2026-10-16). The `convertlyft-staging` Vercel project carried the production database
 * password, and every staging pool hard-coded the production pooler user, so any preview
 * deployment read and wrote production as `postgres`. Staging now has its own project; this file
 * is what stops a mis-set variable from quietly pointing a preview back at production.
 *
 *  - The project and pooler host come from SUPABASE_PROJECT_REF / SUPABASE_POOLER_HOST. With
 *    neither set the string is EXACTLY the production one every pool always built, so production
 *    (which sets neither) is unchanged.
 *  - A Vercel deployment whose VERCEL_ENV is set and is not `production` (preview, development)
 *    refuses any target naming the production project, before a socket is opened. Railway, local
 *    dev and tests carry no VERCEL_ENV and are not affected.
 *
 * Three copies: `staging/api/_lib/db.mjs` and `apps/web/prod-db-guard.mjs` (plain-.mjs modules
 * deployed where this package cannot be reached) and `apps/connect-server/lib/config.ts`
 * (type-checked by workspaces that reject the `.ts` import spelling that service's Node runtime
 * needs). `staging/tests/prod-db-guard.test.mjs` holds all four to the same answers.
 */
export const PROD_SUPABASE_REF = 'xxxxxxxxxxxxxxxxxxxx';
export const PROD_POOLER_HOST = 'aws-0-eu-central-1.pooler.supabase.com';

type Env = Record<string, string | undefined>;

export function refuseProdDbOutsideProduction(target: string | null | undefined, env: Env = process.env): void {
  const tier = env.VERCEL_ENV;
  if (!tier || tier === 'production') return;
  if (String(target ?? '').includes(PROD_SUPABASE_REF)) {
    throw new Error(
      `[cvl-db] refusing to connect: this is a ${tier} deployment and its database target is the PRODUCTION ` +
        `Supabase project (${PROD_SUPABASE_REF}). Set SUPABASE_PROJECT_REF / SUPABASE_POOLER_HOST / DATABASE_URL ` +
        'to the staging project.',
    );
  }
}

/** The `postgres` pooler-user connection string for the configured project (production when unset). */
export function poolerConnectionString(password: string, port: string | number, env: Env = process.env): string {
  const ref = env.SUPABASE_PROJECT_REF?.trim() || PROD_SUPABASE_REF;
  const host = env.SUPABASE_POOLER_HOST?.trim() || PROD_POOLER_HOST;
  if (!/^[a-z]{20}$/.test(ref)) throw new Error('[cvl-db] SUPABASE_PROJECT_REF is not a Supabase project ref');
  if (!/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(host)) throw new Error('[cvl-db] SUPABASE_POOLER_HOST is not a Supabase pooler host');
  const url = `postgresql://postgres.${ref}:${encodeURIComponent(password)}@${host}:${port}/postgres`;
  refuseProdDbOutsideProduction(url, env);
  return url;
}
