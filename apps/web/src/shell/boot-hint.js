// C7 (docs/design/SPEED-SCALE-BUILD.md) — "THIS BROWSER WAS SIGNED IN LAST TIME".
//
// The session cookie is HttpOnly, so the page cannot tell a returning owner
// from a first visit until /api/auth/session answers. This one-line hint can:
// the dashboard writes it once someone is in, sign-out and a "nobody is in"
// answer delete it. With it, the shell starts the dashboard and its first reads
// alongside the session check (AuthShell.jsx); without it nothing account-gated
// leaves before the check, so the sign-in screen is refused nothing (MVP S1).
//
// It holds the workspace a bare /app lands on, a workspace id and nothing else:
// no numbers, no name, no email (Q15 keeps data in memory only). Every touch
// survives a storage that throws (a private window, blocked site data).
const KEY = 'cvl_boot';
const WS_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

const browserStore = () => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

/** `{ ws }` when this browser was signed in last time (ws null when unknown), else null. */
export function readBootHint(store = browserStore()) {
  try {
    const raw = store?.getItem(KEY);
    if (!raw) return null;
    const ws = JSON.parse(raw)?.ws;
    return { ws: typeof ws === 'string' && WS_SHAPE.test(ws) ? ws : null };
  } catch {
    return null;
  }
}

export function rememberBoot(ws, store = browserStore()) {
  try {
    store?.setItem(KEY, JSON.stringify({ ws: typeof ws === 'string' && WS_SHAPE.test(ws) ? ws : null }));
  } catch {
    // Nothing kept: the next load is serial, as before.
  }
}

export function forgetBoot(store = browserStore()) {
  try {
    store?.removeItem(KEY);
  } catch {
    // Nothing to forget.
  }
}
