/**
 * CVL-446 W1 (owner decision A): the site's own words for cvl_check_claim's copy mode — the text of the newest crawl's
 * home page and key pages (pricing, plans, product, features, how it works), any pages the caller names, and the
 * [removed when published: a note that named a real site or a private business detail]
 * the draft writer's gate reads (apps/web/seo-flow-brief-extras.mjs source()). Cached per site, crawl and page list.
 */
import { latestCrawl, spiderCall, SpiderError, type PageContent, type SpiderEnv } from '../../../../packages/db/src/spider-crawl';
import type { PgDriver } from '../../../../packages/db/src/driver';

export const KEY_PATHS = ['/', '/pricing', '/plans', '/product', '/products', '/features', '/how-it-works'] as const;
export const EXTRA_PAGES_MAX = 6;
/** The owner's context fields that are claims about the business (not tone notes or goals). */
const CONTEXT_FACTS = ['overview', 'market', 'positioning', 'rivals'] as const;
const CACHE_MS = 10 * 60_000;
/** At most this many sources held; the oldest goes first. */
const CACHE_MAX = 200;

export interface SiteSource { text: string; parts: Array<{ page: string; text: string }>; pages: string[]; runId: string }
/** A spider fault other than "not in this crawl": the check cannot run, and says so with a stable code. */
export class SiteSourceUnavailable extends Error {}
const cache = new Map<string, { at: number; source: SiteSource }>();

/** A path or a full address on the site, as the path the crawl stored ("/pricing"), or null for another host. */
function pathOn(origin: string, page: string): string | null {
  try {
    const u = new URL(page, origin);
    return u.origin === new URL(origin).origin ? (u.pathname.replace(/\/+$/, '') || '/') : null;
  } catch { return null; }
}

/** Null when the site has never been crawled: there are no pages to read. */
export async function siteSource(
  db: Pick<PgDriver, 'query'>,
  workspaceId: string,
  extra: readonly string[],
  deps: { env: SpiderEnv; fetchImpl?: typeof fetch; now?: number },
): Promise<SiteSource | null> {
  const latest = await latestCrawl(db as PgDriver, workspaceId);
  if (!latest) return null;
  const [w] = await db.query<{ site_url: string | null }>('select site_url from workspaces where id = $1', [workspaceId]);
  let origin: string | null = null;
  try { origin = w?.site_url ? new URL(w.site_url).origin : null; } catch { origin = null; }
  if (!origin) return null;
  const asked = extra.slice(0, EXTRA_PAGES_MAX).map((p) => pathOn(origin, p)).filter((p): p is string => p !== null);
  const paths = [...new Set([...KEY_PATHS, ...asked])];
  const key = `${workspaceId}|${latest.runId}|${paths.join(',')}`;
  const now = deps.now ?? Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.source;

  const [ctx] = await db.query<Record<string, string>>(`select ${CONTEXT_FACTS.join(', ')} from seo_site_context where workspace_id = $1`, [workspaceId]);
  // The owner's own words come first, named as the site context (not a page).
  const parts: Array<{ page: string; text: string }> = [{ page: 'site context', text: CONTEXT_FACTS.map((f) => String(ctx?.[f] ?? '').trim()).filter(Boolean).join('\n') }];
  const pages: string[] = [];
  const read = await Promise.all(paths.map(async (path) => {
    // The page's text only (/api/crawl/content), never its issues: the check reads words.
    const q = `runId=${encodeURIComponent(latest.runId)}&url=${encodeURIComponent(`${origin}${path}`)}`;
    try {
      return { path, page: await spiderCall<Omit<PageContent, 'issues' | 'facts'>>(deps.env, `/api/crawl/content?${q}`, { workspaceId, fetchImpl: deps.fetchImpl }) };
    } catch (error) {
      // A key page the crawl does not hold (no /plans on this site) is simply not part of the source.
      if (error instanceof SpiderError && error.status === 404) return null;
      throw new SiteSourceUnavailable(error instanceof Error ? error.message : 'The crawler could not be read');
    }
  }));
  for (const r of read) {
    if (!r) continue;
    pages.push(r.path);
    parts.push({ page: r.path, text: [r.page.title, r.page.description, r.page.h1, ...(r.page.headings ?? []).map((h) => h.text), r.page.text].filter(Boolean).join('\n') });
  }
  const kept = parts.filter((p) => p.text);
  const source = { text: kept.map((p) => p.text).join('\n\n'), parts: kept, pages, runId: latest.runId };
  cache.set(key, { at: now, source });
  for (const k of cache.keys()) { if (cache.size <= CACHE_MAX) break; cache.delete(k); }
  return source;
}
