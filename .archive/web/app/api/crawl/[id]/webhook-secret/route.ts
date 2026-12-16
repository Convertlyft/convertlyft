/**
 * POST /api/crawl/{id}/webhook-secret — a new signing secret for a crawl this
 * workspace started with a webhook (crawl:run). Backlog #98: the MCP answer to
 * cvl_crawl_start never carries the secret, because a model reads it; a person
 * or script gets it here. Each call issues a new one, shown once; the old one
 * stops verifying.
 */
import { getDb } from '@convertlyft/db';
import { CrawlRefused, rotateCrawlWebhookSecret } from '../../../../../../../packages/db/src/crawl-jobs';
import { assertSameOrigin } from '../../../../../lib/same-origin';
import { resolvePrincipal } from '../../../../../lib/principal';
import { authErrorResponse } from '../../../../../lib/auth';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const url = new URL(req.url);
  const gate = await resolvePrincipal(req, url, ['crawl:run']);
  if (!gate.ok) return authErrorResponse(gate);
  const { id } = await params;
  try {
    const secret = await rotateCrawlWebhookSecret((await getDb()).rawDriver(), gate.workspaceId, id);
    return Response.json(
      { crawl_id: id, webhook_secret: secret, webhook_note: 'Shown once. The previous secret no longer verifies. Each webhook POST carries a Convertlyft-Signature header: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>"> with this secret.' },
      { headers: { 'cache-control': 'no-store' } },
    );
  } catch (error) {
    if (error instanceof CrawlRefused) return Response.json({ error: error.message, code: error.code }, { status: error.status });
    throw error;
  }
}
