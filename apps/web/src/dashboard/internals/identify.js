// The app's own Convertlyft tag (scripts/dogfood-tag.mjs APP_PUBLIC_KEY, prod
// only) learns who is signed in, so the Convertlyft App workspace reads people,
// not anonymous visitors. The user id, never the email: the id is enough to
// join a person's sessions and keeps their address out of the event stream.
//
// The tag loads `defer` and hands its API over later, so this waits for
// window.convertlyft. ponytail: a short poll, not a ready-callback — the tag
// has none, and one identify per page load is all this needs.

/** Never throws, never rejects. No tag (staging, local) = nothing happens.
 *  @param {{ user_id?: string | null, email?: string | null } | null | undefined} session
 *  @param {{ win?: { convertlyft?: { identify?: (id: string) => void } }, tries?: number, waitMs?: number }} [opts] */
export async function identifySignedIn(session, { win = /** @type {any} */ (window), tries = 20, waitMs = 500 } = {}) {
  const id = session?.user_id;
  if (typeof id !== 'string' || !id) return;
  for (let i = 0; i < tries; i += 1) {
    const api = win.convertlyft;
    if (api && typeof api.identify === 'function') {
      try {
        api.identify(id);
      } catch {
        /* the tag's own fault must never reach the app */
      }
      return;
    }
    await new Promise((r) => setTimeout(r, waitMs));
  }
}
