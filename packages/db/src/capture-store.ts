import type { PgDriver } from './driver';
import { purgeTrackerCache } from './cdn-purge';

/**
 * OWNER DECISION 2026-10-20: "Record every visit" — on by default; a site can turn it down so only the visits that
 * matter are recorded (an error, a rage or dead click, a form left, a key page such as checkout or contact).
 * Stored in `tracker_config.capture` ('problems' when turned down; absent = every visit), so the keyed tag carries it
 * (the serve route bakes tracker_config), the config answer says it (replay.capture), and /api/replay/rec ENDs an
 * upload a stale tag sent as every-visit (m=all). The same write for Settings (/connect/capture), the MCP tool
 * (cvl_set_capture) and its REST twin; a preview unless confirm: true, then a purge of the tag's CDN copy.
 */
type Db = Pick<PgDriver, 'query'>;

export const CAPTURE_MODES = ['every_visit', 'problems_only'] as const;
export type CaptureMode = (typeof CAPTURE_MODES)[number];

/** tracker_config.capture as a mode: only 'problems' turns it down. */
export const captureOf = (trackerConfig: unknown): CaptureMode =>
  (trackerConfig as { capture?: unknown } | null)?.capture === 'problems' ? 'problems_only' : 'every_visit';

export async function readCapture(db: Db, workspaceId: string): Promise<CaptureMode> {
  const [row] = await db.query<{ tracker_config: unknown }>('SELECT tracker_config FROM workspaces WHERE id = $1', [workspaceId]);
  return captureOf(row?.tracker_config ?? null);
}

export type SetCaptureResult =
  | { status: 200; body: { status: 'preview' | 'saved'; capture: CaptureMode; before: CaptureMode; changed: boolean; message: string } }
  | { status: 400; body: { error: 'invalid_capture'; field: 'capture'; message: string } };

export async function setCapture(db: Db, workspaceId: string, input: { capture?: unknown; confirm?: boolean }): Promise<SetCaptureResult> {
  const before = await readCapture(db, workspaceId);
  if (input.capture !== undefined && !CAPTURE_MODES.includes(input.capture as CaptureMode)) {
    return { status: 400, body: { error: 'invalid_capture', field: 'capture', message: 'capture is every_visit or problems_only.' } };
  }
  const capture = (input.capture as CaptureMode | undefined) ?? before;
  const changed = capture !== before;
  const what = capture === 'every_visit'
    ? 'visits are recorded, short ones too'
    : 'only the visits that matter are recorded: an error, a rage or dead click, a form left, or a key page such as checkout or contact';
  if (input.confirm !== true) {
    return {
      status: 200,
      body: { status: 'preview', capture, before, changed,
        message: changed ? `Nothing is saved yet. With confirm: true, ${what}.` : `This is the saved choice: ${what}. Nothing would change.` },
    };
  }
  if (changed) {
    // Only this key moves: swaps, the page lists and the capture flags share the column.
    await db.query(
      `UPDATE workspaces
          SET tracker_config = nullif((coalesce(tracker_config, '{}'::jsonb) - 'capture') || $2::jsonb, '{}'::jsonb)
        WHERE id = $1`,
      [workspaceId, JSON.stringify(capture === 'problems_only' ? { capture: 'problems' } : {})],
    );
    // The CDN copy of the tag goes now, so the next page view is served the choice.
    await purgeTrackerCache(workspaceId);
  }
  return {
    status: 200,
    body: { status: 'saved', capture, before, changed,
      message: changed ? `Saved: ${what}, from the next page view.` : `Nothing changed: ${what} was already saved.` },
  };
}
