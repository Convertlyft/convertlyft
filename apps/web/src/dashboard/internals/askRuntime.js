import * as React from 'react';
import { useExternalStoreRuntime } from '@assistant-ui/react';
import { routeQuestion, suggestQuestions } from './chatRouter';
import { buildAnswer } from './chatAnswer';
import useAskShare from './askShare';
import { askPageMap, askTurn, forgetMemory, listConversations, listMemory, manageThread, readSettledThread, readThread, searchConversations } from './askApi';
import { useAskSearch } from './askSearch';
import { useAskMemory } from './useAskMemory';
import { pendingTurn, reduceFrame, toView } from './askFrames';
import { createSendQueue } from './askQueue';

// Ask's protocol, behind an assistant-ui external store.
//
// THE SHELL IS ASSISTANT-UI; THE FRAMES STAY OURS. The library owns what every
// chat surface owns — the viewport scroll, the composer, the message list, the
// running state — and this hook owns everything it cannot know: the SSE frames
// (reduced in `askFrames.js`: `status`, `step`, `meta`, `text`, `citation`,
// `note`, `related`, `refused`, `done`), the refusal that withdraws painted
// text, the settle-read after Stop, the deterministic router lane, the share
// link and the thumbs, and the turn rows the server stores. The store items
// are OUR turn objects; `convertMessage` is the entire translation.
//
// WHAT ANSWERS. A model on the owner-locked roster, routed through the connect
// service: it picks which readings to run, the SERVER runs them, and the model
// narrates over the typed result. It never produces a figure — an answer
// containing a digit the model typed itself is withheld whole, enforced in
// code (apps/connect-server/lib/ask-gate.ts), not asked for in a prompt.
//
// THE SECOND LANE IS STILL HERE AND STILL REAL. When no model is configured,
// the deterministic router answers instead — a keyword match against findings
// the insight engine already wrote. It cannot write prose and cannot invent
// anything, and every turn records which lane answered it.

/**
 * A router-lane answer, flattened to the one text a thread stores.
 *
 * Every figure here is copied out of the row the engine computed — nothing on
 * this path does arithmetic.
 */
function flatten(answer) {
  const lines = [answer.lead];
  for (const block of answer.blocks ?? []) {
    lines.push('');
    lines.push(block.title);
    if (block.body) lines.push(block.body);
    if (block.fix) lines.push(`What to do: ${block.fix}`);
    for (const row of block.evidence ?? []) lines.push(`${row.name}: ${String(row.value)}`);
    if (block.provenance) lines.push(block.provenance);
    if (block.limit) lines.push(block.limit);
  }
  if (answer.limit) {
    lines.push('');
    lines.push(answer.limit);
  }
  return lines.join('\n');
}

/**
 * Turn → the two messages assistant-ui renders it as.
 *
 * The full turn rides along on the assistant message's metadata, so the
 * message component can render what no chat library has a slot for: the
 * citations, the refusal, the cannot-measure lines, the spend.
 */
function toMessage(item) {
  const t = item.turn;
  if (item.role === 'user') {
    return {
      id: item.key,
      role: 'user',
      content: [{ type: 'text', text: t.question }],
      metadata: { custom: { turn: t } },
    };
  }
  const text = t.status === 'refused' ? '' : (t.answer ?? '');
  return {
    id: item.key,
    role: 'assistant',
    content: text === '' ? [] : [{ type: 'text', text }],
    status:
      t.status === 'streaming' ? { type: 'running' } : { type: 'complete', reason: 'stop' },
    metadata: {
      custom: { turn: t },
      // THE THUMB, REHYDRATED FROM THE ROW, so a reopened thread shows what
      // the owner already said about the answer.
      ...(t.feedback === 1 || t.feedback === -1
        ? { submittedFeedback: { type: t.feedback === 1 ? 'positive' : 'negative' } }
        : {}),
    },
  };
}

/**
 * `entry` — WHERE A QUESTION ASKED THROUGH THIS RUNTIME STARTED (D13a). One
 * runtime serves the Ask page and the floating pane, so the door cannot be read
 * off the runtime itself; the surface that mounted it says which (`askEntry.js`
 * decides, `askShell.js` passes it). The server re-checks the label and refuses
 * `mcp` from a browser.
 */
export default function useAskRuntime(ws, data, pageContext = null, entry = null) {
  const [conversations, setConversations] = React.useState([]);
  const [activeId, setActiveId] = React.useState(null);
  const [turns, setTurns] = React.useState([]);
  const [busy, setBusy] = React.useState(false);
  const [meta, setMeta] = React.useState({ available: null, modeLine: '', coverage: '', stopLine: '', mappedPages: null });
  const [serviceDown, setServiceDown] = React.useState(false);
  // CVL-768: true only once The Chat's own list answered. A site switched on per site has The Chat off (503), and a
  // question must go to the pane's runner instead (RoomSwitch, Home's box); unknown counts as off.
  const [chatOn, setChatOn] = React.useState(false);
  // NOT THE OWNER. A 401/403 from the ask routes disables the composer and
  // says why, in the server's words when the body carries a sentence.
  const [denied, setDenied] = React.useState(null);
  const abortRef = React.useRef(null);

  // The latest turns and thread, readable from callbacks the store holds.
  const turnsRef = React.useRef(turns);
  turnsRef.current = turns;
  const activeRef = React.useRef(activeId);
  activeRef.current = activeId;

  /** Reloads the rail and the mode/coverage lines. Returns the rows, because a
   *  turn that ended without a `done` frame needs to find the thread the server
   *  just opened for it. */
  // FINDING A THREAD (T5.1) — two stages, the second may fail without the
  // first; all of it in askSearch.js. `rows` is null when nobody is searching.
  const found = useAskSearch({ ws, search: searchConversations });
  // WHAT ASK REMEMBERS (T4.3) — loaded with the workspace, re-read after a turn.
  const memory = useAskMemory({ ws, list: listMemory, forget: forgetMemory });

  const refreshList = React.useCallback(async () => {
    if (!ws) return null;
    const res = await listConversations(ws);
    if (res.status === 0) {
      setServiceDown(true);
      return null;
    }
    setServiceDown(false);
    if (res.status === 401 || res.status === 403) {
      setDenied(deniedLine(res.body));
      return null;
    }
    if (res.status !== 200 || !res.body) {
      setChatOn(false);
      // CVL-661: on a site switched on per site The Chat's list route is off (503 ask_off: CVL_ASK_ENABLED unset), so
      // the page map the "looking at" chip reads comes from the per-site answer instead.
      const mappedPages = await askPageMap(ws);
      if (mappedPages) setMeta((m) => ({ ...m, mappedPages }));
      return null;
    }
    setDenied(null);
    setChatOn(true);
    const rows = res.body.conversations ?? [];
    setConversations(rows);
    setMeta({
      available: Boolean(res.body.model_available),
      modeLine: res.body.mode_line ?? '',
      coverage: res.body.coverage ?? '',
      // WHAT STOP DOES, from the one place that says it. The page used to
      // carry its own copy of that sentence and the copy went false on the
      // deploy.
      stopLine: res.body.stop_line ?? '',
      // D2 — the pages Ask can read, so the chip is the server's promise.
      mappedPages: res.body.mapped_pages ?? null,
    });
    return rows;
  }, [ws]);

  // A new workspace is a different site, so nothing from the last one carries
  // over — but the threads are not lost, they are the other site's and stay
  // there.
  React.useEffect(() => {
    setConversations([]);
    setActiveId(null);
    setTurns([]);
    refreshList();
  }, [ws, refreshList]);

  const openThread = React.useCallback(
    async (id) => {
      setActiveId(id);
      setTurns([]);
      const res = await readThread(ws, id);
      if (res.status === 200 && res.body) setTurns((res.body.turns ?? []).map(toView));
    },
    [ws],
  );

  const suggestions = React.useMemo(
    () => [
      ...suggestQuestions(data),
      // The one-click reports. They ask the agent in words; the agent answers
      // with the approval card, and the owner presses. One flow, no second
      // surface to learn.
      { surface: null, text: 'Generate my weekly SEO report' },
      { surface: null, text: 'Generate my weekly paid-media report' },
    ],
    [data],
  );

  /** The deterministic lane: answered here, from findings already on the page,
   *  then recorded so both lanes leave the same trail. */
  const askLocally = React.useCallback(
    async (text, conversationId, door = null) => {
      const answer = flatten(buildAnswer(routeQuestion(text, data)));
      const res = await manageThread(ws, {
        action: 'record',
        question: text,
        answer,
        // THE DOOR OVERRIDES THE PAGE'S LABEL HERE TOO (D13a). It did not, and
        // the streaming lane a few lines down always did — so every question
        // this lane could answer was filed under the page's default instead of
        // the door it came through. Measured 2026-09-24: a send from the Home
        // composer recorded `pane`, because `entryFor('home')` is `pane` and
        // the explicit `home` was dropped. Not merely missing — wrong.
        ...(door ?? entry ? { entry: door ?? entry } : {}),
        ...(conversationId ? { id: conversationId } : {}),
      });
      if (res.status !== 200 || !res.body) {
        setServiceDown(res.status === 0);
        return null;
      }
      setActiveId(res.body.conversation_id);
      setTurns((prev) => [
        ...prev,
        {
          ...pendingTurn(res.body.turn_id, text),
          answer,
          status: 'ready',
          mode: 'router',
          modeLine: meta.modeLine,
          costUsd: 0,
        },
      ]);
      return res.body.conversation_id;
    },
    [data, entry, meta.modeLine, ws],
  );

  const doAsk = React.useCallback(
    async (text, surface, conversationId, answering = null, door = null) => {
      const convo = conversationId ?? activeRef.current;
      setBusy(true);
      try {
        if (meta.available === false) {
          const id = await askLocally(text, convo, door);
          if (id) await refreshList();
          return;
        }
        const key = `pending:${Date.now()}`;
        setTurns((prev) => [...prev, pendingTurn(key, text)]);
        const patch = (change) =>
          setTurns((prev) => prev.map((t) => (t.id === key ? { ...t, ...change(t) } : t)));

        const controller = new AbortController();
        abortRef.current = controller;
        let completed = false;
        const res = await askTurn(
          ws,
          {
            question: text,
            ...(surface ? { surface } : {}),
            ...(convo ? { conversationId: convo } : {}),
            // THE ANSWER TO A QUESTION A PRIOR TURN ASKED (T5.2), named by that
            // turn's id. The text is also the question, so an engine that does
            // not know `answering` still gets a message it can answer.
            ...(answering ? { answering } : {}),
            // WHERE THE PERSON IS STANDING — validated server-side against an
            // allowlist; steers which readings run.
            ...(pageContext ? { context: pageContext } : {}),
            // WHICH DOOR THIS CAME THROUGH (D13a). A label, never a figure.
            ...(door ?? entry ? { entry: door ?? entry } : {}),
          },
          {
            signal: controller.signal,
            // The protocol lives in askFrames.js; this only applies each
            // frame's patch to the turn it belongs to.
            onFrame: ({ event, data: frame }) => {
              if (event === 'done') {
          completed = true;
          // A turn may have kept a note (T3.3); the panel re-reads rather than guesses.
          void memory.refresh();
        }
              patch((t) => reduceFrame(t, event, frame));
            },
          },
        );
        if (res.status === 0) setServiceDown(true);
        if (res.status === 401 || res.status === 403) {
          setDenied(deniedLine(res.body));
          setTurns((prev) => prev.filter((t) => t.id !== key));
          return;
        }
        if (res.body?.conversation_id) setActiveId(res.body.conversation_id);
        // A router-lane deferral: the service has no model key, so the
        // deterministic answer is written here and recorded against the thread
        // the turn already opened.
        if (res.body?.defer_to_router) {
          setTurns((prev) => prev.filter((t) => t.id !== key));
          await askLocally(text, res.body.conversation_id, door);
          setMeta((m) => ({ ...m, available: false, modeLine: res.body.mode_line ?? m.modeLine }));
        }
        if (completed) {
          // SETTLED THE MOMENT `done` LANDS. Measured on staging 2026-08-30:
          // `busy` held through the rail refresh kept Stop painted and Enter
          // dead for ~1.4 s after the last paint. Release first, refresh after.
          setBusy(false);
          await refreshList();
          return;
        }
        const listed = await refreshList();
        // STOPPED, OR THE CONNECTION DROPPED. No `done` frame arrived, so the
        // page is holding a half-painted turn it cannot describe — and the
        // SERVER is still writing the real one. Stop closes the stream this
        // page reads; it does not cancel the turn, which runs to the end, is
        // stored whole and has its true cost recorded. So the page says what
        // happened in the server's own words, then re-reads until the row
        // settles — `busy` holds until that settle-read resolves.
        const id = convo ?? listed?.[0]?.id ?? activeRef.current;
        if (id) {
          patch(() => ({ statusLine: meta.stopLine }));
          setActiveId(id);
          const settled = await readSettledThread(ws, id);
          if (settled.status === 200 && settled.body) {
            setTurns((settled.body.turns ?? []).map(toView));
          }
        }
      } finally {
        abortRef.current = null;
        setBusy(false);
      }
    },
    [askLocally, entry, meta.available, meta.stopLine, pageContext, refreshList, ws],
  );

  // ONE SEND AT A TIME, NONE DROPPED — serialized, same-text double-press deduped (askQueue.js).
  const queueRef = React.useRef(null);
  if (queueRef.current === null) queueRef.current = createSendQueue();
  const ask = React.useCallback((question, surface = null, conversationId, answering = null, door = null) => {
    const text = String(question ?? '').trim();
    // `door` OVERRIDES THE PAGE'S OWN LABEL for one send (D13a). A feed card
    // sits on the Ask page, so the page would call it `nav`; the card is a
    // different door into the same room and has to count as one.
    return text
      ? queueRef.current.push(text, () => doAsk(text, surface, conversationId, answering, door))
      : Promise.resolve();
  }, [doAsk]);

  const stop = React.useCallback(() => {
    abortRef.current?.abort();
  }, []);

  /** Renamed from the rail's dialog — the title arrives already typed. */
  const rename = React.useCallback(
    async (row, title) => {
      const next = String(title ?? '').trim();
      if (!next || next === row.title) return;
      await manageThread(ws, { action: 'rename', id: row.id, title: next });
      await refreshList();
    },
    [refreshList, ws],
  );

  /** One turn patched in place, wherever it sits in the thread. */
  const patchTurn = React.useCallback((id, change) => {
    setTurns((prev) => prev.map((t) => (t.id === id ? { ...t, ...change } : t)));
  }, []);

  // Sharing an answer and the thumb on it live in `askShare.js` — see its
  // header for why that is a seam and not a filing decision.
  const { share, revokeShare, resolveShareTarget, feedback } = useAskShare({ ws, patchTurn, turnsRef });

  const archive = React.useCallback(
    async (row) => {
      await manageThread(ws, { action: 'archive', id: row.id });
      if (row.id === activeId) {
        setActiveId(null);
        setTurns([]);
      }
      await refreshList();
    },
    [activeId, refreshList, ws],
  );

  const newThread = React.useCallback(() => {
    setActiveId(null);
    setTurns([]);
  }, []);

  // The store: each turn as its question and its answer, in order. Item
  // identity is `turnId:role`, which is stable across streaming patches.
  const items = React.useMemo(
    () =>
      turns.flatMap((t) => [
        { key: `${t.id}:q`, role: 'user', turn: t },
        { key: `${t.id}:a`, role: 'assistant', turn: t },
      ]),
    [turns],
  );

  // THE FOLLOW-UPS THE LAST ANSWER OFFERED, handed to assistant-ui as its
  // suggestions so the thread renders them through its own primitive. Older
  // turns keep theirs on the turn and the message renders those itself.
  const lastRelated = React.useMemo(() => {
    const last = turns[turns.length - 1];
    if (!last || !(last.status === 'ready' || last.status === 'truncated')) return [];
    return (last.related ?? []).map((prompt) => ({ prompt, title: prompt }));
  }, [turns]);

  const runtime = useExternalStoreRuntime({
    isRunning: busy,
    isDisabled: serviceDown || Boolean(denied),
    messages: items,
    suggestions: lastRelated,
    convertMessage: toMessage,
    adapters: {
      feedback: {
        submit: ({ message, type }) => {
          const id = message?.metadata?.custom?.turn?.id;
          if (id) feedback(id, type === 'positive' ? 1 : -1);
        },
      },
    },
    onNew: async (message) => {
      const text = (message.content ?? [])
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('\n');
      await ask(text);
    },
    // REGENERATE RE-ASKS THE LAST TURN ONLY, in the same thread. Re-asking
    // from the middle would answer with context the original never had, and
    // the two answers would then differ for a reason nobody could see.
    onReload: async () => {
      const last = turnsRef.current[turnsRef.current.length - 1];
      if (last) await ask(last.question, null, activeRef.current);
    },
    onCancel: async () => stop(),
  });

  return {
    runtime, ws, // §4.3: the page runs a paid pull with the owner's own session.
    busy,
    serviceDown,
    chatOn,
    denied,
    meta,
    suggestions,
    conversations,
    activeId,
    send: ask,
    memory: memory.notes,
    memoryFailed: memory.failed,
    forget: memory.remove,
    refreshMemory: memory.refresh,
    search: found.onSearch,
    searchQuery: found.query,
    searchRows: found.rows,
    searchCapped: found.capped,
    searchWarning: found.warning,
    openThread,
    newThread,
    rename,
    archive,
    share,
    revokeShare,
    resolveShareTarget,
    feedback,
  };
}

/** The sentence a 401/403 body carries, when it carries one; else `true` so
 *  the surface falls back to its own owner-only line. */
function deniedLine(body) {
  for (const key of ['line', 'message', 'reason']) {
    const v = body?.[key];
    if (typeof v === 'string' && v.trim().length > 20) return v.trim();
  }
  return true;
}
