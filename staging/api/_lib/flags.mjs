/**
 * CVL-444 S2: the runtime flag reader (packages/db/src/runtime-flags.ts, S51) for the doors that run a
 * vendored plain-ESM module (apps/web/seo-server.mjs, seo-flow-cron.mjs), which cannot import it themselves.
 * Vendored in a deploy, read from packages/db in the repo. A reader that cannot load reads every flag OFF.
 */
let lib = null;
async function load() {
  if (!lib) {
    try {
      lib = await import('../../vendor/db/runtime-flags.mjs');
    } catch {
      lib = await import('../../../packages/db/src/runtime-flags.ts');
    }
  }
  return lib;
}

/** isFlagOn(db, name, fallback = false), as packages/db/src/runtime-flags.ts says it. */
export async function isFlagOn(db, name, fallback = false) {
  try {
    return await (await load()).isFlagOn(db, name, fallback);
  } catch (error) {
    console.error('[cvl-flags] flag reader unavailable; every flag reads OFF:', error?.message ?? error);
    return fallback;
  }
}
