import {
  admitHeatmapPoints,
  getDb,
  heatmapEnabled,
  HEATMAP_MAX_BATCH_POINTS,
  insertHeatmapPoints,
  isBotUserAgent,
  isDatacenterAddress,
  type HeatmapPoint,
} from '@convertlyft/db';
import { authenticateWorkspaceKey } from '../../../../lib/auth';
import { clientIp, rateLimit } from '../../../../lib/rate-limit';

/**
 * POST /api/heatmap/ingest — CVL-156 S10a, the pointer lane.
 *
 * Its own lane, deliberately. Pointer samples are batched (the PRD exempts this
 * lane and replay from the no-batching rule), they never touch events_v2, and
 * they are rate-limited SEPARATELY from the event lane so that a pointer flood
 * can never starve the ingest a customer's conversions ride on. That
 * independence is the whole reason this is not a branch inside /api/ingest.
 */

const CORS_HEADERS = { 'access-control-allow-origin': '*' } as const;

function corsJson(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...CORS_HEADERS, ...extra } });
}

export function OPTIONS(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...CORS_HEADERS,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    },
  });
}

/**
 * Own budget, own key. 120 batches/min per workspace+sender at a 50-point
 * buffer is far more than a sampler flushing every 5 s can produce, and far
 * less than a flood needs to matter. Keyed on sender as well as workspace for
 * the same reason the event lane is: the public key is in every page's source,
 * so a per-workspace-only budget lets one reader spend a tenant's whole minute.
 */
const HEATMAP_RATE_PER_MIN = 120;

/** A point survives only if every field is the right type and in range. */
function readPoint(raw: unknown): HeatmapPoint | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  const str = (v: unknown): string | null =>
    typeof v === 'string' && v.length > 0 ? v : null;

  const x = num(p.x_pct);
  const y = num(p.y_pct);
  const vw = num(p.viewport_w);
  const vh = num(p.viewport_h);
  const session = str(p.session_id);
  const path = str(p.path);
  const device = p.device === 'desktop' || p.device === 'mobile' ? p.device : null;
  const occurred = str(p.occurred_at);
  if (x === null || y === null || vw === null || vh === null) return null;
  if (x < 0 || x > 100 || y < 0 || y > 100) return null;
  // Viewport dims are int4 columns. Found by review and reproduced: a finite
  // `viewport_w: 1e12` passed validation, then threw inside the insert loop —
  // a 500 with a half-written batch. A hostile number is malformed input, and
  // malformed input is counted and dropped here, never handed to the driver.
  if (vw < 1 || vw > 20_000 || vh < 1 || vh > 20_000) return null;
  if (!session || !path || !device || !occurred || Number.isNaN(Date.parse(occurred))) return null;

  // Page-relative position — OPTIONAL, sent by trackers newer than 0042. An
  // out-of-range value nulls the pair rather than dropping the point: the
  // viewport half is still valid on its own, and older trackers send neither.
  let pageY = num(p.page_y_pct);
  let docH = num(p.doc_h);
  if (pageY === null || docH === null || pageY < 0 || pageY > 100 || docH < 1 || docH > 200_000) {
    pageY = null;
    docH = null;
  }

  // Projected explicitly, never spread. A client that invents a field cannot
  // widen what this lane stores, and the columns stay the contract rather than
  // whatever the newest tracker happened to send.
  return {
    session_id: session.slice(0, 128),
    path: path.slice(0, 1024),
    x_pct: x,
    y_pct: y,
    page_y_pct: pageY,
    doc_h: docH === null ? null : Math.round(docH),
    viewport_w: Math.round(vw),
    viewport_h: Math.round(vh),
    device,
    element_chain: str(p.element_chain)?.slice(0, 256) ?? null,
    occurred_at: new Date(occurred).toISOString(),
  };
}

export async function POST(req: Request): Promise<Response> {
  // Bots never contribute a heatmap. Same 202-and-store-nothing shape the event
  // lane uses, so a crawler learns nothing from the difference. A cloud or hosting
  // address is a bot too, as on the replay lane (CVL-473).
  if (isBotUserAgent(req.headers.get('user-agent') || '') || isDatacenterAddress(clientIp(req))) {
    return corsJson({ ok: true }, 202);
  }

  let body: { workspace_key?: unknown; points?: unknown; sample_rate?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return corsJson({ error: 'invalid JSON body' }, 400);
  }

  const key = typeof body.workspace_key === 'string' ? body.workspace_key : '';
  const auth = await authenticateWorkspaceKey(key);
  if (!auth.ok) return corsJson({ error: auth.error }, auth.status);

  const rl = rateLimit(`heatmap|${key}|${clientIp(req)}`, HEATMAP_RATE_PER_MIN);
  if (!rl.ok) {
    return corsJson({ error: 'rate limited' }, 429, { 'retry-after': String(rl.retryAfter) });
  }

  // Own module + rawDriver(), per db.ts's own rule: new queries do not become
  // delegates on the class every request routes through.
  const driver = (await getDb()).rawDriver();

  // The kill switch, and the default. Server-side on purpose: flipping a
  // boolean stops a runaway lane for every page immediately, where a tracker
  // [removed when published: a note that named a real site or a private business detail]
  if (!(await heatmapEnabled(driver, auth.workspace.id))) {
    return corsJson({ ok: true, stored: 0, reason: 'heatmap lane is off for this workspace' }, 202);
  }

  const rawPoints = Array.isArray(body.points) ? body.points : null;
  if (!rawPoints) return corsJson({ error: 'points must be an array' }, 400);
  if (rawPoints.length > HEATMAP_MAX_BATCH_POINTS) {
    return corsJson({ error: `at most ${HEATMAP_MAX_BATCH_POINTS} points per batch` }, 413);
  }

  const points = rawPoints.map(readPoint).filter((p): p is HeatmapPoint => p !== null);
  const malformed = rawPoints.length - points.length;
  if (points.length === 0) {
    return corsJson({ ok: true, stored: 0, dropped: 0, malformed }, 202);
  }

  // One batch is one session by construction; anything else is a client bug and
  // is refused rather than split, because the per-session cap is what bounds
  // this lane and a mixed batch would walk around it.
  const session = points[0]!.session_id;
  if (points.some((p) => p.session_id !== session)) {
    return corsJson({ error: 'a batch carries exactly one session' }, 400);
  }

  // QA-105 (0400): a hard per-site daily cap, and the day's sample rate for the map to say. The tag sends its rate;
  // an older tag sends none, which is every visitor (1).
  const rate = typeof body.sample_rate === 'number' && body.sample_rate >= 0 && body.sample_rate <= 1 ? body.sample_rate : 1;
  const { admit } = await admitHeatmapPoints(driver, auth.workspace.id, points.length, rate);
  if (admit === 0) return corsJson({ ok: true, stored: 0, dropped: points.length, malformed, reason: 'daily cap' }, 202);
  const result = await insertHeatmapPoints(driver, auth.workspace.id, points.slice(0, admit));
  // Refusals are REPORTED. A silently dropped batch reads to the sender as a
  // successful write, and the first anyone hears of it is a heatmap quietly
  // missing half a page.
  return corsJson({ ok: true, ...result, malformed }, 202);
}
