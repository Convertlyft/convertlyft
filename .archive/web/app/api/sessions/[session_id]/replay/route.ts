import { getDb, replayPlayback } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../../lib/auth';
import { buildTimeline, parseChunks } from '../../../../../lib/replay-frames';

/**
 * GET /api/sessions/[session_id]/replay — the read path for session replay.
 *
 * Recording has been on and unsampled since 2026-08-14 and `replayPlayback` has
 * existed since S9b, but nothing ever called it: no route, no player. Every
 * session was being recorded into a store with no way out of it. This is that
 * way out.
 *
 * Authz is the timeline route's, deliberately identical: the workspace comes
 * from the caller's session and never from the request, and a session id from
 * another tenant resolves inside the caller's own workspace, misses, and returns
 * the same 404 as an id that exists nowhere. A recording is the highest-fidelity
 * record this product holds about one person, so it gets the strictest shape
 * already in use here, not a new one.
 *
 * Retention is enforced by `replayPlayback` on the read (30 days), so an expired
 * recording is a 404 whether or not a sweep has run.
 *
 * The chunks are parsed and ordered server-side rather than shipped raw: the
 * client should not have to know that storage is chunked, that chunks can arrive
 * out of order, or that one may be unparseable.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ session_id: string }> },
): Promise<Response> {
  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  const { session_id: sessionId } = await params;
  const driver = (await getDb()).rawDriver();
  const playback = await replayPlayback(driver, authz.workspaceId, sessionId);
  if (!playback) return Response.json({ error: 'not found' }, { status: 404 });

  const timeline = buildTimeline(parseChunks(playback.chunks));
  // Chunks exist but nothing in them parsed into a usable event: that is a
  // recording in name only, and offering it as playable would put an empty
  // player in front of the reader with no explanation.
  //
  // This 404 carries a `reason` and the one above does not, deliberately. The
  // opaque 404 covers three cases at once — expired, another tenant's, never
  // existed — and telling them apart is exactly the existence oracle this
  // route exists to deny. This one is different: the list already showed the
  // reader this recording in their OWN workspace, so naming why it will not
  // open reveals nothing they could not already see, and withholding it made
  // the player fall back on the retention sentence for a recording that was
  // minutes old. A cause we do not know must not be asserted.
  if (timeline.events.length === 0) {
    return Response.json({ error: 'not found', reason: 'unplayable' }, { status: 404 });
  }

  return Response.json({
    session_id: playback.session_id,
    started_at: playback.started_at,
    ended_at: playback.ended_at,
    truncated: playback.truncated,
    // The read stopped at its chunk ceiling and there is more of this
    // recording than is in this response. Said here rather than absorbed into
    // `truncated`, which means something else: that the RECORDING stopped.
    chunk_limited: playback.chunk_limited,
    // And the third: the retention window moved past the start of a recording
    // that is still being written to. `started_at` below is the recording's,
    // not this playback's — the events begin at the earliest chunk still
    // inside the window — so without this the player has no way to know its
    // clock starts in the middle.
    retention_cut: playback.retention_cut,
    duration_ms: timeline.duration_ms,
    viewport: timeline.viewport,
    event_count: timeline.events.length,
    chunk_count: playback.chunks.length,
    events: timeline.events,
    offsets: timeline.offsets,
    // What the recorder never captured, said once here so no consumer has to
    // infer it from the absence of fields: there are no stylesheets, no images
    // and no typed values in this payload, so it reconstructs structure and
    // interaction, not appearance.
    fidelity: 'structural' as const,
  });
}
