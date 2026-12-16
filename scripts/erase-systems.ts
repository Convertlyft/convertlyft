/**
 * CVL-461 S41 — THE ONE WAY AN ERASE DOOR BUILDS ITS OUTSIDE SYSTEMS (gdpr, shopify-compliance-cron,
 * account-retention, lifecycle-email). The spider's two erase calls — a run's delete and the tenant's kept crawl
 * summaries (DELETE /api/crawl/summaries) — live in apps/web, which packages/db does not import, so they are handed
 * in here, once, for every door: a door that built its own would miss the next one (scripts/tests/erase-doors.test.ts).
 */
import { outsideSystemsFromEnv, type OutsideSystems, type SpiderDeleteRun, type SpiderEraseSummaries } from '../packages/db/src/gdpr-outside';

export async function eraseSystems(env: Record<string, string | undefined>, deps: { fetch?: typeof fetch } = {}): Promise<OutsideSystems> {
  const { spiderDeleteRun } = (await import('../apps/web/seo-spider-client.mjs' as string)) as { spiderDeleteRun: SpiderDeleteRun };
  const { spiderEraseSummaries } = (await import('../apps/web/seo-run-history.mjs' as string)) as { spiderEraseSummaries: SpiderEraseSummaries };
  return outsideSystemsFromEnv(env, { ...deps, spiderDeleteRun, spiderEraseSummaries });
}
