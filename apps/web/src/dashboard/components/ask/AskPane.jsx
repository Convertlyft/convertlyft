import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { visuallyHidden } from '@mui/utils';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import ArrowDownwardRoundedIcon from '@mui/icons-material/ArrowDownwardRounded';
import ArrowUpwardRoundedIcon from '@mui/icons-material/ArrowUpwardRounded';
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded';
import OpenInFullRoundedIcon from '@mui/icons-material/OpenInFullRounded';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { ASK_PANE, SHELL, WORK } from '../../../../../../packages/db/src/owner-words';
import { LOOK_C } from '../../../shared-theme/lookC';
import {
  PANE_TOP, PANE_WIDTH, PHONE_BELOW, askedOnFor, contextLine, footerFor, introFor, newlySaid, pageKind, paneTitle, paneVisible,
  placeholderFor, readPaneState, useRefill, writePaneState,
} from '../../internals/askPane';
import { startersFor } from '../../internals/askStarters';
import { createTurnRunner, isWorking } from '../../internals/askPaneRunner';
import { askOpener, askPaneStore, useAskPaneOpen } from '../../internals/askPaneStore';
import { handFunnelDraft } from '../../internals/funnelHandoff';
import { LATEST_GAP, LATEST_ROOM, showLatest } from '../../internals/askScroll';
import { connectCall } from '../../internals/connect-call';
import { useSiteType } from '../../internals/useSiteType';
import { pageName } from '../NavbarBreadcrumbs';
import AskPaneBody from './AskPaneBody';
import AskPast from './AskPast';
import { historyTurns, listConversations, readConversation } from '../../internals/askConversations';
import { useAskKeyboard } from '../../internals/useAskKeyboard';
import { cardsById, useAskPress, useCloseChat } from '../../internals/askPress';

// CVL-661 Ask S10 (epic CVL-636) — THE ASK PANE, ON EVERY PAGE.
//   G12  a pane, not a sidebar place: the top-bar button (AskOpenButton) on computers, one chip above the bottom bar on
//        phones · G17  it slides over the right side at a fixed width and the page never resizes; below 768 px it is
//        full height and Back closes it; it is built ahead of time and hidden, so a press shows it on the next frame;
//        Stop shows the whole time Ask works · G18/G19  the header: New conversation, Past conversations, Open full
//        view, Close · G21  it knows the page; the chip only where the server maps a reading.
// The S12 UX gate's contract (CVL-660; its e2e contract file) reads it through the data-ask-* hooks.

const PHONE = `(max-width:${PHONE_BELOW - 0.02}px)`;
const store = () => { try { return window.sessionStorage; } catch { return null; } };
const newId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);
const focusables = (root) => [...root.querySelectorAll('button,textarea,input,[href],[tabindex]:not([tabindex="-1"])')]
  .filter((e) => !e.disabled && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
const iconSx = { width: LOOK_C.tap, height: LOOK_C.tap, flex: 'none' };
// CVL-770 PR C (owner 3 Nov, "the grey and the boxes"): the pane's buttons are quiet: no outline or fill, a hover tint, the
// theme's focus ring. Pane-scoped (the theme's IconButton stays outlined elsewhere); reduced motion: no fade (G13 rule 5).
const quietSx = { ...iconSx, border: 0, bgcolor: 'transparent', color: 'text.secondary', borderRadius: LOOK_C.radius.control, '&:hover': { bgcolor: 'action.hover', color: 'text.primary' }, '@media (prefers-reduced-motion: reduce)': { transition: 'none' } };
// ONE field: the textarea draws the only edge and ring. Send/Stop: a 36 px circle in a 44 px tap, its gaps right, above
// and below = the text padding (GAP); a 24 px line with 16 px around centres it on the last line. Five lines, then scroll.
const GAP = 10;
const DOT = 36;
const dotSx = (fill, hover) => ({ ...iconSx, p: 0, border: 0, borderRadius: '50%', bgcolor: 'transparent', '&:hover': { bgcolor: 'transparent' }, '& > [data-dot]': { width: DOT, height: DOT, borderRadius: '50%', display: 'grid', placeItems: 'center', bgcolor: fill }, '&:hover > [data-dot]': { bgcolor: hover } });
const fieldSx = { display: 'block', width: '100%', boxSizing: 'border-box', resize: 'none', fieldSizing: 'content', overflowY: 'auto', minHeight: `calc(56px + 2 * ${LOOK_C.line})`, maxHeight: `calc(152px + 2 * ${LOOK_C.line})`, border: `${LOOK_C.line} solid`, borderColor: 'divider', borderRadius: LOOK_C.radius.card, bgcolor: 'background.paper', color: 'text.primary', font: 'inherit', fontSize: LOOK_C.type.body, lineHeight: '24px', py: '16px', pl: `${GAP}px`, pr: `${DOT + 2 * GAP}px`, outline: 'none', '&:focus-visible': { outline: `${LOOK_C.focus} solid`, outlineColor: 'primary.main', outlineOffset: `-${LOOK_C.line}`, borderColor: 'primary.main' }, '&::placeholder': { color: 'text.secondary', opacity: 1 } };

export default function AskPane({ ask, ws, page, range = null, dateScoped = false, insights = null, onNavigate, disabledReason = null }) {
  const open = useAskPaneOpen();
  const shown = open && paneVisible(page);
  const phone = useMediaQuery(PHONE, { noSsr: true });
  const chipEntry = useMediaQuery((t) => t.breakpoints.down('md'), { noSsr: true });
  const siteType = useSiteType(ws);
  const mapped = ask?.meta?.mappedPages ?? null;
  const label = pageName(page);
  const kind = pageKind(page, mapped);
  const readOnly = Boolean(ask?.serviceDown || ask?.denied);

  const paneRef = React.useRef(null);
  const bodyRef = React.useRef(null);
  const inputRef = React.useRef(null);
  const [turns, setTurns] = React.useState([]);
  const [runs, setRuns] = React.useState({});
  const [view, setView] = React.useState('conversation');
  const [conversationId, setConversationId] = React.useState(/** @type {string | null} */ (null)); // S14: carried on
  const [draft, setDraft] = React.useState('');
  const [notice, setNotice] = React.useState(null);
  const [said, setSaid] = React.useState([]);
  const [latest, setLatest] = React.useState(false);
  const [tabShown, setTabShown] = React.useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  const runners = React.useRef(new Map());
  const sending = React.useRef(false);
  const restoredFor = React.useRef(undefined);
  const quietOpen = React.useRef(false);
  const pushed = React.useRef(/** @type {string | false} */ (false)); // the address the pane was opened on, while its Back entry is in history
  const skipBack = React.useRef(false);
  const announced = React.useRef(new Set());
  const active = shown && tabShown;
  const activeRef = React.useRef(active);
  activeRef.current = active;

  const runnerFor = React.useCallback((id) => {
    let r = runners.current.get(id);
    if (!r) {
      r = createTurnRunner({ call: connectCall, onChange: (s) => setRuns((m) => ({ ...m, [id]: s })) });
      runners.current.set(id, r);
      r.setActive(activeRef.current);
    }
    return r;
  }, []);
  const forget = React.useCallback(() => {
    for (const r of runners.current.values()) r.dispose(); // the server keeps working (G9); this tab stops reading
    runners.current.clear();
    announced.current.clear();
    setTurns([]);
    setRuns({});
    setSaid([]);
    setNotice(null);
    setConversationId(null);
  }, []);
  // CVL-770 S24: Apply on a card; its apply turn joins the conversation, read like any question (Stop works on it).
  const press = useAskPress({ call: connectCall, turns, onTurn: (turnId, question) => {
    const t = { clientTurnId: newId(), turnId, question, askedOn: askedOnFor({ ws, page, label, mappedPages: mapped, range, dateScoped }) };
    setTurns((ts) => [...ts, t]);
    runnerFor(t.clientTurnId).resume(turnId, { apply: true });
  } });
  const stepAside = useCloseChat({ call: connectCall, open, conversationId, carded: cardsById(runs).size > 0, forget });

  // R2-9: what a reload (a deploy reloads the tab) brings back, once the workspace is known; another site's
  // questions stay with that site. Coming back open is not opening by itself (R2-7): it was open, and the cursor
  // is not taken.
  React.useEffect(() => {
    if (!ws || restoredFor.current === ws) return;
    const first = restoredFor.current === undefined;
    restoredFor.current = ws;
    if (!first) { forget(); return; }
    const s = store();
    const kept = s ? readPaneState(s) : { open: false, turns: [] };
    const mine = kept.turns.filter((t) => t.turnId && t.askedOn.ws === ws);
    setTurns(mine);
    if (mine.length && kept.conversationId) setConversationId(kept.conversationId);
    for (const t of mine) if (!t.past) runnerFor(t.clientTurnId).resume(t.turnId); // a reopened answer stands as written
    if (kept.open) { quietOpen.current = true; askPaneStore.set(true); }
  }, [ws, forget, runnerFor]);
  React.useEffect(() => {
    const s = store();
    if (s && restoredFor.current) writePaneState(s, { open, turns, conversationId });
  }, [open, turns, conversationId]);

  // Polls only while the pane shows and the tab is visible (R3-26).
  React.useEffect(() => { for (const r of runners.current.values()) r.setActive(active); }, [active]);
  React.useEffect(() => {
    const on = () => setTabShown(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  React.useEffect(() => () => { for (const r of runners.current.values()) r.dispose(); }, []);

  const newest = turns.length ? turns[turns.length - 1] : null;
  const newestRun = newest ? runs[newest.clientTurnId] : null;
  const working = turns.some((t) => isWorking(runs[t.clientTurnId]?.status));

  /** R3-3: land on the top of the newest question and its answer, never the bottom. */
  const land = React.useCallback(() => {
    const body = bodyRef.current;
    const el = body?.querySelector('[data-ask-newest]');
    if (!body) return;
    if (!el) { body.scrollTop = 0; return; }
    // The browser stops it at the end of the body: a short answer under a long conversation sits where it can.
    body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top - parseFloat(getComputedStyle(body).paddingTop);
  }, []);
  const measure = React.useCallback(() => {
    const b = bodyRef.current;
    if (b) setLatest(showLatest({ scrollTop: b.scrollTop, clientHeight: b.clientHeight, scrollHeight: b.scrollHeight }));
  }, []);

  // Pressing Ask puts the cursor in the input box, in the frame it shows; closing gives it back to the Ask entry.
  // Nothing else moves the cursor (S12; R2-7).
  const wasShown = React.useRef(false);
  React.useLayoutEffect(() => {
    if (shown && !wasShown.current) {
      if (!quietOpen.current) inputRef.current?.focus({ preventScroll: true });
      quietOpen.current = false;
      land();
    } else if (!shown && wasShown.current) {
      const a = document.activeElement;
      if (!a || a === document.body || paneRef.current?.contains(a)) askOpener()?.focus({ preventScroll: true });
    }
    wasShown.current = shown;
  }, [shown, land]);

  // A finished question lands on its own top too.
  const newestStatus = newestRun?.status;
  React.useEffect(() => { if (newestStatus && !isWorking(newestStatus)) land(); }, [newestStatus, land]);
  React.useEffect(() => {
    measure();
    const b = bodyRef.current;
    if (!b || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    for (const c of b.children) ro.observe(c);
    return () => ro.disconnect();
  }, [measure, turns, runs, view]);

  // G17: on a phone Back closes the pane and returns to the same place (the page under it never moved).
  const push = React.useCallback(() => {
    window.history.pushState({ ...(window.history.state ?? {}), askPane: 1 }, '');
    pushed.current = window.location.href;
  }, []);
  React.useEffect(() => {
    if (shown && phone && !pushed.current) push();
    else if (!shown && pushed.current) {
      pushed.current = false;
      if (skipBack.current) skipBack.current = false;
      else window.history.back();
    }
  }, [shown, phone, push]);
  React.useEffect(() => {
    const onPop = () => {
      if (!pushed.current || window.history.state?.askPane) return;
      // Back: the address is the one the pane was opened on. Anything else is a page change under the open pane
      // (a hash change fires popstate too): the pane stays, the answer keeps running, and Back still closes it.
      if (window.location.href !== pushed.current) { push(); return; }
      pushed.current = false;
      askPaneStore.set(false);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [push]);

  // The phone keyboard (iOS): the pane follows the visual viewport (useAskKeyboard.js).
  useAskKeyboard(paneRef, shown && phone);

  // Each line Ask writes, then the finished answer, is said once (a live log made with the pane, never with its first line: S12).
  React.useEffect(() => {
    const add = newlySaid(turns, runs, announced.current);
    if (add.length) setSaid((x) => [...x, ...add]);
  }, [turns, runs]);

  // CVL-768: a question handed over by Home's box goes out through this pane's runner, once, when the pane shows. If a
  // question is already running, or the pane cannot send, it waits in the box, never lost.
  const handed = React.useSyncExternalStore(askPaneStore.subscribe, askPaneStore.question, () => null);
  React.useEffect(() => {
    if (!shown || handed === null) return;
    const q = askPaneStore.take();
    if (!q) return;
    if (working || readOnly || sending.current) setDraft(q);
    else void send(q);
  }, [shown, handed]); // eslint-disable-line react-hooks/exhaustive-deps

  // CVL-770: the side menu offers Ask while this pane is here.
  React.useEffect(() => askPaneStore.mark(), []);
  // CVL-770: an empty new conversation links to Past conversations when there are some (one list read per opening).
  const [hasPast, setHasPast] = React.useState(false);
  const empty = turns.length === 0;
  React.useEffect(() => {
    if (!shown || !ws || !empty || view !== 'conversation') return undefined;
    let live = true;
    void listConversations(connectCall, ws).then((list) => { if (live) setHasPast(Boolean(list?.length)); });
    return () => { live = false; };
  }, [shown, ws, empty, view]);

  // CVL-770 (pitch walk 3 Nov): the newest question asked here, when its answer didn't arrive, goes back in the box to
  // send again with one press, never over what was typed since (askPane.js useRefill).
  useRefill(turns, runs, setDraft);

  const close = () => askPaneStore.set(false);
  const send = async (text = draft, conv = conversationId) => {
    const q = text.trim();
    if (!q || working || readOnly || sending.current) return; // R2-2: a repeat press does nothing
    sending.current = true;
    const t = { clientTurnId: newId(), turnId: null, question: q, askedOn: askedOnFor({ ws, page, label, mappedPages: mapped, range, dateScoped }) };
    setNotice(null);
    setView('conversation');
    setDraft('');
    setTurns((ts) => [...ts, t]);
    const r = runnerFor(t.clientTurnId);
    await r.start({ ws, page, question: q, clientTurnId: t.clientTurnId, conversationId: conv });
    sending.current = false;
    const st = r.get();
    if (st.conversationId) setConversationId(st.conversationId);
    if (st.status === 'not_started') {
      runners.current.delete(t.clientTurnId);
      setTurns((ts) => ts.filter((x) => x.clientTurnId !== t.clientTurnId));
      // CVL-770 S24 (Q114): the conversation was closed (a reload's pagehide, another tab): the question opens a new one.
      if (st.error === 'conversation_closed' && conv) { forget(); return send(q, null); }
      setNotice(ASK_PANE.didNotStart);
      setDraft(q);
      return;
    }
    setTurns((ts) => ts.map((x) => (x.clientTurnId === t.clientTurnId ? { ...x, turnId: st.turnId } : x)));
  };
  // S14: reopen a conversation from Past conversations, its answers as written and dated; the next question carries on.
  const reopen = async (id) => {
    const thread = await readConversation(connectCall, ws, id);
    if (!thread) { setNotice(ASK_PANE.pastFailed); setView('conversation'); return; }
    forget();
    const ts = historyTurns(thread, askedOnFor({ ws, page, label, mappedPages: mapped, range, dateScoped }));
    setTurns(ts);
    setConversationId(thread.id);
    for (const t of ts) if (!t.past) runnerFor(t.clientTurnId).resume(t.turnId);
    setView('conversation');
  };
  const stop = () => {
    for (const t of turns) void runners.current.get(t.clientTurnId)?.cancel();
    inputRef.current?.focus({ preventScroll: true });
  };
  const pick = (s) => {
    setDraft(s.text);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      if (s.slot) el.setSelectionRange(s.slot.start, s.slot.end);
    });
  };
  const fullView = () => {
    if (pushed.current) skipBack.current = true; // the hash change below is the next entry; going back would undo it
    close();
    onNavigate('ask');
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab' || !phone || !paneRef.current) return;
    const f = focusables(paneRef.current);
    if (!f.length) return;
    const i = f.indexOf(document.activeElement);
    e.preventDefault();
    f[e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i === f.length - 1 ? 0 : i + 1)].focus();
  };

  const ctx = contextLine(newest ? newest.askedOn : askedOnFor({ ws, page, label, mappedPages: mapped, range, dateScoped }));
  const placeholder = placeholderFor({ page, label, turns });
  const reason = readOnly ? (typeof ask?.denied === 'string' ? ask.denied : disabledReason) : null;
  const starters = startersFor(page, { insights, siteType, kind });

  return (
    <>
      {paneVisible(page) && (
        <Button
          {...(chipEntry ? { 'data-ask-open': '' } : {})}
          aria-expanded={open}
          aria-controls="ask-pane"
          variant="contained"
          startIcon={<AutoAwesomeRoundedIcon aria-hidden />}
          onClick={() => askPaneStore.toggle()}
          sx={(t) => ({
            display: 'none', [t.breakpoints.down('md')]: { display: 'inline-flex' },
            position: 'fixed', right: 12, zIndex: t.zIndex.appBar, minHeight: LOOK_C.tap, minWidth: LOOK_C.tap, px: 2,
            bottom: `calc(${LOOK_C.phoneBar} + 8px + env(safe-area-inset-bottom))`, borderRadius: LOOK_C.radius.pill, fontWeight: 600,
          })}
        >
          {WORK.ask}
        </Button>
      )}
      <Box
        component="section"
        id="ask-pane"
        ref={paneRef}
        data-ask-pane=""
        {...(working ? { 'data-ask-working': '' } : {})}
        role={phone ? 'dialog' : 'region'}
        {...(phone ? { 'aria-modal': 'true' } : {})}
        aria-labelledby="ask-pane-title"
        inert={!shown}
        onKeyDown={onKeyDown}
        sx={(t) => ({
          position: 'fixed', zIndex: t.zIndex.drawer, inset: 0, display: 'flex', flexDirection: 'column',
          bgcolor: 'background.paper', color: 'text.primary', overscrollBehavior: 'contain',
          [`@media (min-width:${PHONE_BELOW}px)`]: {
            left: 'auto', width: PANE_WIDTH, top: PANE_TOP.belowMd, borderLeft: `${LOOK_C.line} solid`, borderColor: 'divider',
            boxShadow: '-22px 0 36px -26px rgba(0,0,0,0.45)',
          },
          [t.breakpoints.up('md')]: { top: PANE_TOP.md },
          transform: shown ? 'none' : 'translateX(100%)',
          visibility: shown ? 'visible' : 'hidden',
          // G13 rule 5: one slide, in from the right; reduced motion turns it off. It starts already on screen, so the
          // press is answered on the next frame (rule 4).
          ...(shown ? { animation: 'askPaneSlide 200ms cubic-bezier(.2,0,0,1)' } : {}),
          '@keyframes askPaneSlide': { from: { transform: 'translateX(92%)' }, to: { transform: 'none' } },
          '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
        })}
      >
        <Box data-ask-header="" sx={{ borderBottom: `${LOOK_C.line} solid`, borderColor: 'divider', px: 1, py: 0.5, flex: 'none' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            {/* One line, the whole row but the icons (it was cut to "Any is…" beside the Past word), a step smaller on a phone
                so a usual question fits. Not two lines: a second line moves the header (G13 rule 1, S12 gate). */}
            <Typography id="ask-pane-title" component="h2" noWrap title={paneTitle(turns)} sx={{ flex: 1, minWidth: 0, pl: 1, fontWeight: 650, fontSize: phone ? LOOK_C.type.small : LOOK_C.type.body }}>
              {paneTitle(turns)}
            </Typography>
            <IconButton aria-label={ASK_PANE.newConversation} title={ASK_PANE.newConversation} onClick={() => { forget(); setView('conversation'); setDraft(''); inputRef.current?.focus({ preventScroll: true }); }} sx={quietSx}>
              <AddRoundedIcon />
            </IconButton>
            {/* CVL-770: a phone keeps Past conversations as the clock here; a computer shows its word on the row below. */}
            {phone && (
              <IconButton data-ask-history="" aria-label={ASK_PANE.pastConversations} title={ASK_PANE.pastConversations} aria-pressed={view === 'past' || view === 'memory'} onClick={() => setView((v) => (v === 'past' ? 'conversation' : 'past'))} sx={quietSx}>
                <HistoryRoundedIcon />
              </IconButton>
            )}
            {/* CVL-770: the full Ask page answers only where The Chat is on; elsewhere the button would lead nowhere. */}
            {ask?.chatOn && (
              <IconButton aria-label={ASK_PANE.openFullView} title={ASK_PANE.openFullView} onClick={fullView} sx={quietSx}>
                <OpenInFullRoundedIcon fontSize="small" />
              </IconButton>
            )}
            <IconButton data-ask-close="" aria-label={SHELL.close} title={SHELL.close} onClick={close} sx={quietSx}>
              <CloseRoundedIcon />
            </IconButton>
          </Box>
          {(ctx.chip || ctx.text || !phone) && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              {(ctx.chip || ctx.text) && (
                <Box data-ask-context="" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, flex: 1, minWidth: 0, px: 1, pb: 0.75, fontSize: LOOK_C.type.small, color: 'text.secondary' }}>
                  {ctx.chip && (
                    <Box component="span" data-ask-chip="" sx={{ color: 'primary.main', border: `${LOOK_C.line} solid`, borderColor: 'primary.main', borderRadius: LOOK_C.radius.pill, px: 1, fontWeight: 600 }}>
                      {ctx.chip}
                    </Box>
                  )}
                  {ctx.text && <span>{ctx.text}</span>}
                </Box>
              )}
              {/* CVL-770: a computer's Past conversations, word beside the clock, here so the title keeps its room above. */}
              {!phone && (
                <Button data-ask-history="" aria-pressed={view === 'past' || view === 'memory'} startIcon={<HistoryRoundedIcon />} onClick={() => setView((v) => (v === 'past' ? 'conversation' : 'past'))} sx={{ ml: 'auto', minHeight: LOOK_C.tap, flex: 'none', whiteSpace: 'nowrap', color: 'text.secondary', px: 1, '&:hover': { bgcolor: 'action.hover', color: 'text.primary', textDecoration: 'none' }, '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}>
                  {ASK_PANE.pastConversations}
                </Button>
              )}
            </Box>
          )}
        </Box>
        <Box sx={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex' }}>
          {/* The conversation keeps LATEST_ROOM at its end, the pill's threshold too (askScroll.js): the last line is never under it. */}
          <Box ref={bodyRef} data-ask-body="" onScroll={measure} sx={{ flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', p: 1.5, pb: view === 'conversation' ? `${LATEST_ROOM}px` : 1.5, display: 'flex', flexDirection: 'column', gap: 1.25 }}>
            <AskPaneBody
              view={view} intro={introFor(kind, label)} starters={starters} turns={turns} runs={runs} notice={notice} onPick={pick} ws={ws}
              onPast={hasPast && empty ? () => setView('past') : null}
              // 5a: the room's form is next, so the pane steps aside at every width. NOT "the pane closed" (S24 Q114 (b)).
              onCreateFunnel={(draft) => { if (handFunnelDraft(draft, ws)) { stepAside(); onNavigate('funnels'); close(); } }}
              press={press}
              past={view === 'past' && ws ? <AskPast ws={ws} call={connectCall} currentId={conversationId} onOpen={(id) => { void reopen(id); }} onDeleted={(id) => { if (id === conversationId) forget(); }} /> : null}
              onMemory={ask ? () => { void ask.refreshMemory?.(); setView('memory'); } : null}
              memory={view === 'memory' && ask ? { notes: ask.memory ?? null, failed: Boolean(ask.memoryFailed), onForget: ask.forget } : null}
            />
          </Box>
          {/* CVL-770 (owner 3 Nov): a round button at the bottom right, off the middle of the text it would cover. */}
          {latest && view === 'conversation' && (
            <IconButton
              aria-label={ASK_PANE.latest}
              title={ASK_PANE.latest}
              onClick={() => { const b = bodyRef.current; if (b) b.scrollTop = b.scrollHeight; }}
              sx={{ position: 'absolute', bottom: LATEST_GAP, right: 12, width: LOOK_C.tap, height: LOOK_C.tap, borderRadius: '50%', bgcolor: 'primary.main', color: 'primary.contrastText', boxShadow: '0 2px 8px rgba(0,0,0,0.25)', '&:hover': { bgcolor: 'primary.dark' }, '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
            >
              <ArrowDownwardRoundedIcon />
            </IconButton>
          )}
        </Box>
        <Box component="form" onSubmit={(e) => { e.preventDefault(); void send(); }} sx={{ px: 1.5, pb: 1.5, flex: 'none' }}>
          <Box sx={{ position: 'relative' }}>
            <Box component="label" htmlFor="ask-pane-input" sx={visuallyHidden}>{placeholder}</Box>
            <Box
              component="textarea"
              id="ask-pane-input"
              ref={inputRef}
              data-ask-input=""
              rows={1}
              value={draft}
              readOnly={readOnly}
              placeholder={placeholder}
              aria-describedby={reason ? 'ask-pane-reason' : undefined}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
              sx={fieldSx}
            />
            {/* Send and Stop share one place, so swapping them moves nothing (G13 rule 1); Stop shows the whole time Ask
                works (G17), a real button. Tonal, not ink: in dark it was a white block (Ask Lead's PR C review). */}
            <Box sx={{ position: 'absolute', right: `calc(${LOOK_C.line} + ${GAP}px - (${LOOK_C.tap} - ${DOT}px) / 2)`, bottom: `calc(${LOOK_C.line} + ${GAP}px - (${LOOK_C.tap} - ${DOT}px) / 2)`, display: 'grid', '& > *': { gridArea: '1 / 1' } }}>
              <IconButton type="submit" data-ask-send="" aria-label={ASK_PANE.send} disabled={readOnly} sx={{ ...dotSx('primary.main', 'primary.dark'), color: 'primary.contrastText', visibility: working ? 'hidden' : 'visible' }}>
                <Box component="span" data-dot=""><ArrowUpwardRoundedIcon fontSize="small" /></Box>
              </IconButton>
              <IconButton type="button" data-ask-stop="" aria-label={ASK_PANE.stop} onClick={stop} sx={(t) => ({ ...dotSx('grey.800', 'grey.700'), color: 'background.paper', visibility: working ? 'visible' : 'hidden', ...t.applyStyles('dark', { '& > [data-dot]': { bgcolor: 'grey.300' }, '&:hover > [data-dot]': { bgcolor: 'grey.200' } }) })}>
                <Box component="span" data-dot=""><StopRoundedIcon fontSize="small" /></Box>
              </IconButton>
            </Box>
          </Box>
          <Typography id={reason ? 'ask-pane-reason' : undefined} sx={{ mt: 0.75, fontSize: LOOK_C.type.small, color: 'text.secondary' }}>
            {reason ?? footerFor(kind, page)}
          </Typography>
        </Box>
        <Box role="log" aria-live="polite" aria-relevant="additions" sx={visuallyHidden}>
          {said.map((s, i) => <div key={i}>{s}</div>)}
        </Box>
        <Box role="status" sx={visuallyHidden}>{notice ?? ''}</Box>
      </Box>
    </>
  );
}

AskPane.propTypes = {
  ask: PropTypes.object,
  ws: PropTypes.string,
  page: PropTypes.string,
  range: PropTypes.shape({ key: PropTypes.string, from: PropTypes.string, to: PropTypes.string }),
  dateScoped: PropTypes.bool,
  insights: PropTypes.object,
  onNavigate: PropTypes.func.isRequired,
  disabledReason: PropTypes.string,
};
