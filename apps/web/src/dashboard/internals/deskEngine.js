// CVL-942 — "AI at work": the AI engine typed words go to, when one is plugged in. Production plugs none in while
// the B2 engine is off (CVL-925), so typed words still start the room's three jobs; the local live harness plugs the
// B2 spike in (scripts/app-stills); CVL-925 item 5 plugs the real one in.
//
// An engine: (text, { dispatch, openSheet }) => Promise. `dispatch` takes the player's steps (deskShow.js showReducer);
// `openSheet({ name, panes })` opens a worksheet for the work (CVL-942: the owner's own screen only, never the site).

let engine = null;

/** @param {((text: string, io: { dispatch: (step: object) => void, openSheet: (req: { name?: string, panes?: string[] }) => void }) => Promise<void>) | null} fn */
export function setDeskEngine(fn) {
  engine = typeof fn === 'function' ? fn : null;
}

export const deskEngine = () => engine;
