import { listBoardItems, NOT_YOURS_NOTE, type getDb } from '@convertlyft/db';
import { BOARD_ERROR_LIMIT, BOARD_PENDING_VISIBLE, RANKING_RULE } from './board-copy';
import { buildBoard, type BoardRow } from './board-rows';
import { parseWindow } from './window';

/**
 * The board's read, shared by `GET /api/board` and `cvl_board_list` so the two
 * doors cannot drift (owner decision Q6-A, 2026-10-11, MCP/API backlog 56).
 *
 * THE ERRORS HALF IS READ OVER A WINDOW. It used to be all time, so an error
 * that stopped months ago still ranked by everyone it ever touched. Now the
 * caller may send from/to, the default is the last BOARD_WINDOW_DAYS, and the
 * answer says which window it used. An error nobody hit inside it is not on the
 * board. Briefing rows and the rows the owner typed are not windowed: they are
 * the newest briefing and the owner's own notes.
 */
export const BOARD_WINDOW_DAYS = 30;

export interface BoardWindow {
  from: string;
  to: string;
}

export function boardWindow(
  fromRaw: string | null,
  toRaw: string | null,
): { ok: true; window: BoardWindow } | { ok: false; error: string } {
  const parsed = parseWindow(fromRaw, toRaw);
  if (!parsed.ok) return parsed;
  const from = parsed.from ?? new Date(Date.parse(parsed.to) - BOARD_WINDOW_DAYS * 86_400_000).toISOString();
  return { ok: true, window: { from, to: parsed.to } };
}

export function boardWindowNote(window: BoardWindow): string {
  return (
    `Errors are counted from ${window.from.slice(0, 10)} to ${window.to.slice(0, 10)} (UTC): the people who hit ` +
    'each one in that range. An error nobody hit in that range is not on the board; send an earlier from to see older ones.'
  );
}

export interface BoardResponse {
  /** The clock every "reported" phrase was composed against. */
  as_of: string;
  /** The window the errors half was read over. */
  window: BoardWindow;
  window_note: string;
  /** How the pending queue is ordered, in words. */
  ranking: string;
  /** How many pending rows are shown before the rest go behind the disclosure. */
  visible_limit: number;
  /** Has the morning briefing ever run for this workspace? An empty board says
   *  "nothing is waiting on you" or "nobody has looked yet" depending on it. */
  briefed: boolean;
  pending: BoardRow[];
  overflow: BoardRow[];
  resolved: BoardRow[];
  /** Errors the platform or an installed app owns — after the site's own. */
  not_yours_to_fix: BoardRow[];
  not_yours_note: string;
}

type Db = Awaited<ReturnType<typeof getDb>>;

/**
 * MCP usability story 11 — a browser driver's own evaluate (Playwright, Puppeteer, a DevTools session) in
 * the latest stack: our test harness probing the site ("Error: E3 lead-up probe", 12 runs in production),
 * or a bot. No visitor met it, so it is not on the board. The evaluated script has no address, so the
 * frame reads "eval at evaluate (:311:30)" — a site's own function named evaluate carries its file's URL.
 */
const DRIVER_FRAME = /eval at evaluate \(:\d+:\d+\)|__(?:puppeteer|playwright)_evaluation_script__|^pptr:/;
export const isDriverProbe = (frames: ReadonlyArray<Record<string, unknown>> | null | undefined): boolean =>
  (frames ?? []).some((f) => [f.fn, f.file].some((v) => typeof v === 'string' && DRIVER_FRAME.test(v)));

export async function readBoard(db: Db, workspaceId: string, window: BoardWindow, asOf: string): Promise<BoardResponse> {
  const [issues, digest, items] = await Promise.all([
    db.issueGroups(
      workspaceId,
      { from: window.from, to: window.to, includeInternal: false, source: null, campaign: null },
      BOARD_ERROR_LIMIT,
    ),
    db.latestDigest(workspaceId),
    listBoardItems(db.rawDriver(), workspaceId),
  ]);
  const board = buildBoard({ issues: issues.filter((i) => !isDriverProbe(i.frames)), digest, items, nowMs: Date.parse(asOf) });
  return {
    as_of: asOf,
    window,
    window_note: boardWindowNote(window),
    ranking: RANKING_RULE,
    visible_limit: BOARD_PENDING_VISIBLE,
    briefed: digest !== null,
    pending: board.pending,
    overflow: board.overflow,
    resolved: board.resolved,
    not_yours_to_fix: board.not_yours_to_fix,
    not_yours_note: NOT_YOURS_NOTE,
  };
}
