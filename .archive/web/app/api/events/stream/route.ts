import { getDb } from '@convertlyft/db';
import { authErrorResponse, authenticateReader } from '../../../../lib/auth';
import {
  eventBusHealth,
  subscribeToWorkspace,
  type StreamEventPayload,
} from '../../../../lib/event-bus';

/**
 * GET /api/events/stream — live event feed.
 *
 * Auth: shared reader model (lib/auth.ts) — secret_key query param OR the
 * signed session cookie. The public write-only key gets 401.
 *
 * Default: Server-Sent Events (text/event-stream); each event stored after the
 * viewer connects is sent as a `data:` frame, read from the events table by
 * cursor about once a second (B3; lib/event-bus.ts createPollTransport).
 * Events without a stage carry "unmapped": true.
 * `?poll=true`: JSON fallback returning the 50 most recent events newest-first.
 * `?funnel_id=`: optional filter for the polling fallback.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, 'sessions:read');
  if (!auth.ok) {
    return authErrorResponse(auth);
  }
  const workspaceId = auth.workspaceId;

  if (url.searchParams.get('poll') === 'true') {
    const funnelId = url.searchParams.get('funnel_id') ?? undefined;
    return Response.json({ events: await (await getDb()).recentEvents(workspaceId, 50, funnelId) });
  }

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let keepAlive: ReturnType<typeof setInterval> | null = null;
  let degradedRecheck: ReturnType<typeof setTimeout> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(': connected\n\n'));

      // A dead push channel is announced, never silent (CVL-132 finding #3):
      // the stream stays open on pings and the panel still has ?poll=true.
      // The LISTEN starts lazily on the subscribe below and fails
      // asynchronously, so one health check at open would race it and stay
      // silent for the first viewer — announce on TRANSITION instead: once
      // shortly after subscribing, then on every keepalive tick.
      let announcedDegraded: string | null = null;
      const announceIfDegraded = () => {
        const health = eventBusHealth(workspaceId);
        if (health.error && health.error !== announcedDegraded) {
          announcedDegraded = health.error;
          try {
            // Generic on the wire: the raw error wraps pg driver messages
            // that can carry connection internals — those stay in the server
            // logs (event-bus already console.errors them), never in a frame
            // any tenant viewer receives.
            controller.enqueue(
              encoder.encode(': live-degraded live updates are paused — recent activity still loads\n\n'),
            );
          } catch {
            // Stream already closed.
          }
        }
      };
      announceIfDegraded();

      unsubscribe = subscribeToWorkspace(workspaceId, (payload: StreamEventPayload) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          // Stream already closed; the abort handler cleans up.
        }
      });

      degradedRecheck = setTimeout(announceIfDegraded, 1000);
      (degradedRecheck as { unref?: () => void }).unref?.();

      keepAlive = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(': ping\n\n'));
        } catch {
          // Stream already closed.
        }
        announceIfDegraded();
      }, 15_000);
      // A ping must never hold the process open (Node timer; no-op elsewhere).
      (keepAlive as { unref?: () => void }).unref?.();

      req.signal.addEventListener('abort', () => {
        if (keepAlive) clearInterval(keepAlive);
        if (degradedRecheck) clearTimeout(degradedRecheck);
        unsubscribe?.();
        unsubscribe = null;
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      });
    },
    cancel() {
      if (keepAlive) clearInterval(keepAlive);
      if (degradedRecheck) clearTimeout(degradedRecheck);
      unsubscribe?.();
      unsubscribe = null;
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}
