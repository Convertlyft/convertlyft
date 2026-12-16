// Ask's calls to the connect service.
//
// THE PLAIN ONES reuse `connectCall` — same "service isn't running" state
// (status 0) every other card already speaks. Authorization is the `__Host-cvl_account`
// cookie the browser sends with the request; nothing here carries a credential.
// The streamed ones — the owner's turn, and the anonymous guide lane the
// marketing widget uses — need the response body as it arrives rather than
// parsed at the end, so they share one reader below.
//
// THE PATHS ARE STRING LITERALS ON PURPOSE. scripts/tests/420 and 421 and
// verify-deploy scrape `/connect/…` out of this source to prove each one is
// routed and probed; a path built from pieces is a path those gates cannot see.
//
// STREAMING IS A PREFERENCE, NOT A REQUIREMENT. The route answers plain JSON
// unless the request asks for `text/event-stream`, and this client falls back to
// reading the whole body when the first frame does not arrive in time. So the
// worst case in production — a platform that buffers the response — is "the
// answer appears all at once", never "the page hangs". That matters because SSE
// through the Vercel delegate is the one part of this that has not been proved
// on the live site.

import { CONNECT_BASE } from './channels-logic';
import { connectCall } from './connect-call';

/** How long to wait for the first streamed frame before reading the body as one
 *  JSON answer instead. Long enough for a routing round-trip and the reads it
 *  triggers; short enough that a buffering proxy is not a blank screen. */
export const FIRST_FRAME_TIMEOUT_MS = 25_000;

export async function listConversations(ws) {
  return connectCall(`/connect/ask/list?ws=${ws}`);
}

/** CVL-661: the server's page map from the per-site answer (GET /connect/ask/on?ws=), for a site switched on per site,
 *  where The Chat's list route is off. Null unless the site is on and the map came with it. */
export async function askPageMap(ws) {
  const res = await connectCall(`/connect/ask/on?ws=${encodeURIComponent(ws)}`);
  return res.status === 200 && res.body?.on === true && Array.isArray(res.body.mapped_pages) ? res.body.mapped_pages : null;
}

/** Find a thread by a literal phrase (T5.1). Titles by default; `deep` also
 *  reads every turn's question and answer. Same route as the list — a third
 *  path segment 404s on the live site — so it inherits the owner check. */
export async function searchConversations(ws, q, deep = false) {
  const query = encodeURIComponent(String(q ?? '').trim());
  return connectCall(`/connect/ask/list?ws=${ws}&q=${query}${deep ? '&deep=1' : ''}`);
}

/** What Ask remembers about this workspace (T4.1), and the one way to make it
 *  forget (T4.2). One route, two methods; owner-gated like the rest. */
export async function listMemory(ws) {
  return connectCall(`/connect/ask/memory?ws=${ws}`);
}

export async function forgetMemory(ws, id) {
  return connectCall(`/connect/ask/memory?ws=${ws}&id=${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function readThread(ws, id) {
  return connectCall(`/connect/ask/thread?ws=${ws}&id=${id}`);
}

/**
 * How many times to re-read a thread whose last turn is still being written,
 * and how long to leave between reads.
 *
 * STOP DOES NOT CANCEL THE TURN. Vercel does not tell a Node function that its
 * caller hung up, so pressing Stop closes the stream this page is reading and
 * leaves the model writing — the answer completes, is stored whole, and its
 * real cost is recorded. Reading the row once, immediately, catches it
 * mid-write and paints the empty answer it holds at that instant. That blank
 * box is the defect. The page waits for the row to settle instead.
 *
 * The ceiling is short on purpose: this runs while the person is looking at a
 * half-painted answer, and a page that waits a minute for a row that is never
 * going to settle is its own defect.
 */
export const SETTLE_READS = 10;
export const SETTLE_DELAY_MS = 1_500;

/** True while the newest turn in a thread is still being written. */
function stillWriting(res) {
  const turns = res?.status === 200 ? res.body?.turns : null;
  if (!Array.isArray(turns) || turns.length === 0) return false;
  return turns[turns.length - 1].status === 'streaming';
}

/** The thread, re-read until its last turn stops being written or we run out
 *  of patience. Returns the last answer we got either way — a row still marked
 *  `streaming` is the honest state, not a reason to return nothing. */
export async function readSettledThread(ws, id) {
  let res = await readThread(ws, id);
  for (let left = SETTLE_READS; left > 0 && stillWriting(res); left -= 1) {
    await new Promise((resolve) => setTimeout(resolve, SETTLE_DELAY_MS));
    res = await readThread(ws, id);
  }
  return res;
}

/** D5 — "Since you were last here". A read over rows already written; it
 *  spends nothing, so it is safe to call on every load. The zone rides on the
 *  query string because a feed read is not a turn and carries no page context. */
export async function readFeed(ws, timeZone) {
  const tz = timeZone ? `&tz=${encodeURIComponent(timeZone)}` : '';
  return connectCall(`/connect/ask/feed?ws=${ws}${tz}`);
}

/** Dismiss a card, or record that its action was applied. Nothing here applies
 *  anything by itself: the approval happened before this was called. */
export async function feedAction(ws, body) {
  return connectCall('/connect/ask/feed', { method: 'POST', body: { ws, ...body } });
}

/** D6 — the pinned grid. A READ of stored state: it runs nothing and spends
 *  nothing, so it is safe on every load. */
export async function listPins(ws, timeZone) {
  const tz = timeZone ? `&tz=${encodeURIComponent(timeZone)}` : '';
  return connectCall(`/connect/ask/pins?ws=${ws}${tz}`);
}

/** Create, open, refresh or unpin. `open` is the only one that can spend, and
 *  only when the server finds an event newer than the pin's last run. */
export async function pinAction(ws, body) {
  return connectCall('/connect/ask/pins', { method: 'POST', body: { ws, ...body } });
}

/** D15 — the projects behind the chips. A read; it runs nothing. */
export async function listProjects(ws) {
  return connectCall(`/connect/ask/projects?ws=${ws}`);
}

/** Create a project, delete one, or move a thread in or out. */
export async function projectAction(ws, body) {
  return connectCall('/connect/ask/projects', { method: 'POST', body: { ws, ...body } });
}

/** D13a — one row per workspace per day the app was opened. The server's
 *  UNIQUE makes a second call of the day a no-op, so this is safe to call on
 *  every load and says nothing the page needs to react to. */
export async function recordAppOpen(ws) {
  return connectCall('/connect/ask/open', { method: 'POST', body: { ws } });
}

export async function manageThread(ws, body) {
  return connectCall('/connect/ask/manage', { method: 'POST', body: { ws, ...body } });
}

/** A thumbs up (1), thumbs down (-1) or withdrawn (0) on one stored turn. */
export async function sendFeedback(ws, id, value) {
  return manageThread(ws, { action: 'feedback', id, value });
}

/** Mint or revoke the public link for one finished turn.
 *  `action` is 'create' → {token, url} or 'revoke' → {revoked:true}. */
export async function shareTurn(ws, id, action) {
  return connectCall('/connect/ask/share', { method: 'POST', body: { ws, action, id } });
}

/**
 * Parse the SSE wire format into `{ event, data }`.
 *
 * Frames are separated by a blank line, so a chunk boundary can land anywhere
 * and the tail is held until its blank line arrives — the same rule the server's
 * own gate follows for a partial citation.
 */
function parseFrames(buffer) {
  const frames = [];
  let rest = buffer;
  for (;;) {
    const end = rest.indexOf('\n\n');
    if (end === -1) break;
    const block = rest.slice(0, end);
    rest = rest.slice(end + 2);
    let event = 'message';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (data === '') continue;
    try {
      frames.push({ event, data: JSON.parse(data) });
    } catch {
      // A frame we cannot read is dropped rather than guessed at.
    }
  }
  return { frames, rest };
}

/**
 * Ask a question.
 *
 * `onFrame` is called for every frame as it arrives: `status`, `step`, `meta`,
 * `text`, `citation`, `note`, `related`, `refused`, `done`. `signal` is the Stop button, and it
 * stops the WAITING and nothing else: the turn runs to the end on the server,
 * is stored whole, and its real cost is recorded. So a stopped ask is not a
 * finished ask — it is one whose answer arrives in the thread a moment later,
 * which is what `readSettledThread` above is for.
 */
export async function askTurn(ws, body, { onFrame, signal } = {}) {
  return streamPost(`${CONNECT_BASE}/connect/ask/turn`, { ws, ...body }, { onFrame, signal });
}

/**
 * The anonymous guide lane — what Convertlyft is, how it works, what it costs
 * — for the widget on the marketing site. No workspace, no session, nothing
 * stored; the server rate-limits by network and answers 429 `{error:'quota'}`
 * or 503 `{error:'guide_off'}` before any model is asked. Same frames.
 */
export async function askGuide(question, { onFrame, signal } = {}) {
  return streamPost(`${CONNECT_BASE}/connect/ask/guide`, { question }, { onFrame, signal });
}

async function streamPost(url, body, { onFrame, signal } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch {
    return { status: 0, body: null };
  }

  if (!res.ok) {
    const parsed = await res.json().catch(() => null);
    return { status: res.status, body: parsed };
  }

  const streamed = (res.headers.get('content-type') ?? '').includes('text/event-stream');
  if (!streamed || !res.body) {
    const parsed = await res.json().catch(() => null);
    if (parsed && onFrame) onFrame({ event: 'done', data: parsed });
    return { status: res.status, body: parsed };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let last = null;
  let firstFrame = false;
  const deadline = setTimeout(() => {
    // The stream produced nothing readable in time. Cancelling here surfaces
    // the honest state rather than leaving a spinner on screen forever; the
    // turn itself is already recorded server-side either way.
    if (!firstFrame) reader.cancel().catch(() => {});
  }, FIRST_FRAME_TIMEOUT_MS);

  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      buffer += decoder.decode(step.value, { stream: true });
      const parsed = parseFrames(buffer);
      buffer = parsed.rest;
      for (const frame of parsed.frames) {
        firstFrame = true;
        if (frame.event === 'done') last = frame.data;
        if (onFrame) onFrame(frame);
      }
    }
  } catch {
    // Aborted by Stop, or the connection dropped. Whatever arrived stands.
  } finally {
    clearTimeout(deadline);
  }
  return { status: res.status, body: last };
}
