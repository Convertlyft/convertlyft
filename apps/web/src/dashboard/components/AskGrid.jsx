import * as React from 'react';
import PropTypes from 'prop-types';
import { ThreadPrimitive } from '@assistant-ui/react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import useMediaQuery from '@mui/material/useMediaQuery';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded';
import { LiveState } from '../internals/useLiveJson';
// R4 / D8a — the composer is the answer's own measure, from the one contract.
import { ANSWER_MAX_REM } from '../internals/askLayout';
import { AskContext } from './ask/AskContext';
import AskRail from './ask/AskRail';
import { AskHomeLeft, AskHomeRight } from './ask/AskHome';
import { HOME_TWO_ZONE_AT, RIGHT_ZONE, homeScroll } from '../internals/askHome';
import { projectComposer } from '../internals/askProjects';
import AskThread from './ask/AskThread';
import AskComposer from './ask/AskComposer';

// Ask — a conversation with Convertlyft about one site.
//
// THE PAGE IS A SHELL, AND THE RUNTIME IS NOT EVEN ITS OWN ANY MORE
// (2026-08-26): Dashboard holds one agent runtime for the whole app — the
// floating launcher on every page and this page share it, so a thread opened
// anywhere is the thread this page shows. The protocol — frames, refusals,
// settle-reads, the deterministic router lane — lives in
// `internals/askRuntime.js`; this file is the full-page layout.
//
// WHAT ANSWERS IT. A model on the owner-locked roster, routed through the
// connect service: it picks which readings to run, the SERVER runs them, and
// the model narrates over the typed result — or simply talks, when the message
// needs no readings. It never produces a figure: every number in the
// conversation is a citation the server rendered from a query, enforced in
// code (apps/connect-server/lib/ask-gate.ts), not asked for in a prompt.
//
// WHAT THE CONVERSATION DOES NOT SHOW, deliberately: the per-turn price. The
// cost of every turn is still recorded against the daily ceiling — the ledger
// did not move — but a person talking to their site is not handed a meter
// reading with every reply. Owner's instruction, 2026-08-25.
//
// THE LAYOUT (DESIGN v2 D14, BAR.md): rail on the left, collapsing to icons;
// the thread column at 36rem — the question, the prose and the composer all
// share it — and at 1200px and up a 320px readings pane runs down its right,
// so every figure's receipt is beside the prose.
//
// EXCEPT ON THE FIRST SCREEN, WHERE THERE IS NO RAIL AT ALL. Judged blind: an
// empty thread showed the 56px icon strip AND the thread column, so the one
// screen every new person sees had two left edges and spent a column on a list
// of nothing. While the thread is empty the two things that strip offered —
// New conversation and History — are labelled text buttons, and they ride the
// front door's OWN header line: the "Ask" eyebrow, inside the same column as
// the headline and the field. A right-aligned row of its own above the thread
// (round 4) only moved the problem — the first screen then had an action row
// at the top right, a greeting column in the top third, and half a screen of
// dead canvas under it, which is three axes for one question. The rail returns
// the moment there is a conversation for it to list.

/** The shell above and below the conversation column — Dashboard's app bar,
 *  its stack gap and its bottom padding — subtracted so the composer docks on
 *  the viewport's last line rather than below it. Only a conversation uses it
 *  (`homeScroll`); Ask home is a page and takes its own height. */
const LOCKED_OFFSET = 140;

/** What this seat is, shown once on the empty screen. */
const PROMISE =
  'Convertlyft has been watching this site. Ask what is happening on it — every figure comes ' +
  'from a real reading and names it; the model on the locked roster never produces a number.';

export const OWNER_ONLY =
  'Ask answers for the workspace owner only right now. The sign-in that reaches the model is the ' +
  'owner sign-in.';

export const SERVICE_DOWN =
  'The connect service is not answering, so nothing can be asked right now. Threads already saved ' +
  'are still there.';

/** The sentence under a disabled composer, in the server's words when it sent one. */
export function disabledLine(ask) {
  if (ask.serviceDown) return SERVICE_DOWN;
  if (typeof ask.denied === 'string') return ask.denied;
  return OWNER_ONLY;
}

export default function AskGrid({ ws, onNavigate, ask, data, error, siteName, feed, pins, projects }) {
  void onNavigate;
  void ws;
  // On a phone the rail folds into a drawer, the widget's own answer
  // (src/widget/Widget.jsx) — an inline rail below the composer would sit
  // under the docked row inside the fixed-height column.
  const [historyOpen, setHistoryOpen] = React.useState(false);
  // BELOW `sm` THE COMPOSER IS THE LAST ROW IN BOTH STATES. A field centred
  // inside the thread's empty block is furthest from the thumb on the one
  // screen every new person sees. `noSsr` because this is a client-only app:
  // without it the first paint puts the field in the wrong place and moves it.
  const phone = useMediaQuery((t) => t.breakpoints.down('sm'), { noSsr: true });

  /**
   * PINS RIDE THE CONTEXT, because assistant-ui renders the message
   * components itself and nothing can hand them props (see AskContext.js).
   * Without this the pin button is `disabled` on every answer forever —
   * `AskActionBar` disables on `!onPin`, and `onPin` had no way to arrive.
   */
  const askWithPins = React.useMemo(() => (ask ? { ...ask, pins } : ask), [ask, pins]);

  if (error || !data) {
    return (
      <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1200px' } }}>
        <LiveState error={error} loading={!data} what="answers need" shape="timeline" />
      </Box>
    );
  }

  const disabled = ask.serviceDown || Boolean(ask.denied);
  // ONE TRUTH FOR "IS THERE A CONVERSATION", read by the height contract below
  // and by the thread itself. `ThreadPrimitive.If` decides what RENDERS; this
  // decides how tall the column is, and the two have to agree or the page
  // locks a viewport around a screen that has no transcript in it.
  const conversing = (ask?.turns ?? []).length > 0;
  const locked = homeScroll(conversing) === 'locked';
  const openProject = (projects?.rows ?? []).find((p) => p.id === projects?.open) ?? null;
  const composerProps = {
    busy: ask.busy,
    disabled,
    disabledReason: disabledLine(ask),
    stopLine: ask.meta.stopLine,
    suggestions: ask.suggestions,
    onSuggest: (text, surface) => ask.send(text, surface),
    siteName,
    // D15 — inside a project the composer names it (`projectComposer`), so a
    // question typed there reads as one about that work.
    placeholder: openProject ? projectComposer(openProject.name) : undefined,
  };

  return (
    <AskContext.Provider value={askWithPins}>
      <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1200px', lg: '1400px' } }}>
        <Stack
          sx={(t) => ({
            gap: 3,
            alignItems: 'stretch',
            // ONE THRESHOLD, AND IT IS `HOME_TWO_ZONE_AT`. This row used to
            // flip on MUI's `md`, which is 900 — so the contract in
            // `askHome.js` said 980, `ask-home.test.ts` asserted 980, and the
            // page rendered 900. Between them the left zone is about 496px,
            // which is the readable composer 980 exists to protect.
            flexDirection: 'column',
            // BELOW `sm` THE GRID IS THE VIEWPORT. Measured on staging
            // 2026-08-30 at 390x844: the document ran to 6,898px and the
            // follow-up composer sat at y=6650 instead of docking. Fixed at
            // the dynamic viewport minus the shell around it — Dashboard.jsx's
            // mobile app-bar offset (mt: xs 8 = 64px), its stack gap
            // (spacing 2 = 16px) and its bottom padding (pb: 5 = 40px) — so
            // only the thread viewport scrolls and the composer is the last
            // flex row, the widget's layout (src/widget/Widget.jsx).
            height: { xs: 'calc(100dvh - 120px)', sm: 'auto' },
            [t.breakpoints.up(HOME_TWO_ZONE_AT)]: {
              flexDirection: 'row',
              // THE VIEWPORT LOCK IS FOR A TRANSCRIPT, AND ONLY FOR ONE
              // (`homeScroll`). Locked around Ask home it turned the front
              // door into the thing the browser squeezed: measured with 18
              // feed cards, the thread root fell 508px -> 90px, the headline
              // was clipped mid-glyph and "Latest" was painted across it.
              ...(locked
                ? { height: `calc(100vh - ${LOCKED_OFFSET}px)`, minHeight: 520 }
                : { height: 'auto' }),
            },
          })}
        >
          {/* NEITHER STANDING COLUMN IS HERE ANY MORE (D8a, D12, F8). The
              conversation screen carried a permanent memory column AND a
              permanent history rail, which is three columns for one question:
              the answer got the narrowest of them. "What Ask knows" moved to
              Ask home's right zone, where what the assistant already knows is
              useful BEFORE a question is asked rather than beside the answer
              to one; history is the slide-in panel below, now on every width
              and not only on a phone. */}
          <Drawer anchor="left" open={historyOpen} onClose={() => setHistoryOpen(false)} slotProps={{ paper: { 'aria-label': 'Conversations', sx: { width: 300, p: 1.5 } } }}>
            <AskRail
              collapsible={false}
              conversations={ask.searchRows ?? ask.conversations}
              activeId={ask.activeId}
              busy={ask.busy}
              onSelect={(id) => {
                ask.openThread(id);
                setHistoryOpen(false);
              }}
              onNew={() => {
                ask.newThread();
                setHistoryOpen(false);
              }}
              onRename={ask.rename}
              onArchive={ask.archive}
              onSearch={ask.search}
              searchQuery={ask.searchQuery}
              searchCapped={ask.searchCapped}
              searchWarning={ask.searchWarning}
            />
          </Drawer>
          {/* ASK HOME'S RIGHT ZONE (D8a), 380px, level with the headline and
              gone the moment a thread is open — the conversation is one
              column, which is what F8 was about. Below 980px the two zones
              stack, and the phone keeps its docked composer either way. */}
          <ThreadPrimitive.If empty>
            <Box
              sx={(t) => ({
                order: 2,
                // HIDDEN BELOW THE THRESHOLD, AND THAT IS CORRECT — I broke
                // this on 2026-09-24 and the owner caught it by looking at the
                // page. I read `display: none` here as "Pinned disappears on a
                // phone" and gave it `width: 100%` instead. It does not
                // disappear: the SAME content is rendered inline in the left
                // column below (`display: { xs: 'block' }`), which is how the
                // zones stack. Removing this made it render TWICE, and the two
                // copies then fought over the fixed-height `100dvh` column at
                // `xs` — the thread's own header was clipped mid-text and the
                // project chips were drawn across it.
                display: 'none',
                [t.breakpoints.up(HOME_TWO_ZONE_AT)]: {
                  display: 'block',
                  width: RIGHT_ZONE,
                  flexShrink: 0,
                  alignSelf: 'flex-start',
                  // NOT STICKY, AND THAT IS MEASURED RATHER THAN CHOSEN. Ask
                  // home is a page now, so a long feed scrolls the whole row
                  // and Pinned leaves the right column empty on the way down;
                  // `position: sticky` is the obvious answer and it does
                  // nothing here. Dashboard's `main` is `overflow: 'auto'`
                  // with no height of its own, so it is a scroll container
                  // that never scrolls — it captures sticky and then never
                  // moves it, while the WINDOW is what actually scrolls.
                  // Measured: scrollHeight === clientHeight === 4835 on main,
                  // the zone tracking the row's top at y = -1935. Making it
                  // stick means giving `main` a height, which is the shell's
                  // decision and not this surface's.
                },
              })}
            >
              <AskHomeRight memory={ask.memory} memoryFailed={ask.memoryFailed} onForget={ask.forget} pins={pins} />
            </Box>
          </ThreadPrimitive.If>
          <Stack sx={{ flexGrow: 1, minWidth: 0, maxWidth: { xs: `${ANSWER_MAX_REM}rem`, lg: `calc(${ANSWER_MAX_REM}rem + 344px)` }, mx: 'auto', minHeight: 0, width: '100%' }}>
            {/* Once the thread has begun the rail is back from sm up, so only
                the phone still needs its own way in. */}
            <ThreadPrimitive.If empty={false}>
              <Stack
                direction="row"
                sx={{ justifyContent: 'flex-end', alignItems: 'center', gap: 0.5, flexShrink: 0 }}
              >
                <IconButton
                  size="small"
                  aria-label="Show conversations"
                  onClick={() => setHistoryOpen(true)}
                >
                  <HistoryRoundedIcon sx={{ fontSize: 18 }} />
                </IconButton>
              </Stack>
            </ThreadPrimitive.If>
            <AskThread
              // The viewport hands its unused height to the slots below when
              // there is no conversation in it (D8a put them there).
              empty={(ask?.turns ?? []).length === 0}
              siteName={siteName}
              greeting={PROMISE}
              hint={ask.meta.coverage}
              composer={phone ? null : <AskComposer {...composerProps} autoFocus />}
              actions={
                <>
                  <Button
                    size="small"
                    startIcon={<AddRoundedIcon sx={{ fontSize: 18 }} />}
                    onClick={ask.newThread}
                    disabled={ask.busy}
                    sx={{ color: 'text.secondary' }}
                  >
                    New conversation
                  </Button>
                  <Button
                    size="small"
                    startIcon={<HistoryRoundedIcon sx={{ fontSize: 18 }} />}
                    onClick={() => setHistoryOpen(true)}
                    sx={{ color: 'text.secondary' }}
                  >
                    History
                  </Button>
                </>
              }
            />
            {/* THE LEFT ZONE'S SLOTS, under the composer. Empty until S6, S8
                and S10 fill them, each showing the sentence the PRD wrote for
                it rather than an empty list — a feed with nothing in it reads
                as "nothing changed", which is a claim nobody made. */}
            <ThreadPrimitive.If empty>
              {/* THE ONE CHILD ALLOWED TO SCROLL, AND ONLY WHERE A CHILD HAS
                  TO. Above `sm` the row is not locked any more, so a scroller
                  here would be a second one inside a page that already
                  scrolls — and it is what let the browser take the overflow
                  out of the front door instead of out of the list. On a phone
                  the column IS locked, because the composer docks under it;
                  there the slots take the free room and scroll, and the front
                  door above them is fixed at its own height. */}
              <Box
                sx={{
                  width: '100%',
                  maxWidth: `${ANSWER_MAX_REM}rem`,
                  flexGrow: { xs: 1, sm: 0 },
                  minHeight: 0,
                  overflowY: { xs: 'auto', sm: 'visible' },
                }}
              >
                <AskHomeLeft
                  hasEvents={feed?.hasEvents === true}
                  threads={ask.conversations}
                  projects={projects}
                  onOpenThread={ask.openThread}
                  feed={feed}
                  onRetry={feed?.reload}
                  onDismiss={feed?.dismiss}
                  onApprove={feed?.approve}
                  onDraft={feed?.draft}
                  // THE ONLY PLACE A CARD STARTS A TURN (D5), and it carries
                  // `feed` as its door so D13a counts it as one.
                  onAsk={(card) => ask.send(`About this: ${card.title}`, null, null, null, 'feed')}
                />
                {/* THE STACKED HALF OF THE TWO ZONES. It hands over to the
                    standalone right zone at `HOME_TWO_ZONE_AT`, the same
                    number that one uses — this said `md` (900) while that one
                    said 980, so between 900 and 979 BOTH were on screen. */}
                <Box sx={(t) => ({ display: 'block', [t.breakpoints.up(HOME_TWO_ZONE_AT)]: { display: 'none' } })}>
                  <AskHomeRight memory={ask.memory} memoryFailed={ask.memoryFailed} onForget={ask.forget} pins={pins} />
                </Box>
              </Box>
            </ThreadPrimitive.If>

            {/* Docked on the empty screen too, on a phone. */}
            {phone ? (
              <ThreadPrimitive.If empty>
                <Box sx={{ width: '100%' }}>
                  <AskComposer {...composerProps} autoFocus />
                </Box>
              </ThreadPrimitive.If>
            ) : null}
            {/* Docked once the conversation has begun. */}
            <ThreadPrimitive.If empty={false}>
              <Box sx={{ maxWidth: `${ANSWER_MAX_REM}rem`, width: '100%' }}>
                <AskComposer {...composerProps} followUp />
              </Box>
            </ThreadPrimitive.If>
          </Stack>
        </Stack>
      </Box>
    </AskContext.Provider>
  );
}

AskGrid.propTypes = {
  ask: PropTypes.object.isRequired,
  feed: PropTypes.object,
  projects: PropTypes.object,
  data: PropTypes.any,
  error: PropTypes.any,
  onNavigate: PropTypes.func.isRequired,
  siteName: PropTypes.string,
  ws: PropTypes.string,
};
