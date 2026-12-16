// R3 — WHERE THE VIEW GOES, decided here so it can be asserted without a DOM.
//
// WHAT WAS WRONG. The viewport auto-scrolled to the BOTTOM when a turn
// finished. On anything shorter than the screen the bottom is past the answer,
// so the one thing the person waited for scrolled itself out of sight the
// moment it arrived. The fix is not "stop scrolling" — while an answer is
// being written, following it is right — it is to land at the START OF THE
// ANSWER when the turn ends.

import { LOOK_C } from '../../shared-theme/lookC';

/**
 * Where the viewport should be, given the newest turn.
 *
 *   follow        the answer is still being written; keep up with it
 *   answer-start  it finished; put the first line of the answer at the top
 *   none          there is no turn to land on, so nothing moves
 *
 * `truncated` lands like `ready`: the text that exists stands, and the note
 * saying the tail is missing is under it, where the reader will reach it.
 *
 * @param {{ status?: string, turnId?: string | null }} input
 */
export function landingTarget({ status, turnId }) {
  if (!turnId) return { to: 'none', turnId: null };
  if (status === 'ready' || status === 'truncated') return { to: 'answer-start', turnId };
  return { to: 'follow', turnId };
}

/** The pill's gap from the bottom of the conversation (AskPane.jsx places it there). */
export const LATEST_GAP = 8;
/**
 * CVL-661 follow-up (owner's UX pass, 3 Nov 2026): the pill sat on the answer's last line a few px short of the
 * bottom. ONE number is both the room the pane keeps at the end of a conversation (AskPane.jsx) and how much must sit
 * below the view before the pill shows: the pill's height and a gap on each side. So, hidden, the last line is whole
 * on screen (only the room is below it); shown, the last line is below the view, never under the pill. The room is
 * always there, so nothing moves when the pill comes and goes, and the pane never scrolls by itself.
 */
export const LATEST_ROOM = parseFloat(LOOK_C.tap) + 2 * LATEST_GAP;

/**
 * Whether the "↓ Latest" pill has anything to offer.
 *
 * Only when the conversation itself, not just the room kept at its end, sits below the viewport. A pill that is
 * always there is furniture, and one that offers to scroll to where you already are is worse than furniture.
 *
 * @param {{ scrollTop: number, clientHeight: number, scrollHeight: number }} view
 */
export function showLatest({ scrollTop, clientHeight, scrollHeight }) {
  return scrollHeight - (scrollTop + clientHeight) > LATEST_ROOM;
}
