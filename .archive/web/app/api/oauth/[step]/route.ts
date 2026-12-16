/**
 * /oauth/register · /oauth/authorize · /oauth/token on convertlyft.example
 * (rewritten here by vercel.json). The flow itself is apps/mcp-server/lib/oauth;
 * lib/oauth-door.ts says why it runs on the app origin.
 */
import { serveOauth } from '../../../../lib/oauth-door';
import { originAllowed } from '../../../../lib/mcp/door-shape';

/**
 * [removed when published: a note that named a real site or a private business detail]
 * register and exchange its code only from a listed origin, the same list the
 * MCP door uses. `authorize` is a page the person visits, so it needs none.
 */
const CORS_STEPS = new Set(['register', 'token']);
function withCors(req: Request, step: string, res: Response): Response {
  const origin = req.headers.get('origin');
  if (origin === null || !CORS_STEPS.has(step) || !originAllowed(origin)) return res;
  res.headers.set('access-control-allow-origin', origin);
  res.headers.append('vary', 'Origin');
  return res;
}

export async function OPTIONS(req: Request, { params }: Ctx): Promise<Response> {
  const step = (await params).step;
  const origin = req.headers.get('origin');
  if (origin === null || !CORS_STEPS.has(step) || !originAllowed(origin)) {
    return Response.json({ error: 'this origin may not call this endpoint from a browser' }, { status: 403 });
  }
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-max-age': '600',
      vary: 'Origin',
    },
  });
}

type Ctx = { params: Promise<{ step: string }> };

export async function GET(req: Request, { params }: Ctx): Promise<Response> {
  return serveOauth(req, (await params).step);
}

export async function POST(req: Request, { params }: Ctx): Promise<Response> {
  const step = (await params).step;
  return withCors(req, step, await serveOauth(req, step));
}
