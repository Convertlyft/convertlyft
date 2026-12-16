import type { PgDriver } from './driver';

/**
 * CVL-156 S5 — the session timeline read.
 *
 * The AI-facing capability is NOT a DOM recording. rrweb emits a mutation
 * stream a model cannot read usefully, at ~40 KB on every page. Everything the
 * timeline needs is already in `events_v2`: the ~20 event types the tracker
 * emits, in order, with their paths, element chains and figures. So this is a
 * server-side reconstruction and costs the tracker nothing.
 *
 * The read is workspace-scoped in the query itself. `sessions` is keyed
 * (workspace_id, session_id), so the same session id can exist in two tenants;
 * binding the workspace in the WHERE clause is what makes another tenant's
 * session a miss rather than a leak.
 */

export interface TimelineStep {
  t_ms: number;
  event_key: string;
  url: string | null;
  element_chain?: string;
  /**
   * `dead_click` only. The tracker's era stamp (CVL-141): present means the row
   * comes from a tracker that suppresses dead-click arming on a classified CTA,
   * absent means the pre-fix era that reported converting WhatsApp and tel
   * clicks as dead. Carried so a reader can tell an assertable row from one it
   * must not assert from; the step itself is listed either way.
   */
  target_interactive?: boolean;
  figures: Record<string, number>;
}

export interface SessionTimeline {
  session_id: string;
  workspace_id: string;
  started_at: string;
  ended_at: string;
  steps: TimelineStep[];
  /** True when the session held more events than MAX_TIMELINE_STEPS. */
  truncated: boolean;
}

/**
 * The row bound, found by the security audit on this slice.
 *
 * Nothing caps how many events one session can hold — ingest limits the RATE
 * (1200/min per key+sender), not the total, so a kiosk tab, a long-lived bot,
 * or simply a busy day can leave a session with six figures of rows. Reading
 * them all and serializing them into one JSON response is an availability
 * amplification any authenticated member can trigger repeatedly, and a
 * timeline nobody could read anyway.
 *
 * 500 steps is far past the point a session is legible and far short of the
 * point the response is a problem. Going over is stated in the payload, never
 * silently trimmed — a truncated timeline that presents as complete is the
 * dishonesty this whole slice is built against.
 */
export const MAX_TIMELINE_STEPS = 500;

interface EventRow {
  event_key: string;
  occurred_at: string;
  path: string | null;
  properties: Record<string, unknown> | null;
}

/**
 * Figures worth carrying, by the property the tracker actually sends. Only
 * finite numbers survive: a figure is what licenses a numeral in the narrative,
 * so a string that happens to look numeric must never become one.
 */
const FIGURE_KEYS = [
  'lcp', 'inp', 'cls', 'fcp', 'ttfb', 'long_tasks', 'long_task_ms',
  'resource_count', 'resource_bytes', 'slowest_resource_ms',
  'percent', 'depth', 'value', 'amount', 'engaged_ms', 'position', 'duration',
] as const;

function figuresOf(properties: Record<string, unknown> | null): Record<string, number> {
  const out: Record<string, number> = {};
  if (!properties) return out;
  for (const key of FIGURE_KEYS) {
    const v = properties[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
  }
  return out;
}

/**
 * The clicked element as one readable line. `elements[0]` is the target as the
 * tracker serialized it, the same convention the friction queries use. Text is
 * included when the tracker captured any — it is already masked and truncated
 * upstream, so nothing new leaves the page here.
 */
function elementChainOf(properties: Record<string, unknown> | null): string | undefined {
  const elements = properties?.elements;
  if (!Array.isArray(elements) || elements.length === 0) return undefined;
  const el = elements[0] as Record<string, unknown> | null;
  if (!el || typeof el !== 'object') return undefined;
  const str = (k: string): string | null => (typeof el[k] === 'string' && el[k] ? (el[k] as string) : null);
  const classes = Array.isArray(el.classes) && typeof el.classes[0] === 'string' ? (el.classes[0] as string) : null;
  const parts = [
    str('tag') ?? 'element',
    str('id') ? `#${str('id')}` : null,
    classes ? `.${classes}` : null,
    str('text') ? `"${str('text')}"` : null,
  ].filter(Boolean);
  return parts.join('');
}

/**
 * One session's ordered steps, or null when the caller's workspace holds no
 * such session. Null is the ONLY miss signal — the caller turns it into a 404
 * that reads identically whether the session belongs to someone else or to
 * nobody, so the endpoint never becomes a session-id oracle.
 */
export async function sessionTimeline(
  driver: PgDriver,
  workspaceId: string,
  sessionId: string,
): Promise<SessionTimeline | null> {
  const sessions = await driver.query<{ started_at: string; last_at: string }>(
    `SELECT started_at, last_at FROM sessions WHERE workspace_id = $1 AND session_id = $2`,
    [workspaceId, sessionId],
  );
  const session = sessions[0];
  if (!session) return null;

  const rows = await driver.query<EventRow>(
    `SELECT event_key, occurred_at, path, properties
       FROM events_v2
      WHERE workspace_id = $1 AND session_id = $2
      ORDER BY occurred_at ASC, received_at ASC
      LIMIT $3`,
    [workspaceId, sessionId, MAX_TIMELINE_STEPS + 1],
  );

  // One row over the bound is fetched purely to know whether there were more.
  const truncated = rows.length > MAX_TIMELINE_STEPS;
  const kept = truncated ? rows.slice(0, MAX_TIMELINE_STEPS) : rows;

  const startedMs = Date.parse(
    kept.length > 0 ? (kept[0]!.occurred_at as string) : session.started_at,
  );
  const steps: TimelineStep[] = kept.map((r) => {
    const properties = (r.properties ?? null) as Record<string, unknown> | null;
    const chain = elementChainOf(properties);
    const stamp = properties?.target_interactive;
    return {
      t_ms: Date.parse(r.occurred_at) - startedMs,
      event_key: r.event_key,
      url: r.path,
      ...(chain ? { element_chain: chain } : {}),
      ...(typeof stamp === 'boolean' ? { target_interactive: stamp } : {}),
      figures: figuresOf(properties),
    };
  });

  // When truncated, the session genuinely ran past the last step we kept, so
  // the envelope's end is the session's own last_at rather than the last row
  // we happened to read.
  const endedAt = truncated
    ? session.last_at
    : kept.length > 0
      ? kept[kept.length - 1]!.occurred_at
      : session.last_at;
  return {
    session_id: sessionId,
    workspace_id: workspaceId,
    started_at: new Date(startedMs).toISOString(),
    ended_at: new Date(Date.parse(endedAt)).toISOString(),
    steps,
    truncated,
  };
}
