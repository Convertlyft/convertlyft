import { llmsFullTxt } from '../../../../lib/distribution';
import { API_VERSION } from '../../../../lib/api-version';
import { etagged, headOf } from '../../../../lib/etag';

/** GET /api/public/llms-full — served at `/llms-full.txt` (CVL-189). S12: ETag / 304. */
export async function GET(req?: Request): Promise<Response> {
  return etagged(req, llmsFullTxt(), {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'public, max-age=3600, must-revalidate',
    'Convertlyft-API-Version': API_VERSION,
  });
}

/** HEAD: the same headers (ETag, 304 on If-None-Match), no body. */
export const HEAD = headOf(GET);
