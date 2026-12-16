import { SESSION_SEARCH_FILTERS, getDb, type SessionSearchInput } from '@convertlyft/db';
import { authErrorResponse, authenticateReader } from '../../../../lib/auth';
import { parseWindow } from '../../../../lib/window';

/**
 * GET /api/sessions/search — CVL-182.
 *
 * `GET /api/sessions-summary` takes no parameters at all, and
 * `/api/sessions/[id]/timeline` needs an id nothing produced. This is the
 * middle: the sessions that match a question, with the id each one is read by.
 *
 * AN UNKNOWN PARAMETER IS A 400 THAT NAMES IT. A search endpoint that ignores
 * what it does not understand answers a different question from the one it was
 * asked, silently — `?chanel=paid` would return every session and read as "no
 * filter matched nothing". So the filter set is closed and the refusal lists it.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, 'sessions:read');
  if (!auth.ok) return authErrorResponse(auth);

  const allowed = new Set<string>([...SESSION_SEARCH_FILTERS, 'workspace_key']);
  const unknown = [...url.searchParams.keys()].filter((k) => !allowed.has(k));
  if (unknown.length > 0) {
    return Response.json(
      {
        error: `unknown parameter ${unknown.map((u) => JSON.stringify(u)).join(' and ')}`,
        code: 'invalid_argument',
        supported: [...SESSION_SEARCH_FILTERS],
      },
      { status: 400 },
    );
  }

  const bool = (name: string): boolean | undefined => {
    const raw = url.searchParams.get(name);
    if (raw === null) return undefined;
    return raw !== 'false' && raw !== '0';
  };
  const text = (name: string): string | undefined => url.searchParams.get(name) ?? undefined;

  const limitRaw = url.searchParams.get('limit');
  if (limitRaw !== null && !/^\d+$/.test(limitRaw)) {
    return Response.json(
      { error: 'limit must be a whole number', code: 'invalid_argument' },
      { status: 400 },
    );
  }

  // `parseWindow`, not `Date.parse`: the reports' own rule, and it is stricter
  // on purpose. `Date.parse("2026-02-10")` succeeds and means UTC midnight,
  // which is a different window from the one a caller who typed a date meant —
  // and quietly answering the wrong window is worse than a 400.
  const window = parseWindow(url.searchParams.get('from'), url.searchParams.get('to'));
  if (!window.ok) {
    return Response.json({ error: window.error, code: 'invalid_argument' }, { status: 400 });
  }

  const input: SessionSearchInput = {
    ...(text('path') !== undefined ? { path: text('path')! } : {}),
    ...(text('channel') !== undefined ? { channel: text('channel')! } : {}),
    ...(text('device') !== undefined ? { device: text('device')! } : {}),
    ...(bool('converted') !== undefined ? { converted: bool('converted')! } : {}),
    ...(bool('crashed') !== undefined ? { crashed: bool('crashed')! } : {}),
    ...(window.from !== null ? { from: window.from } : {}),
    // Passed only when the caller sent one: an omitted `to` takes the query's
    // own now-default, the same seam the MCP tool reads, so this route's tests
    // exercise the default both doors share.
    ...(url.searchParams.get('to') ? { to: window.to } : {}),
    ...(limitRaw !== null ? { limit: Number(limitRaw) } : {}),
  };

  return Response.json(await (await getDb()).searchSessions(auth.workspaceId, input));
}
