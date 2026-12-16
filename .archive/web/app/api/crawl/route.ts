/**
 * POST /api/crawl — start a crawl of any public site (crawl:run). Body:
 * { url, limit?, depth?, mode?: "full"|"links", render?: "auto"|"always"|"never", webhook? }.
 * Answers 202 with crawl_id. See lib/crawl-route.ts and packages/db/src/crawl-jobs.ts.
 */
import { serveCrawlTool } from '../../../lib/crawl-route';
import { assertSameOrigin } from '../../../lib/same-origin';
import { resolvePrincipal } from '../../../lib/principal';
import { authErrorResponse } from '../../../lib/auth';
import { idempotent } from '../../../lib/idempotency';
import { getDb } from '@convertlyft/db';
import { crawlWebhookSecret } from '../../../../../packages/db/src/crawl-jobs';

const REST_SECRET_NOTE = 'Shown once. Each webhook POST carries a Convertlyft-Signature header: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>"> with this secret.';

export async function POST(req: Request): Promise<Response> {
  // A write the owner's session could also reach, so the cross-site guard
  // stands in front of it like every other cookie-reachable write.
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  // The seam, for the allowlist walk (386); serveCrawlTool resolves it again
  // with the same inputs — one cached row, no second check that could disagree.
  const url = new URL(req.url);
  const gate = await resolvePrincipal(req, url, ['crawl:run']);
  if (!gate.ok) return authErrorResponse(gate);
  let body: Record<string, unknown>;
  try {
    const parsed = (await req.json()) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'body must be a JSON object like {"url":"https://example.com"}', code: 'bad_json' }, { status: 400 });
  }
  const args: Record<string, unknown> = {};
  for (const key of ['url', 'limit', 'depth', 'mode', 'render', 'webhook']) if (key in body) args[key] = body[key];
  // S12: a retry with the same Idempotency-Key and body answers the first 202
  // again instead of starting a second crawl (lib/idempotency.ts).
  return idempotent(
    (await getDb()).rawDriver(),
    { key: req.headers.get('idempotency-key'), credential: gate.credential, route: 'POST /api/crawl', body: args },
    async () => {
      const out = await serveCrawlTool(req, 'cvl_crawl_start', args);
      if ('response' in out) return out.response;
      // #98: the tool answer leaves the signing secret out (a model reads it);
      // this REST answer goes to the caller's own code, so it carries it, once.
      const id = typeof out.payload.crawl_id === 'string' ? out.payload.crawl_id : '';
      const secret = out.payload.webhook_secret_url ? await crawlWebhookSecret((await getDb()).rawDriver(), gate.workspaceId, id) : null;
      if (secret === null) return Response.json(out.payload, { status: 202 });
      const { webhook_secret_url: _url, ...rest } = out.payload;
      return Response.json({ ...rest, webhook_secret: secret, webhook_note: REST_SECRET_NOTE }, { status: 202 });
    },
  );
}
