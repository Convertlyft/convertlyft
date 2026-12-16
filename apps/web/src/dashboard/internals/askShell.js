import * as React from 'react';
import { useLiveJson } from './useLiveJson';
import { askBundle, loadAsk } from './askLoader';
import { askReady, askReadyNow, useAskOn } from './askSite';
import { CHIP_ROOM } from './askPane';
import { browserTimeZone, entryFor, shouldRecordOpen } from './askEntry';
import { connectCall } from './connect-call';
import { todosChanged } from './todoCount';
import { feedAction, listPins, listProjects, pinAction, projectAction, readFeed, recordAppOpen } from './askApi';
import { seoPlaceLabel } from '../seo/tabs';
import { todoTitle } from './todoView';

// ONE AGENT RUNTIME FOR THE WHOLE SHELL (2026-08-26). The floating launcher on
// every page and the #/ask page share it, so a thread started from the Errors
// page is the thread the Ask page shows. The insights payload feeds the
// deterministic lane and the starter chips, as it always did. Split from
// Dashboard.jsx at the 500-line ceiling.

// ASK SWITCHED OFF (askSwitch.js): `ask` comes back null, so the shell mounts
// no launcher and Home gets nothing that starts a turn, and the runtime, pins
// and projects make no reads. The feed and the day the app was opened are not
// Ask — Home shows the feed, and the open-day counts who comes back — so they
// run either way.
// `allowed`: this seat holds the Ask right (internals/seat.js, CVL-388 S7). Without it the feed,
// the open-day, pins and projects are not asked for: each would be refused (403/404) on every page.
// null = not known yet (the roster is loading): nothing is asked and the feed stays loading.
/**
 * @param {boolean} [enabled] a test's fixed answer; unset, the switches decide.
 * @param {boolean | null} [allowed] the seat holds ai_spend; null while the roster loads.
 */
export default function useAskShell(page, ws, params, range = null, enabled = undefined, allowed = true) {
  // Owner decision 1: the per-site switch, and the page never waits for it (review by Orch). The Ask runtime's hooks
  // live in AskRoot (below), which mounts once Ask is on for ANY of this person's sites and the Ask chunk is here: at
  // once on a VITE_ASK build, or when start-early already has the answer; otherwise when it arrives, after the first
  // paint. Each site's own answer then hands the runtime to the page or not; a site switched on after the load shows
  // Ask from the next one.
  const siteOn = useAskOn(ws, enabled === undefined && !!allowed);
  const [ready, setReady] = React.useState(askReadyNow);
  React.useEffect(() => {
    if (enabled !== undefined || ready) return undefined;
    let live = true;
    askReady().then((yes) => { if (live && yes) setReady(true); });
    return () => { live = false; };
  }, [enabled, ready]);
  const loadOn = enabled ?? ready;
  // CVL-876: Ask here also needs the seat's ai_spend, the right GET /connect/ask/list and /connect/ask/memory require
  // (requireRole); a build without VITE_ASK never even asks the per-site switch without it. Not known yet = not yet.
  const onHere = loadOn && (enabled ?? siteOn) && Boolean(allowed);
  const { data: askInsights, error: askInsightsError } = useLiveJson(ws ? `/insights?ws=${ws}` : null);
  // WHERE THE PERSON IS STANDING — page plus, where the URL names one, the
  // entity being looked at, plus the dashboard's own date range (2026-09-01:
  // "how many sessions this week" was answered three ways in four minutes
  // because the turn never knew it). The server validates all of it against
  // an allowlist; this only reports it. The Ask page carries the range too.
  const askContext = React.useMemo(() => {
    if (!page) return null;
    const rangeCtx = range?.from && range?.to ? { range: { key: range.key, from: range.from, to: range.to } } : {};
    // R1 — the owner's own zone rides on EVERY context, the Ask page's
    // included. The page used to send nothing at all unless it had a range;
    // it still shows dates, so it still needs the zone.
    const zoneCtx = browserTimeZone();
    const zone = zoneCtx ? { timeZone: zoneCtx } : {};
    if (page === 'ask') return { page, ...zone, ...rangeCtx };
    const entity = params.error
      ? `error group ${params.error}`
      : params.session
        ? `session ${params.session}`
        : params.path
          ? `the page ${params.path}`
          // S26 — the SEO room moved from nine tabs to four areas, and every
          // move now writes `area`/`view`. Reading `tab` alone left the
          // assistant with no idea where the person was standing the moment
          // they clicked anything; the old key still answers, for a bookmark
          // that has not been navigated yet.
          : page === 'seo' && (params.area || params.tab)
            ? `the ${seoPlaceLabel(params) ?? 'SEO'} view of SEO`
            : null;
    return { page, ...(entity ? { entity } : {}), ...zone, ...rangeCtx };
  }, [page, params, range?.key, range?.from, range?.to]);
  // WHICH DOOR A QUESTION WILL COME THROUGH (D13a). The page decides, because
  // the pane yields on #/ask and is the only other composer.
  // C5: the runtime is in the Ask chunk (askBundle.js), fetched only when Ask is on, and run by AskRoot (below).
  // CVL-876: the runtime mounts once Ask is on for ANY of this person's sites, so on a site where it is off here it gets
  // no site, and reads no threads (503 ask_off) and no memory (403) on every load.
  const askHost = { load: loadOn, onHere, args: [onHere ? ws : null, askInsights, askContext, entryFor(page)] };

  /**
   * THE APP WAS OPENED TODAY (D13a) — the denominator of "the share of days
   * that include an Ask question". Recorded here because this hook is mounted
   * exactly once by `Dashboard.jsx`, for the whole app, whatever page is
   * showing. Once per workspace, not once per render: the server's UNIQUE
   * makes a repeat free, but free is not the same as sent.
   *
   * IT IS NOT AWAITED AND NOTHING READS THE ANSWER. A failure here must never
   * be visible on a page the owner is trying to use — a missing row is one
   * uncounted day, and a broken dashboard is worse than an uncounted day.
   */
  const openedFor = React.useRef(null);
  React.useEffect(() => {
    if (!allowed || !shouldRecordOpen(ws, openedFor.current)) return;
    openedFor.current = ws;
    void recordAppOpen(ws);
  }, [ws, allowed]);

  /**
   * THE FEED (D5). Read once per workspace, and re-read after a decision —
   * never on a timer. It spends nothing, so a re-read is free, but a list that
   * moves under the owner's hand is a list nobody trusts.
   */
  const [feed, setFeed] = React.useState({
    cards: [], lastVisit: null, hasEvents: false, failed: false, loading: true,
  });
  const loadFeed = React.useCallback(async () => {
    if (!ws) return;
    if (allowed === null) return; // the roster has not said which seat this is yet: still loading
    // Not this seat's to read: said as that, never as a failed read.
    if (!allowed) {
      setFeed({ cards: [], lastVisit: null, hasEvents: false, failed: false, refused: true, loading: false });
      return;
    }
    const res = await readFeed(ws, browserTimeZone());
    setFeed(
      res.status === 200 && res.body
        ? {
            cards: res.body.cards ?? [],
            lastVisit: res.body.lastVisit ?? null,
            // WHETHER THE SITE HAS EVER SENT ANYTHING IS THE SERVER'S READING.
            // It decides between "check the install" and "nothing new needs
            // you", which are opposite things to tell an owner.
            hasEvents: res.body.hasEvents === true,
            failed: false,
            loading: false,
          }
        : // EVERY READ THAT DID NOT HAPPEN IS A READ THAT FAILED, INCLUDING A
          // REFUSAL. An earlier version excused 401 and 403 on the grounds
          // that the composer already names who may ask — and the slot then
          // fell through to `hasEvents: false` and told the owner their tag
          // was not installed. That is a claim about their site drawn from a
          // read nobody performed, which is worse than saying so twice.
          { cards: [], lastVisit: null, hasEvents: false, failed: true, loading: false },
    );
  }, [ws, allowed]);
  React.useEffect(() => {
    void loadFeed();
  }, [loadFeed]);

  /** Dismiss, optimistically — the row is already written by the time the
   *  card would have finished animating, and a failure re-reads the truth. */
  const dismissCard = React.useCallback(
    async (card) => {
      setFeed((f) => ({ ...f, cards: f.cards.filter((c) => c.id !== card.id) }));
      const res = await feedAction(ws, { card: card.id, action: 'dismiss' });
      if (res.status !== 200) await loadFeed();
    },
    [loadFeed, ws],
  );

  /** Ask the server to draft the change this card offers. It SPENDS — a model
   *  call, on the press, exactly as that action does everywhere else — and it
   *  applies nothing: the approval is a second, separate press. */
  const draftCard = React.useCallback(
    async (card, action) => {
      const res = await feedAction(ws, {
        card: card.id,
        action: 'draft',
        subject: action.subject,
        title: card.title,
      });
      return res.status === 200 ? res.body : { drafted: false, reason: null };
    },
    [ws],
  );

  /** Record an approval. "Add a to-do" first adds the card's title to What to do
   *  (POST /connect/todos/add); the approval is recorded only once that saved —
   *  D10's rule is that nothing applies on the first click, and nothing is
   *  recorded that did not happen. */
  const approveCard = React.useCallback(
    async (card, action) => {
      if (action.id === 'add-todo') {
        const added = await connectCall('/connect/todos/add', { method: 'POST', body: { ws, title: todoTitle(card.title), key: `feed:${card.id}` } });
        if (added.status !== 200) return { ok: false, reason: added.body?.error ?? null };
        todosChanged();
      }
      const res = await feedAction(ws, { card: card.id, action: 'approve', applied: action.label });
      if (res.status !== 200) return { ok: false, reason: res.body?.error ?? null };
      await loadFeed();
      return { ok: true };
    },
    [loadFeed, ws],
  );

  /**
   * THE PINNED GRID (D6). Read once per workspace and after any change to it.
   * Reading runs nothing, so this costs the same as any other list.
   */
  const [pins, setPins] = React.useState([]);
  const loadPins = React.useCallback(async () => {
    if (!ws || !onHere || !allowed) return;
    const res = await listPins(ws, browserTimeZone());
    if (res.status === 200 && res.body) setPins(res.body.pins ?? []);
  }, [ws, onHere, allowed]);
  React.useEffect(() => {
    void loadPins();
  }, [loadPins]);

  const pinActions = React.useMemo(
    () => ({
      create: async (prompt, page, rangeKey) => {
        const res = await pinAction(ws, { action: 'create', prompt, page, rangeKey });
        await loadPins();
        return res.status === 200;
      },
      open: async (pin) => {
        const res = await pinAction(ws, { action: 'open', id: pin.id, timeZone: browserTimeZone() });
        await loadPins();
        return res.body ?? null;
      },
      refresh: async (pin) => {
        const res = await pinAction(ws, { action: 'refresh', id: pin.id, timeZone: browserTimeZone() });
        await loadPins();
        return res.body ?? null;
      },
      unpin: async (pin) => {
        await pinAction(ws, { action: 'unpin', id: pin.id });
        await loadPins();
      },
    }),
    [loadPins, ws],
  );

  /**
   * D15 — THE PROJECTS, AND WHICH ONE IS OPEN. `null` is All, which is the
   * site itself and where a thread with no project lives.
   */
  const [projects, setProjects] = React.useState([]);
  const [openProject, setOpenProject] = React.useState(null);
  const loadProjects = React.useCallback(async () => {
    if (!ws || !onHere || !allowed) return;
    const res = await listProjects(ws);
    if (res.status === 200 && res.body) setProjects(res.body.projects ?? []);
  }, [ws, onHere, allowed]);
  React.useEffect(() => {
    void loadProjects();
    // A different site has different projects, and none of them is open yet.
    setOpenProject(null);
  }, [loadProjects]);

  const projectActions = React.useMemo(
    () => ({
      create: async (name, description) => {
        const res = await projectAction(ws, { action: 'create', name, description });
        await loadProjects();
        if (res.status === 200 && res.body?.project) setOpenProject(res.body.project.id);
        return res.status === 200;
      },
      move: async (threadId, projectId) => {
        await projectAction(ws, { action: 'move', threadId, id: projectId ?? undefined, projectId });
        return true;
      },
      remove: async (projectId) => {
        await projectAction(ws, { action: 'delete', id: projectId });
        await loadProjects();
        setOpenProject((open) => (open === projectId ? null : open));
      },
    }),
    [loadProjects, ws],
  );

  return {
    askHost,
    askInsights,
    askInsightsError,
    // The rows AND what can be done to them. One thing, handed over once.
    feed: { ...feed, reload: loadFeed, dismiss: dismissCard, approve: approveCard, draft: draftCard },
    pins: { rows: pins, ...pinActions },
    projects: { rows: projects, open: openProject, select: setOpenProject, ...projectActions },
  };
}

/**
 * The page, handed its Ask runtime: `children` is a function of it. Until the shell's host says load, the page renders
 * with none (`children(null)`), no provider and no runtime, so nothing under it can reach the chat; a site without Ask
 * never mounts more than that. Then AskRoot mounts, holding the runtime's hooks, and hands the page the runtime on a
 * site switched on, null on one switched off, under one provider whose place in the tree does not change with the
 * site. createElement, not JSX: this is a `.js` module.
 */
export function AskRuntime({ host, children }) {
  return host.load ? React.createElement(AskRoot, { host, render: children }) : children(null);
}

function AskRoot({ host, render }) {
  // C5: on a VITE_ASK build this mounts on the first render and waits for the Ask chunk, so the runtime exists from
  // the first committed render; per site it mounts only once the chunk is here (askSite.js askReady) and waits for
  // nothing. A chunk that failed to load leaves the page as with Ask off.
  const bundle = askBundle() ?? React.use(loadAsk());
  if (!bundle) return render(null);
  const ask = bundle.useAskRuntime(...host.args);
  return React.createElement(bundle.AssistantRuntimeProvider, { runtime: ask.runtime }, render(host.onHere ? ask : null));
}

/** CVL-661 Ask S10: the pane on every page and its phone chip, from the Ask chunk; nothing when Ask is off. */
export function AskPane(props) {
  const b = askBundle();
  return b ? React.createElement(b.AskPane, props) : null;
}

/** The page's bottom padding on phones (theme spacing): room for the Ask chip above the bottom bar while Ask is on,
 *  the bar alone while it is off (askPane.js CHIP_ROOM). */
export const phonePad = (ask) => (ask ? CHIP_ROOM : 12);
