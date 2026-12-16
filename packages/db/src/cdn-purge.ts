/**
 * G2 (SPEED-SCALE-BUILD): the CDN copy of a workspace's baked tag.
 *
 * The serve route (`/api/public/tracker`, reached at `/k/<key>/tracker.js`)
 * answers with `Vercel-Cache-Tag: cvl-tag-<workspace>` and is cached at the
 * CDN only. Every swap write ends in `compileAndBake`, which calls
 * `purgeTrackerCache` — so Pause, or any edit, reaches the next page view
 * instead of waiting out the cache.
 *
 * Inside a Vercel function it uses the purge API the runtime puts on the
 * request context (the same one `@vercel/functions` reads, without the
 * dependency). Outside one — the Railway jobs, e.g. the guardrail revert (T7) —
 * it calls the same delete through Vercel's REST API, which needs VERCEL_TOKEN
 * and VERCEL_TEAM (VERCEL_PROJECT_ID defaults to production's project). With
 * neither it does nothing. It never throws: a purge that failed leaves the old
 * plan for at most the CDN lifetime, which is not a reason to fail the save.
 */
export function trackerCacheTag(workspaceId: string): string {
  return `cvl-tag-${workspaceId}`;
}

/** Production's Vercel project (`convertlyft`). */
export const PROD_PROJECT_ID = 'prj_xxxxxxxxxxxxxxxxxxxxxxxxxxxx';

interface PurgeApi {
  dangerouslyDeleteByTag?: (tag: string | string[]) => Promise<void>;
}

type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

export async function purgeTrackerCache(
  workspaceId: string,
  opts: { env?: Record<string, string | undefined>; fetchImpl?: FetchImpl } = {},
): Promise<boolean> {
  try {
    const holder = (globalThis as Record<symbol, { get?: () => { purge?: PurgeApi } } | undefined>)[
      Symbol.for('@vercel/request-context')
    ];
    const purge = holder?.get?.()?.purge;
    // `dangerously…` rather than `invalidate…`: invalidation serves the stale
    // copy once while it refetches, and a paused swap must not show once more.
    if (purge?.dangerouslyDeleteByTag) {
      await purge.dangerouslyDeleteByTag(trackerCacheTag(workspaceId));
      return true;
    }
    const env = opts.env ?? process.env;
    const token = env.VERCEL_TOKEN?.trim();
    const teamId = env.VERCEL_TEAM?.trim();
    if (!token || !teamId) return false;
    const query = new URLSearchParams({ projectIdOrName: env.VERCEL_PROJECT_ID?.trim() || PROD_PROJECT_ID, teamId });
    const res = await (opts.fetchImpl ?? fetch)(`https://api.vercel.com/v1/edge-cache/dangerously-delete-by-tags?${query}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tags: [trackerCacheTag(workspaceId)] }),
    });
    if (!res.ok) throw new Error(`Vercel purge answered ${res.status}`);
    return true;
  } catch (error) {
    console.error('tracker CDN purge failed (the old plan lasts until the cache expires):', error);
    return false;
  }
}
