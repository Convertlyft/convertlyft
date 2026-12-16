// D8 / D8a / D12 — ASK HOME, DECIDED WITHOUT A DOM.
//
// THE OWNER'S WORDS ON THE MOCKUP: "lots of padding on the side, not slick".
// Measured at 1745px, a centred column left about 390px of dead canvas on each
// side — while the conversation screen carried a permanent memory column AND a
// permanent history rail, which is three columns for one question (F8).
//
// So Ask home uses the width in two zones, and the conversation screen gives
// both standing columns back to the answer.

/** Below this the two zones stack. 980 is the mockup's own breakpoint: the
 *  left zone needs a readable composer and the right zone is 380px, and under
 *  ~980 one of them has to give up more than it can afford. */
export const HOME_TWO_ZONE_AT = 980;

/** The right zone: Pinned, and "What Ask knows", level with the headline. */
export const RIGHT_ZONE = 380;

/** @param {number} width @returns {'two-zones' | 'one-column'} */
export function homeLayout(width) {
  return width >= HOME_TWO_ZONE_AT ? 'two-zones' : 'one-column';
}

/**
 * ONE SCROLLING REGION PER SCREEN.
 *
 * Measured on the rendered page, 2026-09-25, with the feed holding 18 cards.
 * Ask home's column was `calc(100vh - 140px)` tall and held TWO flex children
 * that could both give height back: the front door, which clips its own
 * overflow, and the home slots, which carried a scroller of their own. An
 * overflow is taken out of every child that can give, so it was taken out of
 * both — the thread root went 508px to 90px, the headline was clipped
 * mid-glyph, the composer was sliced in half, and the "Latest" pill, anchored
 * to the bottom of what was now a 90px root, was painted ACROSS the headline.
 * Three scrollbars stood side by side on one screen.
 *
 * A locked height buys exactly one thing: a composer docked under a transcript
 * that scrolls. Ask home has no transcript, so it does not buy it. It is a
 * page — greeting, field, then what changed — read top to bottom in the
 * shell's own scroller.
 *
 * The phone is the one exception and it is not a hedge: there the composer is
 * the last row in both states, so the column stays locked and exactly ONE
 * child inside it — the slots, never the front door — is allowed to scroll.
 *
 * @param {boolean} hasConversation @returns {'locked' | 'page'}
 */
export function homeScroll(hasConversation) {
  return hasConversation ? 'locked' : 'page';
}

/**
 * WHAT AN EMPTY SLOT SAYS.
 *
 * An empty list is never shown as a list. A feed with nothing in it reads as
 * "nothing changed", which is a claim nobody made, and a zero in it would be a
 * figure nobody measured. Every slot says what it is and what to do next.
 *
 * `knows` returns null on purpose: the "What Ask knows" panel shows its own
 * "+ Add" and no count line when it holds nothing, so a sentence here would be
 * a second empty state on top of a control that already says it.
 *
 * @param {string} slot  feed | pins | threads | knows
 * @param {{ hasEvents?: boolean, lastVisit?: string, failed?: boolean }} [state]
 * @returns {string | null}
 */
export function emptyLine(slot, state = {}) {
  if (slot === 'feed') {
    // THE READ FAILING IS NOT THE SAME AS NOTHING HAVING CHANGED, and it is
    // checked first for that reason: showing "nothing new" over a failed read
    // is the page inventing a reassurance.
    if (state.failed) return "Couldn't load what changed · Try again";
    if (!state.hasEvents) return 'Nothing has reached us from this site yet — check the install';
    return state.lastVisit ? `Nothing new needs you since ${state.lastVisit}` : 'Nothing new needs you';
  }
  if (slot === 'pins') return 'Pin an answer to keep it here.';
  if (slot === 'threads') return 'Your threads will appear here. Ask anything above to get started.';
  return null;
}

/**
 * D14 — "Using N things you told Ask · Edit", under the composer.
 *
 * ONLY WHEN N >= 1. With nothing told, the line would be saying "using
 * nothing", which is noise on the one screen a new owner sees; the panel's own
 * "+ Add" is the invitation, and one invitation is enough.
 *
 * It counts the OWNER's notes only. What Ask noted on its own reaches a turn
 * through `cvl_recall` as it always did, and claiming it as something the
 * owner told Ask would be the product putting words in their mouth.
 */
export function usingLine(ownerNoteCount) {
  const n = Number(ownerNoteCount);
  if (!Number.isFinite(n) || n < 1) return null;
  return `Using ${n} ${n === 1 ? 'thing' : 'things'} you told Ask`;
}

/** The two groups the panel shows (D14). An `ask` row is anything not written
 *  by the owner, including a row from before the column existed — which was
 *  Ask's, because Ask was the only writer. */
export function groupNotes(notes) {
  const rows = Array.isArray(notes) ? notes : [];
  return {
    owner: rows.filter((n) => n?.author === 'owner'),
    ask: rows.filter((n) => n?.author !== 'owner'),
  };
}

/**
 * D16 — "Jump back in": the last three threads.
 *
 * THE SAME LIST THE RAIL READS, sliced. That list already excludes a pin's own
 * conversation (`not is_pin`, D6), which is the part that matters here: a pin
 * pressed weekly would otherwise offer the owner a conversation they never had.
 */
export function jumpBackIn(conversations) {
  return Array.isArray(conversations) ? conversations.slice(0, 3) : [];
}
