/**
 * 2026-10-16: which project the stats pool dials, and the fail-closed rule keeping previews off
 * production. A copy of packages/db/src/prod-db-guard.ts for this directory's plain-.mjs modules
 * (vendored flat into staging/vendor/web, where that package cannot be reached); why it exists is
 * written there, and staging/tests/prod-db-guard.test.mjs holds every copy to one answer.
 */
export const PROD_SUPABASE_REF = 'xxxxxxxxxxxxxxxxxxxx';
const PROD_POOLER_HOST = 'aws-0-eu-central-1.pooler.supabase.com';

export function refuseProdDbOutsideProduction(target, env = process.env) {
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
export function poolerConnectionString(password, port, env = process.env) {
  const ref = env.SUPABASE_PROJECT_REF?.trim() || PROD_SUPABASE_REF;
  const host = env.SUPABASE_POOLER_HOST?.trim() || PROD_POOLER_HOST;
  if (!/^[a-z]{20}$/.test(ref)) throw new Error('[cvl-db] SUPABASE_PROJECT_REF is not a Supabase project ref');
  if (!/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(host)) throw new Error('[cvl-db] SUPABASE_POOLER_HOST is not a Supabase pooler host');
  const url = `postgresql://postgres.${ref}:${encodeURIComponent(password)}@${host}:${port}/postgres`;
  refuseProdDbOutsideProduction(url, env);
  return url;
}
