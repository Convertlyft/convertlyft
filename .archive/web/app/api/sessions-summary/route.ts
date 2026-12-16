import { getDb } from '@convertlyft/db';
import { authErrorResponse, authenticateReader } from '../../../lib/auth';

/**
 * GET /api/sessions-summary — session rollup for the dashboard
 * (docs/STORAGE.md slice 4): totals, conversion, crash-free rate, engagement,
 * and per-channel breakdown. Auth via secret key or session cookie.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, 'sessions:read');
  if (!auth.ok) return authErrorResponse(auth);
  return Response.json(await (await getDb()).sessionSummary(auth.workspaceId));
}
