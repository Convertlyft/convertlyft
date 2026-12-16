import * as React from 'react';
import PropTypes from 'prop-types';
import { flushSync } from 'react-dom';
import Box from '@mui/material/Box';
import GlobalStyles from '@mui/material/GlobalStyles';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useDefaultLayout, usePanelRef } from 'react-resizable-panels';
import Card from '@mui/material/Card';
import { LiveState, useLiveJson } from '../../internals/useLiveJson';
import { visibleInterval } from '../../internals/visible-interval';
import { useReducedMotion } from '../../internals/reduced-motion';
import { useRoomRead } from '../../seo/room/api';
import { useCrawl } from '../../seo/room/CrawlLive';
import { RefusalBanner } from '../../seo/room/action';
import { isRecheck } from '../../seo/run-kind';
import { fmtDate } from '../../seo/room/format';
import { DESK, RESULTS, ROOMS, seoOverviewAnswer } from '../../../../../../packages/db/src/owner-words';
import {
  PANES, deskAnswer, deskAsking, deskChosen, deskFound, deskLines, deskPresence,
  deskRows, keepSizes, paneAdded, paneFill, paneNext, paneOff, paneOn, paneSeen, paneSize, paneSpan, paneSwap, panesShown,
} from '../../internals/desk';
import { fixScript, googleScript, jobOf, trafficScript } from '../../internals/deskShow';
import { sheetAdd, sheetChange, sheetClose, sheetDesk, sheetOpenFor, sheetRename, sheetRestore, sheetSelect, sheetsLoad } from '../../internals/deskSheets';
import { loadFolded, loadSheets, loadStream, safeStorage, saveFolded, saveSheets, saveStream, saveWindowSheet } from '../../internals/deskStore';
import { DESK_CSS } from './deskStyles';
import { DESK_MORE_CSS } from './deskStylesMore';
import DeskDock, { bringPane, useFollow, useSheetPlace } from './DeskDock';
import DeskSheets from './DeskSheets';
import DeskPaneMenu from './DeskPaneMenu';
import { RoomInPane } from '../RoomSwitch';
import { ROOM_PANES, roomFor, roomPane, visitOf } from '../../internals/deskRooms';
import { flashPane, withViewTransition } from './deskMotion';
import { usePlayer } from './deskPlayer';
import { useDeskAsk } from './useDeskAsk';
import DeskPaneAsk from './DeskPaneAsk';
import { readStopped, useAiApps, useMainFunnel, useTraffic } from './useDeskReads';
import { AuditBody, FunnelBody, GoogleBody, Pane, TrafficBody, VisitsBody } from './DeskPanes';
import { PlanBody } from './DeskPlan';
import { useHomeTodos } from '../home/NeedsYou';
import { todosChanged } from '../../internals/todoCount';
import DeskSide from './DeskSide';
import DeskWork from './DeskWork';
import DeskBrief from './DeskBrief';
import Pointer from './DeskPointer';

/** While the room asks for news (internals/desk.js deskAsking) it asks this often; never in a hidden tab. */
const POLL_MS = 10_000;
const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
const ROOT = { width: '100%', maxWidth: { sm: '100%', md: '1700px' } };
const BULB = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 18h5M10.5 21h3M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.2h5c0-.9.4-1.7 1.1-2.2A6 6 0 0 0 12 3z" /></svg>;
/** Every pane a worksheet may hold: the desk's own, then the pages of the menu (CVL-942). */
const KNOWN = [...PANES, ...ROOM_PANES.map((r) => r.id)];
/** The AI panel folded: a thin rail this wide (CVL-942). */
const RAIL_PX = 56;
/** The Site audit pane at rest: the SEO page's audit screen (owner, 17 Nov). */
const AUDIT_ROOM = { id: 'audit', page: 'seo', params: { view: 'audit' } };
const LIST = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });
const FOLD = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M14.5 4.5v15" /></svg>;


/**
 * CVL-916, CVL-924 — #/desk, "AI at work" (owner, 13 and 15 Nov 2026: "we want it same as animation same same"). The
 * approved mockup's look and motion on real reads: panes of the site's own numbers, Convertlyft's pointer reading
 * them row by row, what it found flying into the stream. Three jobs with no AI, each a few reads played at reading
 * speed: what to fix first, where visits come from, and how to get more traffic (which then runs the site audit and
 * the SEO steps, CVL-916). Shown only while the site's switch is on (GET /connect/desk answers).
 *
 * RoomSwitch keys this by site, so a job, a reply and the panes never carry from one site to the next.
 */
export default function DeskPage({ ws = null, seat = null, cal = null, rosterStatus = null, onNavigate = () => {}, ...rest }) {
  // CVL-942: what every page of the menu is given (RoomSwitch's `shared`), for the pages opened as panes.
  const shared = { ...rest, ws, seat, cal, rosterStatus, onNavigate };
  const sw = useLiveJson(ws ? `/connect/desk?ws=${ws}` : null);
  const on = Boolean(sw.data?.on);
  const flow = useRoomRead(on ? 'flow' : null, ws);
  const ov = useRoomRead(on ? 'overview' : null, ws);
  const opps = useRoomRead(on ? 'opportunities' : null, ws);
  const audit = useRoomRead(on ? 'audit' : null, ws);
  const funnel = useMainFunnel({ ws, cal, rosterStatus, on });
  const traffic = useTraffic({ ws, cal, rosterStatus, on });
  const apps = useAiApps({ ws, on });
  const reads = React.useRef({});
  reads.current = { flow, ov, opps, audit };
  const refreshRun = React.useCallback(() => { reads.current.flow.refetch?.(); reads.current.audit.refetch?.(); }, []);
  const refreshAll = React.useCallback(() => { for (const r of Object.values(reads.current)) r.refetch?.(); }, []);

  const rootRef = React.useRef(null);
  const reduce = useReducedMotion();
  const stepHook = React.useRef(null);
  const player = usePlayer(rootRef, reduce, (s) => stepHook.current?.(s), () => loadStream(ws));
  React.useEffect(() => { saveStream(ws, player.show.stream); }, [ws, player.show.stream]);
  const { show } = player;
  const [stopped, setStopped] = React.useState(null);
  // CVL-942: worksheets, each its own desk, kept in this browser per site; a change goes to the open one, and a
  // pane move or a worksheet switch is a view transition, as a pane move was.
  const [sheets, setSheets] = React.useState(() => loadSheets(ws, KNOWN));
  // pu2-1: what another window saved is not saved back (each keeps its own open worksheet, so that would ping-pong).
  const fromOther = React.useRef(false);
  React.useEffect(() => { if (fromOther.current) { fromOther.current = false; saveWindowSheet(ws, sheets.active); } else saveSheets(ws, sheets); }, [ws, sheets]);
  // pu-1: a worksheet made in another browser tab shows here, so the tab that saves last no longer erases it; this
  // window stays on its own worksheet while it is still there (pu2-1).
  React.useEffect(() => {
    const on = (e) => {
      if (e.key !== `cvl.desk.sheets.${ws}` || !e.newValue) return;
      fromOther.current = true;
      setSheets((cur) => { const next = sheetsLoad(e.newValue, KNOWN); return next.sheets.some((x) => x.id === cur.active) ? { ...next, active: cur.active } : next; });
    };
    window.addEventListener('storage', on);
    return () => window.removeEventListener('storage', on);
  }, [ws]);
  const desk = sheetDesk(sheets);
  const moveSheets = React.useCallback((fn) => withViewTransition(() => flushSync(() => setSheets(fn)), reduce), [reduce]);
  const change = React.useCallback((fn) => moveSheets((s) => sheetChange(s, s.active, fn)), [moveSheets]);
  const onDesk = React.useCallback((fn) => setSheets((s) => sheetChange(s, s.active, fn)), []);
  const [closed, setClosed] = React.useState(null);
  // CVL-942: a page shown as a pane keeps its own address (per worksheet, for this visit): a move inside it stays in
  // the pane; a link to another page of the list opens that page as a pane here; any other link goes to the page.
  const [roomAt, setRoomAt] = React.useState({});
  /** The panes showing keep the size they show at, before one is put on or taken off (persona review ui-5). */
  const keep = (d) => keepSizes(d, (p) => Boolean(roomPane(p)));
  const paramsOf = (id) => roomAt[`${sheets.active}:${id}`] ?? roomOf(id)?.params ?? {};
  // Owner, 17 Nov (real visits, replayed): the Recordings pane holding one visit plays it on the replays page, where the
  // app's own visit links go; the list and a visit are the same pane.
  const roomOf = (id) => roomPane(id) ?? (id === 'audit' && !auditBusy ? AUDIT_ROOM : null);
  const pageOf = (id) => (id === 'sessions' && paramsOf(id).session ? 'replays' : roomOf(id)?.page);
  // Review (CVL-942 #4, #5): a screen with a pane of its own opens that pane, so a pane's title always names its
  // screen; a move to any other screen of the same page stays in the pane. A pane opened so is brought into view.
  const roomMove = (id, page, next = {}) => {
    if (id === 'sessions' && (page === 'replays' || page === 'sessions')) { setRoomAt((m) => ({ ...m, [`${sheets.active}:${id}`]: next })); return; }
    const exact = ROOM_PANES.find((r) => r.page === page && (!r.params || r.params.view === next.view)) ?? null;
    if (page === roomOf(id)?.page && (!exact || exact.id === id)) { setRoomAt((m) => ({ ...m, [`${sheets.active}:${id}`]: next })); return; }
    const other = exact ?? (page === roomOf(id)?.page ? null : roomFor(page, next));
    if (!other) { onNavigate(page, next); return; }
    setRoomAt((m) => ({ ...m, [`${sheets.active}:${other.id}`]: { ...other.params, ...next } }));
    change((d) => paneOn(keep(d), other.id));
    bring(other.id);
  };
  /** A pane just put on, brought into view and flashed once the view transition has drawn it (owner, 17 Nov: one put
   *  on by hand landed out of sight, at the foot of the worksheet). */
  const bring = (id) => setTimeout(() => { const el = bringPane(rootRef.current, id, reduce); flashPane(el); }, reduce ? 0 : 450);
  const forget = (id) => setRoomAt((m) => { const { [`${sheets.active}:${id}`]: _gone, ...rest } = m; return rest; });
  // CVL-942 (owner: "collapse the part showing the AI part"): on a wide screen the AI panel's edge drags, and the
  // panel folds to a thin rail; the width and the fold are kept in this browser. A phone keeps the stacked panel.
  const wide = useMediaQuery('(min-width:900px)', { noSsr: true });
  const [folded, setFolded] = React.useState(loadFolded);
  const aiRef = usePanelRef();
  const layout = useDefaultLayout({ id: 'cvl-desk-work', storage: safeStorage });
  const fold = (on) => {
    setFolded(on);
    saveFolded(on);
    try { if (on) aiRef.current?.collapse(); else aiRef.current?.expand(); } catch { /* not laid out yet: the fold shows on the next layout */ }
  };
  const onAiResize = (size) => {
    if (!size?.inPixels) return; // not laid out: a hidden tab, or the first paint
    const now = size.inPixels <= RAIL_PX + 1;
    if (now !== folded) { setFolded(now); saveFolded(now); }
  };
  const sheetIds = React.useRef(0);
  const newSheetId = () => `w${Date.now().toString(36)}${(sheetIds.current += 1)}`;
  const sheetsRef = React.useRef(sheets);
  sheetsRef.current = sheets;
  // CVL-942: the worksheet an answer works in: the one open when it was asked, or the one the AI opened for it. Its
  // steps go there even while the owner looks at another (whose tab then shows the working dot).
  const aiSheet = React.useRef(null);
  const [answering, setAnswering] = React.useState(false);
  const onSheet = {
    select: (id) => { setOffed(null); setClosed(null); moveSheets((s) => sheetSelect(s, id)); },
    add: () => { setClosed(null); setOffed(null); moveSheets((s) => sheetAdd(s, { id: newSheetId(), name: '' })); },
    rename: (id, name) => setSheets((s) => sheetRename(s, id, name)),
    close: (id) => { const r = sheetClose(sheets, id); if (!r.closed) return; setOffed(null); setClosed(r.closed); asks.say(DESK.sheet.closed.replace('{name}', r.closed.sheet.name)); moveSheets((s) => sheetClose(s, id).sheets); },
    undo: () => { const c = closed; setClosed(null); if (c) focusPane.current = `[data-sheet="${c.sheet.id}"]`; moveSheets((s) => sheetRestore(s, c)); },
  };

  // ---- CVL-916: the site audit and the SEO steps, followed by the audit's own run id ----
  const latest = audit.data?.latest ?? null;
  const crawl = useCrawl({ ws, latest, refresh: refreshRun });
  const [job, setJob] = React.useState(null);
  const [jobSheet, setJobSheet] = React.useState('overview');
  const [starting, setStarting] = React.useState(false);
  const inFlight = React.useRef(false);
  const [said, setSaid] = React.useState(null);
  const jobOn = React.useRef(false); // BL #2569 LOW-1: a job holds the desk from its press, through its reads, to its end
  const [jobRunning, setJobRunning] = React.useState(false);
  const runningId = latest?.status === 'posted' && !isRecheck(latest) ? latest.taskId ?? null : null;
  React.useEffect(() => {
    if (runningId) setJob((j) => (j?.run === runningId ? j : { at: j && !j.run ? j.at : Date.now(), run: runningId }));
  }, [runningId]);
  const run = job?.run ?? runningId;
  const pending = Boolean(job) && !run;
  const asking = deskAsking(flow.data, { crawlRunning: crawl.running, job });
  const chainWorking = asking || pending;
  React.useEffect(() => { if (!crawl.running) setJob((j) => (j?.run ? { ...j, at: Date.now() } : j)); }, [crawl.running]);
  const live = React.useRef({});
  live.current = { pending, job, crawlRunning: crawl.running };
  const [, redraw] = React.useReducer((n) => n + 1, 0);
  React.useEffect(() => (asking ? visibleInterval(() => {
    if (!deskAsking(reads.current.flow.data, { crawlRunning: live.current.crawlRunning, job: live.current.job })) { redraw(); return; }
    reads.current.flow.refetch?.();
    if (live.current.pending) reads.current.audit.refetch?.();
  }, POLL_MS) : undefined), [asking]);
  const todosAt = flow.data ? (flow.data.steps ?? []).find((s) => s.step === 'opportunities')?.finishedAt ?? null : undefined;
  const seenTodosAt = React.useRef(undefined);
  React.useEffect(() => {
    if (todosAt === undefined) return;
    if (seenTodosAt.current !== undefined && seenTodosAt.current !== todosAt) { reads.current.ov.refetch?.(); reads.current.opps.refetch?.(); }
    seenTodosAt.current = todosAt;
  }, [todosAt]);
  // CVL-942 (review #1, #2): a step that opens a pane puts it, as it comes, on the worksheet the work is on (the
  // answer's, else the one in view). A worksheet the AI just asked for may still wait for its view transition: it
  // collects what is opened meanwhile. A worksheet closed meanwhile takes nothing.
  const opening = React.useRef(null);
  React.useEffect(() => { if (opening.current && sheets.sheets.some((x) => x.id === opening.current.id)) opening.current = null; }, [sheets]);
  stepHook.current = (s) => {
    // the panes an answer put on are said just before it, so the answer is what the owner reads last
    if (s.type === 'reply' && puts.current.length) { sayPuts(puts.current); puts.current = []; }
    if (s.type === 'watch') { watch(s); return; }
    if (s.type === 'presence' && s.pane) follow(s.pane);
    if (s.type === 'act') todosMoved();
    if (s.type !== 'open' || !s.pane) return;
    const target = aiSheet.current ?? sheetsRef.current.active;
    if (opening.current?.id === target && !sheetsRef.current.sheets.some((x) => x.id === target)) { opening.current.panes.push(s.pane); return; }
    // Owner, 17 Nov ("add pane" automated; said when it happens): a pane not already showing there is put on with its
    // tag, and What they did says so with Show me. One already showing is left as it is, unsaid.
    const sheet = sheetsRef.current.sheets.find((x) => x.id === target);
    if (!sheet) return;
    if (paneAdded(sheet.desk, s.pane) === sheet.desk) return;
    setSheets((st) => (st.sheets.some((x) => x.id === target) ? sheetChange(st, target, (d) => paneAdded(keep(d), s.pane)) : st));
    const put = { pane: s.pane, title: titleOf(s.pane), sheet: sheet.name };
    // Owner, 17 Nov ("stuff jumping around"): during an answer the panes show at once; the line waits for its end.
    if (asks.running.current) puts.current.push(put); else sayPuts([put]);
  };

  const lines = pending ? [{ key: 'crawl', pane: 'audit', state: 'working', text: DESK.now.crawl, label: null, at: null }] : deskLines(flow.data, run);
  const cards = !pending && deskChosen(flow.data, run) ? deskFound(opps.data) : [];
  const chainHere = pending ? { audit: 'here', google: null } : deskPresence(flow.data, run);
  const here = { ...(latest?.status === 'posted' ? { ...chainHere, audit: 'here' } : chainHere), ...show.presence };
  const o = ov.data;
  const sentence = o ? seoOverviewAnswer(o, RESULTS[o.siteType] ?? RESULTS.unknown) : null;
  const canAdd = seat?.role === 'owner' || (seat?.rights ?? []).includes('tasks');
  const working = chainWorking || player.playing || answering; // review #6: an answer is work too

  const startAudit = async () => {
    if (inFlight.current) return;
    if (chainWorking) { setSaid(DESK.box.running); return; }
    inFlight.current = true;
    setStarting(true);
    setSaid(null);
    try {
      const at = Date.now();
      const from = sheets.active;
      // Owner, 17 Nov ("then the animation stopped"): a refused audit says why here; its banner lives on the SEO page.
      const said = (reason, next) => player.dispatch({ type: 'note', text: `${fill(DESK.box.notStarted, { reason })}${next ? ` ${next}` : ''}`, alert: true });
      if (await crawl.start({ onRefused: said })) { setJob({ at, run: null }); setJobSheet(from); setSaid(DESK.box.started); }
    } finally {
      inFlight.current = false;
      setStarting(false);
    }
  };

  /** One of the three jobs, played from its reads' answers; `question` is the owner's own words when typed. */
  const runJob = async (kind, question = null) => {
    const asked = question ? [{ type: 'ask', text: question }] : [];
    if (jobOn.current || player.busy.current || starting) { player.dispatch({ type: 'note', text: DESK.ask.busy }); return; }
    jobOn.current = true;
    setJobRunning(true);
    try { await playJob(kind, asked); } finally { jobOn.current = false; setJobRunning(false); }
  };
  const playJob = async (kind, asked) => {
    if (kind === 'fix') {
      if (funnel.state !== 'ready') { await player.play([], [...asked, { type: 'note', text: funnel.state === 'none' ? DESK.funnel.none : DESK.cant.funnel, alert: funnel.state !== 'none' }]); return; }
      const most = funnel.steps.find((r) => r.most && r.lost != null);
      const list = most ? await readStopped(ws, funnel.window, funnel.rows, most.number) : null;
      setStopped(list ?? []);
      await player.play(fixScript({ rows: funnel.steps, stopped: list }), asked);
    } else if (kind === 'traffic') {
      if (traffic.state !== 'ready') { await player.play([], [...asked, { type: 'note', text: DESK.cant.traffic, alert: true }]); return; }
      await player.play(trafficScript({ rows: traffic.rows, total: traffic.total }), asked);
    } else {
      if (chainWorking) { setSaid(DESK.box.running); return; }
      if (ov.error || !o) { await player.play([], [...asked, { type: 'note', text: DESK.cant.google, alert: true }]); return; }
      await player.play(googleScript({ o, r: RESULTS[o.siteType] ?? RESULTS.unknown }), asked);
      await startAudit();
    }
  };
  // CVL-942: with an AI engine plugged in (internals/deskEngine.js), typed words go to it; with none, to the three jobs.
  // The AI opens a worksheet straight away (owner, 16 Nov): it changes only the owner's own screen, never the site.
  const openSheet = ({ name = '', panes = [] } = {}) => {
    const req = { name: String(name ?? ''), panes: Array.isArray(panes) ? panes : [] };
    const wanted = sheetOpenFor(sheetsRef.current, { id: newSheetId(), ...req }, KNOWN).active; // a tab of that name, or a new id
    // pu-5: an owner who moved to another worksheet while the AI worked stays there; the new one opens beside them.
    const from = aiSheet.current;
    aiSheet.current = wanted;
    opening.current = { id: wanted, panes: [] };
    setClosed(null);
    // Pure (StrictMode runs it twice): the panes opened while it waited are read, never changed, here.
    moveSheets((s) => {
      const next = sheetOpenFor(s, { id: wanted, ...req, panes: [...req.panes, ...(opening.current?.id === wanted ? opening.current.panes : [])] }, KNOWN);
      return from && s.active !== from ? { ...next, active: s.active } : next;
    });
  };
  // Owner, 17 Nov: the engine also answers from each pane's own box, and a change it made can be put back (useDeskAsk).
  const titleOf = (id) => roomPane(id)?.title ?? DESK.panes[id] ?? id;
  // This week: the top of What to do, read again after every answer (the AI adds its changes there).
  const plan = useHomeTodos(ws);
  const todosMoved = () => { todosChanged(); void plan.load(); }; // owner 18 Nov: an AI change or its Undo re-reads What to do
  // Owner, 18 Nov ("it says review brief"; beside your work): one brief at a time; × gives focus back to its Review brief.
  const [brief, setBrief] = React.useState(null);
  const briefFrom = React.useRef(null);
  const closeBrief = () => { setBrief(null); briefFrom.current?.focus(); };
  // pu-8 / ux-18 / a11y-1: a pane taken off can be put back, in its place and size; focus goes to that Undo.
  const [offed, setOffed] = React.useState(null);
  const offUndo = React.useRef(null);
  React.useEffect(() => { if (offed) offUndo.current?.focus(); }, [offed]);
  // pu2-6: after Undo, focus goes to the pane put back.
  const focusPane = React.useRef(null);
  const undoOff = () => { const o = offed; setOffed(null); if (!o) return; focusPane.current = `[data-pane="${o.id}"]`; moveSheets((st) => sheetChange(st, o.sheet, () => o.desk)); };
  React.useEffect(() => {
    const el = focusPane.current && rootRef.current?.querySelector(focusPane.current);
    if (!el) return;
    focusPane.current = null;
    (el.matches('[data-pane]') ? [...el.querySelectorAll('button')].find((b) => b.offsetParent) ?? el : el).focus();
  }, [sheets]);
  useSheetPlace(rootRef, sheets.active);
  const follow = useFollow(rootRef, reduce);
  // Owner, 17 Nov ("a virtual screen that walks through the website"; real visits, replayed): a visit the AI plays is
  // the Recordings pane on that visit, opened just before its moment, said with what to watch for.
  const watch = (s) => {
    const visit = visitOf(s);
    if (!visit) return;
    const target = aiSheet.current ?? sheetsRef.current.active;
    setSheets((st) => (st.sheets.some((x) => x.id === target) ? sheetChange(st, target, (d) => paneAdded(keep(d), 'sessions')) : st));
    setRoomAt((m) => ({ ...m, [`${target}:sessions`]: visit }));
    player.dispatch({ type: 'line', key: 'watch', pane: 'sessions', params: visit, now: Date.now(), text: fill(DESK.did.watch, { why: String(s.why ?? '').slice(0, 200) }) });
    follow('sessions');
  };
  const puts = React.useRef([]);
  /** One line per worksheet for the panes put on: "Put A, B and C on “Trial”." */
  const sayPuts = (list) => {
    const by = new Map();
    for (const p of list) by.set(p.sheet, [...(by.get(p.sheet) ?? []), p]);
    for (const [sheet, ps] of by) player.dispatch({ type: 'line', key: 'put', pane: ps[0].pane, now: Date.now(), text: fill(DESK.did.put, { title: LIST.format(ps.map((p) => p.title)), sheet }) });
  };
  const asks = useDeskAsk({ ws, player, openSheet, aiSheet, activeSheet: sheets.active, setAnswering, titleOf, onEnd: () => { sayPuts(puts.current); puts.current = []; void plan.load(); } });
  // a question that waited for a built-in job runs once the job is done
  React.useEffect(() => { if (!player.playing) asks.drain(); }, [player.playing]); // eslint-disable-line react-hooks/exhaustive-deps
  const onAsk = (text) => {
    setOffed(null); setClosed(null);
    if (asks.askMain(text)) return;
    const kind = jobOf(text);
    if (!kind) { player.dispatch({ type: 'ask', text }); player.dispatch({ type: 'note', text: DESK.ask.noMatch }); return; }
    void runJob(kind, text);
  };
  const onShow = (pane, params = null) => {
    if (!pane) return;
    if (params) setRoomAt((m) => ({ ...m, [`${sheets.active}:${pane}`]: params }));
    onDesk((d) => paneOn(keep(d), pane));
    bring(pane); // sam-7 / ux-16: in view, then flashed (a faint outline out of sight did nothing)
  };
  const swapKey = (id) => (e) => {
    const dir = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    const other = dir ? paneNext(desk, id, dir) : null;
    if (!other) return;
    e.preventDefault();
    change((d) => paneSwap(d, id, other));
    asks.say(DESK.pane.swapped); // ux-23 / a11y-10: for a screen reader, not the composer's footer
  };

  const heading = <Typography component="h2" variant="h6">{ROOMS.desk.heading}</Typography>;
  if (sw.status === 404) {
    return <Box sx={ROOT}>{heading}<Card variant="outlined" sx={{ p: 2, mt: 2 }}><Typography variant="body2">{DESK.off}</Typography></Card></Box>;
  }
  if (sw.error || flow.error || audit.error) {
    return <Box sx={ROOT} data-desk="failed">{heading}<LiveState error loading={false} what={DESK.needs} onRetry={() => { sw.retry?.(); refreshAll(); }} /></Box>;
  }
  if (!on || !flow.data || !audit.data) {
    return <Box sx={ROOT} data-desk="loading">{heading}<LiveState error={false} loading what={DESK.needs} /></Box>;
  }

  const auditLine = lines.find((l) => l.key === 'crawl' && l.state !== 'done') ?? null;
  // Owner, 17 Nov ("showing blank why"): with no audit running, the Site audit pane is the Site audit page itself, not
  // one line on an empty pane; a running, stopped or waiting audit keeps its live view and its line.
  const auditBusy = (latest?.status === 'posted' && Boolean(latest.taskId)) || Boolean(auditLine);
  // The site audit's pane is on the desk whenever an audit runs, is starting, or stopped: worked out from the reads, so it
  // is right on the first paint (a closed pane comes back while that lasts).
  // CVL-942: on the worksheet the audit job started from (Overview when it started elsewhere), not on every worksheet.
  const view = (pending || latest?.status === 'posted' || auditLine) && sheets.active === jobSheet ? paneOn(desk, 'audit') : desk;
  const shown = panesShown(view);
  // CVL-942: each pane's size (the owner's, or where the desk put it before), and the rows they need: up to two fit
  // the screen as before, more and the worksheet scrolls inside the desk.
  const spans = Object.fromEntries(shown.map((id) => [id, paneSpan(view, id, shown, Boolean(roomPane(id)))]));
  const rows = deskRows(shown.map((id) => spans[id]));
  // What was on file comes first; this visit's own work last, where the list scrolls to.
  const items = [
    ...lines.map((l) => ({ kind: 'step', key: `chain:${l.key}`, text: l.text, label: l.label, at: l.at, state: l.state })),
    ...cards.map((c) => ({ kind: 'found', key: `opp:${c.key}`, todoKey: c.key, tone: 'grow', tag: c.tag, text: c.text, label: c.label, pane: 'google', todo: c.todo, at: null, flying: false })),
    ...show.stream,
  ];
  const found = items.filter((x) => x.kind === 'found').length;
  const need = (flow.data.steps ?? []).filter((s) => s.status === 'waiting').length;
  // Silence over a wrong word: with lines listed and no sentence from Google's read yet (or it failed), the top says nothing.
  const answer = asks.headline ?? (working && !show.top && !asks.canAsk ? DESK.answerWorking : show.top ?? (lines.length && !sentence ? null : deskAnswer(false, lines.length ? sentence : null)));
  const subOf = {
    plan: ROOMS.insights.menu,
    funnel: funnel.window ? `${DESK.sub.funnels} · ${fmtDate(funnel.window.from)} – ${fmtDate(funnel.window.to)}` : DESK.sub.funnels,
    google: `${DESK.sub.seo} · ${DESK.sub.last28}`,
    visits: stopped?.length ? `${DESK.sub.recordings} · ${fill(DESK.sub.stoppedHere, { n: stopped.length })}` : DESK.sub.recordings,
    audit: DESK.sub.seo,
    traffic: traffic.window ? `${DESK.sub.traffic} · ${fmtDate(traffic.window.from)} – ${fmtDate(traffic.window.to)}` : DESK.sub.traffic,
  };
  const HEADS = { funnel: 'f-head', google: 's-head', visits: 'v-head', audit: 'a-head', traffic: 't-head' };
  const body = (id) => ({
    funnel: <FunnelBody funnel={funnel} pins={show.pins} />,
    google: <GoogleBody o={o} error={ov.error} pins={show.pins} flags={show.flags} />,
    visits: <VisitsBody visits={stopped} selected={show.visit} onWatch={(session) => onNavigate('replays', { session })} />,
    plan: <PlanBody ws={ws} todos={plan} canMark={canAdd} onShow={onShow} />,
    audit: auditBusy ? <AuditBody ws={ws} flow={flow.data} latest={latest} line={auditLine} onDone={refreshRun} /> : null,
    traffic: <TrafficBody traffic={traffic} />,
  }[id] ?? (roomOf(id) ? <RoomInPane page={pageOf(id)} shared={shared} params={paramsOf(id)} navigate={(page, next) => roomMove(id, page, next)} /> : null));

  const side = (
    <DeskSide
      ws={ws} worker={show.worker} apps={apps} items={items} canAdd={canAdd} busy={player.playing || jobRunning || starting || chainWorking || answering}
      onShow={onShow} onJob={(k) => (asks.canAsk ? onAsk({ fix: DESK.jobs.fix, traffic: DESK.jobs.traffic, google: DESK.box.traffic }[k]) : void runJob(k))} onAsk={onAsk} said={said}
      folded={wide && folded} need={need} working={working} onOpen={() => fold(false)} onUndo={(item) => asks.undo(item).then(todosMoved)} announce={asks.announce} ai={asks.canAsk} onStop={answering ? asks.stop : null}
      onAgain={(q, key) => { player.dispatch({ type: 'again', key }); if (q.pane && shown.includes(q.pane)) asks.askPane(q.pane, q.text); else onAsk(q.text); }}
      onBrief={(item, el) => { briefFrom.current = el; setBrief({ keyword: item.keyword, market: item.market ?? null, page: item.page ?? null }); }}
    />
  );
  const stage = (
          <section className="stage" aria-label={ROOMS.desk.heading}>
            {/* A second worksheet gives the tabs their own row (the owner's preview); one sits in the title row.
                ponytail: a count, not a width measure (a measure flip-flops as the row moves) */}
            <div className={sheets.sheets.length > 1 ? 'titlebar many' : 'titlebar'}>
              <h1>{ROOMS.desk.heading}</h1>
              {/* CVL-942: in the title row, where the panes keep their height (owner: "we need more space") */}
              <DeskSheets
                sheets={sheets} working={answering && aiSheet.current ? [aiSheet.current] : []}
                onSelect={onSheet.select} onAdd={onSheet.add} onRename={onSheet.rename} onClose={onSheet.close}
              />
              <ul className="tally" data-tally="">
                <li title={`${working ? 1 : 0} ${DESK.tally.working}`}><span className={`dot${working ? ' live' : ''}`} /><b>{working ? 1 : 0}</b> <span className="tl">{DESK.tally.working}</span></li>
                {opps.data || found ? <li title={`${found} ${DESK.tally.found}`}><b>{found}</b> <span className="tl">{DESK.tally.found}</span></li> : null}
                <li title={`${need} ${need === 1 ? DESK.tally.needsYou : DESK.tally.needYou}`}><span className="dot amber" /><b>{need}</b> <span className="tl">{need === 1 ? DESK.tally.needsYou : DESK.tally.needYou}</span></li>
              </ul>
              <DeskPaneMenu view={view} subOf={subOf} onToggle={(p, on) => { change((d) => (on ? paneOn(keep(d), p) : paneOff(keep(d), p))); if (on) bring(p); }} />
              {wide ? (
                <button type="button" className="btn ai-fold" aria-label={folded ? DESK.rail.open : DESK.rail.collapse} title={folded ? DESK.rail.open : DESK.rail.collapse} onClick={() => fold(!folded)}>{FOLD}</button>
              ) : null}
            </div>
            {answer ? (
              <div className="answer"><span className="bulb">{BULB}</span><p key={show.topTick} className={show.topTick ? 'swap' : undefined}>{answer}</p></div>
            ) : null}
            <DeskDock
              rootRef={rootRef} ids={shown} here={here} added={desk.added ?? []} titleOf={titleOf} bring={bring} undoRef={offUndo}
              undo={offed ? { text: fill(DESK.pane.offDone, { title: offed.title }), onUndo: undoOff } : closed ? { text: DESK.sheet.closed.replace('{name}', closed.sheet.name), onUndo: onSheet.undo } : null}
            />
            <div className="desk-wrap" role="tabpanel" id="desk-sheet" aria-labelledby={`sheet-${sheets.active}`} data-scroll={rows > 2 ? '' : undefined}>
              <div className="desk" data-n={shown.length} data-rows={rows} data-scroll={rows > 2 ? '' : undefined}>
                {shown.length ? null : <p className="desk-empty">{DESK.sheet.empty}</p>}
                {shown.map((id, i) => (
                  <Pane
                    key={id} id={id} head={HEADS[id] ?? `${id}-head`} sub={subOf[id] ?? (roomOf(id)?.page === 'seo' ? ROOMS.seo.menu : null)} tag={here[id] ?? null}
                    order={i + 1} pos={i + 1} full={view.full === id} rec={id === 'visits'} span={spans[id]}
                    title={roomPane(id)?.title ?? null} room={Boolean(roomOf(id))}
                    added={Boolean(desk.added?.includes(id))} onSeen={() => setSheets((st) => sheetChange(st, st.active, (d) => paneSeen(d, id)))}
                    onAsk={asks.canAsk ? () => {
                      // A pane's own thread needs room: opening it makes a pane of normal height tall (owner, 17 Nov).
                      if (!asks.open[id] && spans[id]?.h !== 'tall') change((d) => paneSize(d, id, { h: 'tall' }));
                      asks.toggle(id);
                    } : null} askOpen={Boolean(asks.open[id])}
                    ask={<DeskPaneAsk title={titleOf(id)} items={asks.threads[id] ?? []} onSend={(t) => { setOffed(null); setClosed(null); asks.askPane(id, t); }} onClose={() => { asks.toggle(id); rootRef.current?.querySelector(`[data-pane="${id}"] [data-act="ask"]`)?.focus(); }} />}
                    onOpen={roomOf(id) ? () => onNavigate(pageOf(id), paramsOf(id)) : null}
                    onSize={(size) => { change((d) => paneSize(d, id, size)); asks.say(DESK.pane.sized); }}
                    onOff={() => { forget(id); setClosed(null); setOffed({ id, sheet: sheets.active, desk, title: titleOf(id) }); asks.say(fill(DESK.pane.offDone, { title: titleOf(id) })); change((d) => paneOff(keep(d), id)); }} onFill={() => change((d) => paneFill(d, id))} onKey={swapKey(id)}
                    onDragStart={(e) => { e.dataTransfer.setData('text/plain', id); e.dataTransfer.effectAllowed = 'move'; }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); const from = e.dataTransfer.getData('text/plain'); change((d) => paneSwap(d, from, id)); }}
                  >
                    {body(id)}
                  </Pane>
                ))}
              </div>
              <Pointer rootRef={rootRef} cursor={show.cursor} />
            </div>
          </section>
  );

  return (
    <Box sx={ROOT}>
      <GlobalStyles styles={DESK_CSS + DESK_MORE_CSS} />
      <div className="cvl-desk" ref={rootRef} data-desk="">
        <RefusalBanner />
        <DeskWork
          wide={wide} folded={folded} railPx={RAIL_PX} aiRef={aiRef} layout={layout} onAiResize={onAiResize} stage={stage} side={side}
          beside={brief ? <DeskBrief key={`${brief.keyword}|${brief.page ?? ''}`} ws={ws} brief={brief} onClose={closeBrief} onFull={() => onNavigate('seo', { view: 'opportunities', tab: 'brief', brief: brief.keyword, ...(brief.page ? { lock: brief.page } : {}) })} /> : null}
        />
      </div>
    </Box>
  );
}

DeskPage.propTypes = { ws: PropTypes.string, seat: PropTypes.object, cal: PropTypes.object, rosterStatus: PropTypes.string, onNavigate: PropTypes.func };
