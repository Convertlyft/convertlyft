// The recording player copied from the product (rec-player.html, rec-player.js; packages/tracker/src/rec-player.ts there),
// mounted in a frame on this page. It talks by postMessage only, to and from this same origin:
//   in:  { type: 'load', uploads, at }  { type: 'seek', t }  { type: 'play' | 'pause' }  { type: 'speed', speed }  { type: 'skip', on }
//        { type: 'heatmap', seq, uploads, path, elements, mode?: 'scroll', reach? }
//   out: { type: 'alive' }  { type: 'ready', timeline }  { type: 'time', t, playing }  { type: 'heatmap-ready', seq, found, total, … }
//        { type: 'scroll-hover', share }  { type: 'failed', error }
// The recorded page is drawn inside the player in a frame that runs no script, so nothing a recording carries can run here.

/** A player frame in `box`. `on(msg)` hears every message the player sends; `send(msg)` waits until it is alive. */
export function mountPlayer(box, on, title = 'The recorded page') {
  const frame = document.createElement('iframe');
  frame.className = 'pl-frame';
  frame.title = title;
  frame.referrerPolicy = 'no-referrer';
  frame.src = 'rec-player.html';
  let alive = null;
  const waiting = [];
  const hear = (event) => {
    if (event.source !== frame.contentWindow || event.origin !== location.origin) return;
    const msg = event.data ?? {};
    if (msg.type === 'alive') {
      alive = event.source;
      for (const m of waiting.splice(0)) alive.postMessage(m, location.origin);
    }
    on(msg);
  };
  addEventListener('message', hear);
  box.replaceChildren(frame);
  return {
    frame,
    send(msg) { if (alive && alive === frame.contentWindow) alive.postMessage(msg, location.origin); else waiting.push(msg); },
    stop() { removeEventListener('message', hear); frame.remove(); },
  };
}

/** One visit's recording from this workbench (rec.mjs): the answer, or an Error carrying the server's words. */
export async function fetchRecording(ws, session) {
  const r = await fetch(`/api/rec?ws=${encodeURIComponent(ws)}&session=${encodeURIComponent(session)}`);
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(b.error || 'The workbench is not answering.');
  return b;
}
