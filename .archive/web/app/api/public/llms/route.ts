import { llmsTxt } from '../../../../lib/distribution';
import { API_VERSION } from '../../../../lib/api-version';
import { etagged, headOf } from '../../../../lib/etag';

/**
 * GET /api/public/llms — served at `/llms.txt` by the rewrite in
 * `next.config.ts` (CVL-189).
 *
 * UNDER `/api/public/`, not at the app root, and that is the whole reason it
 * needs no middleware change: `/api/public/` is already on the Basic-auth
 * wall's exempt list, so this surface is reachable on a walled preview without
 * anyone editing `middleware.ts`. The rewrite gives it the path a model will
 * actually try.
 *
 * `must-revalidate` rather than immutable: this text changes when the contract
 * does, and a model holding a week-old copy of the endpoint table is the
 * failure the version header exists to catch. S12: revalidating is cheap — an
 * `If-None-Match` that matches the `ETag` is a 304.
 */
export async function GET(req?: Request): Promise<Response> {
  return etagged(req, llmsTxt(), {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'public, max-age=3600, must-revalidate',
    'Convertlyft-API-Version': API_VERSION,
  });
}

/** HEAD: the same headers (ETag, 304 on If-None-Match), no body. */
export const HEAD = headOf(GET);
