import * as React from 'react';
import PropTypes from 'prop-types';
import { ThreadPrimitive } from '@assistant-ui/react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Collapse from '@mui/material/Collapse';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import KeyboardArrowDownRoundedIcon from '@mui/icons-material/KeyboardArrowDownRounded';
import { READINGS_GUTTER, WIDE_SLAB } from './AskContext';
import { ANSWER_MAX_REM } from '../../internals/askLayout';
import { AskAssistantMessage, AskUserMessage } from './AskMessage';

// The conversation, on assistant-ui's thread primitives.
//
// EMPTY, it is the front door: an eyebrow, the one question, the composer in
// the middle of the screen and the starters under it. Once a turn exists the
// composer docks at the bottom (the surface renders that one) and the
// transcript takes the room.
//
// The viewport follows the stream while the person is at the bottom and stops
// following the moment they scroll up to reread something; the arrow appears
// only after they have scrolled away, at the right edge where it covers no
// words.
//
// `role="log"` with `aria-live="polite"` because the answer ARRIVES rather
// than appearing: a person reading with a screen reader would otherwise be
// told nothing at all while text streams onto the page.
//
// ONE LINE UNDER THE FIELD. The promise and the coverage sentence used to be
// printed in full below the composer, two grey paragraphs outweighing the
// thing they were explaining, so the eye finished on prose rather than on the
// place to type. The first sentence stays in the open; the rest folds behind
// "What Ask can read". Folded, not cut — the claim that every figure comes
// from a real reading is the argument this product makes.

/** The first sentence, and everything after it. */
function firstSentence(text) {
  const at = String(text ?? '').indexOf('. ');
  if (at === -1) return [text ?? '', ''];
  return [text.slice(0, at + 1), text.slice(at + 2)];
}

export default function AskThread({ siteName, greeting, hint, composer, compact, actions, empty = false }) {
  const [open, setOpen] = React.useState(false);
  /**
   * THE THREAD COLUMN STOPS CLAIMING HEIGHT WHEN IT HOLDS NOTHING (D8a).
   *
   * Both this Root and the viewport inside it are `flexGrow: 1`. In the fixed
   * 860px column that is right for a conversation and wrong for Ask home,
   * where the chips, the feed and "Jump back in" sit BELOW: measured at
   * 1745px, the viewport ran to 751 while its content ended at 469. Shrinking
   * only the viewport moved the white up into this Root rather than removing
   * it, so both have to yield.
   *
   * Phone is untouched: AskGrid docks the composer as the last flex row there
   * and that wants the room above it.
   */
  const [lead, rest] = firstSentence(greeting);
  const more = [rest, hint].filter(Boolean).join(' ');
  return (
    <ThreadPrimitive.Root
      style={{
        // THE FRONT DOOR TAKES ITS OWN HEIGHT AND REFUSES TO GIVE IT BACK.
        //
        // `flexGrow: 0` was already right and was already here, at widths
        // above 980. `flexShrink` was not, and that is the whole of the
        // overlay the owner photographed: a flex child that clips its own
        // overflow, sitting in a locked column next to a list with 18 cards
        // in it, will be squeezed — measured 508px -> 90px, headline clipped
        // mid-glyph, composer sliced, "Latest" painted across the words.
        //
        // The phone changed with it, and on purpose: it used to grow here so
        // the docked composer had room above it, which meant the SLOTS were
        // the ones squeezed instead — the same bug pointed the other way.
        // AskGrid gives the free room to the slots now, and they are the one
        // child there allowed to scroll.
        flexGrow: empty ? 0 : 1,
        flexShrink: empty ? 0 : 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
        // THE THREAD IS THE CONTAINER EVERY TURN MEASURES ITSELF AGAINST. The
        // slab, the readings pane and the chevron all used viewport
        // breakpoints, and this component is mounted in a 420px popover and in
        // the widget as readily as on the Ask page. It is named so the queries
        // read as questions about the thread rather than about the screen.
        containerType: 'inline-size',
        containerName: 'askthread',
      }}
    >
      {/* THE SCROLLING REGION IS TOP-ANCHORED. INVERTED IN ROUND 7, NOT
          DELETED: round 5 centred it (`safe center`) to close the dead white a
          one-turn thread left under it, and the cost was then measured blind —
          the whole transcript jumps ~95px between the 1s and the 2s frame of a
          wait, because a centred column re-centres itself every time it grows,
          and a small settled turn floats in the middle of a 1250px canvas with
          no edge to sit on. First words first, at the top, on every frame.
          The round-5 lesson stands on its own feet: `flex-start` cannot clip
          its own overflow out of reach at the TOP, which is the exact failure
          plain `center` had. */}
      {/* R3 — THE VIEWPORT'S SCROLL-TO-BOTTOM, TURNED OFF WHERE IT FIGHTS US.
          This said `autoScroll` was "gone, deliberately" because the prop had
          been removed. Removing it does nothing: it is a prop with a DEFAULT,
          and assistant-ui defaults it, and three siblings, to true —
          `autoScroll`, `scrollToBottomOnRunStart`, `scrollToBottomOnInitialize`
          and `scrollToBottomOnThreadSwitch`.

          Measured on production 2026-09-24: opening a finished thread from
          "Jump back in" parked the viewport at the BOTTOM — scrollTop 251,
          distanceFromBottom 0, the first line of the answer 251px above the
          top edge. The one thing the person came back for, out of sight. That
          is `onInitialize` and `onThreadSwitch`, and both are off below.

          I FIRST TURNED OFF ONLY THOSE TWO AND SAID `autoScroll` COULD STAY,
          on the grounds that `landingTarget` returns `follow` for a turn in
          flight. Measured against a fixture thread: it made no difference —
          scrollTop 2042 of 2042, the answer's first line 2042px above the top
          edge. `autoScroll` pins the view to the bottom on its own. With it
          also false the same thread lands at `answerTop = 0`, with the first
          line of the answer at the top of the viewport.

          SO `follow` IS IMPLEMENTED IN AskMessage INSTEAD, from the same
          `landingTarget` decision — otherwise an answer would write itself off
          the bottom of the screen. `onRunStart` stays: jumping to the question
          you just asked is what you want. The pill below is how a reader goes
          to the end by choice. */}
      <ThreadPrimitive.Viewport
        autoScroll={false}
        scrollToBottomOnInitialize={false}
        scrollToBottomOnThreadSwitch={false}
        asChild
      >
        <Box
          role="log"
          aria-live="polite"
          aria-label="Conversation"
          sx={{
            // IT CLAIMS THE COLUMN'S HEIGHT ONLY WHEN THERE IS A CONVERSATION
            // IN IT. Measured at 1745px with the front door topped: the
            // viewport ran 66 -> 751 (685px) while its content ended at 469,
            // so 282px of white sat INSIDE it, between the composer and the
            // first slot. `flexGrow: 1` in an 860px fixed column does that —
            // the slots took 175 and the viewport swallowed the rest.
            //
            // AND THE PHONE NO LONGER KEEPS `flexGrow: 1` EITHER WAY. It did,
            // so the docked composer had room above it — which meant the
            // SLOTS were what the locked column squeezed instead. AskGrid
            // gives the free room to them now.
            flexGrow: empty ? 0 : 1,
            minHeight: 0,
            // AND IT NEVER CLIPS WHAT IT IS NOT SCROLLING. `auto` on an empty
            // viewport is what turned a squeeze into a silent clip: the
            // headline lost its descenders and the composer its bottom half,
            // inside an 90px scroll box nobody could see was a scroll box.
            // With nothing to scroll there is nothing for `auto` to buy.
            overflowY: empty ? 'visible' : 'auto',
            px: 0.5,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'flex-start',
          }}
        >
          {/* THE FRONT DOOR IS ONE VERTICAL AXIS, AND IT CENTRES ITSELF. The
              empty block used to be pushed down by 18vh and left hanging
              there, so a 1200px screen showed a greeting in its top third and
              ~500px of dead canvas under it. It is optically centred in the
              room its own wrapper takes below — and that centring is `safe`,
              because plain `center` in a scrolling region clips its overflow
              at the TOP, out of reach. */}
          <ThreadPrimitive.Empty>
            {/* AND ON A PHONE IT STARTS AT THE TOP. INVERTED IN ROUND 7, NOT
                DELETED: round 6 weighted this block to the BOTTOM at `xs`,
                because optically centred the headline sat between two ~400px
                dead bands with the docked field far below it. The cure was
                worse. AskGrid already docks the composer as its own last flex
                row on a phone, so weighting the front door down as well only
                stacks ~700px of white ON TOP of the headline — the first
                screen a new person sees then opens on nothing. The field is
                under the thumb already; the words go where words go. The
                prefix stays `safe` so an edit back toward flex-end cannot
                land unsafely and clip its overflow out of reach at the TOP —
                the round-5 lesson, kept. This wrapper takes the free space so
                the centring at `sm` has something to happen in, and it exists
                only while the thread is empty. */}
            <Box
              sx={{
                // TOP, AT EVERY WIDTH — changed 2026-09-25 after the owner
                // looked at the rendered page. This was `safe center` from
                // `sm` up, and the history above explains why: the front door
                // was ALONE in the column then, so centring it beat leaving
                // ~500px of dead canvas under a greeting stuck in the top
                // third.
                //
                // D8a put content under it. Ask home now carries the project
                // chips, "Since you were last here" and "Jump back in" below
                // this block, so centring it does not remove the dead canvas
                // — it MOVES it, into a ~200px void between the composer and
                // the first slot, measured at 1745px. It also pushes the
                // headline ~170px down the page, which is why the right zone
                // was not "starting level with the headline" as D8a asks in
                // those words.
                //
                // `safe` is kept, and that is the round-5 lesson rather than
                // habit: plain alignment in a scrolling region can clip its
                // own overflow at the TOP, out of reach.
                // `flexGrow` stays: with `safe flex-start` it changes nothing
                // about where the front door sits, and the phone's docked
                // composer wants the wrapper to take the room above it.
                flexGrow: 1,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'safe flex-start',
                pb: { xs: 2, sm: 0 },
              }}
            >
              <Box sx={{ py: compact ? 3 : 4, maxWidth: 640, mx: 'auto', width: '100%' }}>
                {/* THE HEADER LINE OF THE FRONT DOOR: what this is on the left,
                    and what can be done about it on the right. The actions ride
                    this line rather than a row of their own above the thread,
                    so the whole screen is one column on one axis. */}
                <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 1, mb: 0.75 }}>
                  <Typography
                    variant="caption"
                    sx={(t) => ({ color: 'text.secondary', fontFamily: t.typography.fontFamilyMono, fontSize: 12, letterSpacing: '0.06em', textTransform: 'uppercase' })}
                  >
                    Ask
                  </Typography>
                  {actions ? (
                    <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, flexShrink: 0 }}>
                      {actions}
                    </Stack>
                  ) : null}
                </Stack>
                <Typography variant="h5" component="h1" sx={{ fontWeight: 650, letterSpacing: '-0.02em', fontSize: compact ? 20 : 24, mb: 2 }}>
                  {siteName ? `What do you want to know about ${siteName}?` : 'What do you want to know?'}
                </Typography>
                {composer}
                {lead ? (
                  <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 2 }}>
                    {lead}
                  </Typography>
                ) : null}
                {/* WHAT ASK CAN AND CANNOT SEE, available before the first
                    question rather than after a wrong answer. The limit is in
                    the same breath as the offer — voice law — and one press
                    away rather than in the reader's way. */}
                {more ? (
                  <Box sx={{ mt: 0.5 }}>
                    <Typography
                      component="button"
                      type="button"
                      variant="caption"
                      onClick={() => setOpen((v) => !v)}
                      aria-expanded={open}
                      sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 0.25,
                        color: 'text.secondary',
                        bgcolor: 'transparent',
                        border: 'none',
                        p: 0,
                        cursor: 'pointer',
                        font: 'inherit',
                        fontSize: 12,
                        '&:hover': { color: 'text.primary' },
                      }}
                    >
                      What Ask can read
                      <ExpandMoreRoundedIcon
                        sx={{ fontSize: 16, transition: 'transform 150ms ease-out', transform: open ? 'none' : 'rotate(-90deg)' }}
                      />
                    </Typography>
                    <Collapse in={open}>
                      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
                        {more}
                      </Typography>
                    </Collapse>
                  </Box>
                ) : null}
              </Box>
            </Box>
          </ThreadPrimitive.Empty>
          {/* THE TRANSCRIPT STARTS AT THE TOP. It was briefly bottom-anchored
              — an auto top margin on a wrapper here — to close the gap a
              one-turn thread left above the composer; the cure was worse: the
              reply then opened under most of a screen of white and the page
              appeared to have loaded nothing. First words first. */}
          <ThreadPrimitive.Messages
            components={{ UserMessage: AskUserMessage, AssistantMessage: AskAssistantMessage }}
          />
          <Box sx={{ height: 24, flexShrink: 0 }} />
        </Box>
      </ThreadPrimitive.Viewport>
      {/* THE CHEVRON RIDES THE ANSWER COLUMN, NOT THE VIEWPORT. It was
          `bottom: 12, right: 12` on this root, and the root is the whole
          centred slab — so at `lg` the chevron sat at the right edge of the
          READINGS gutter, floating alone in the lower-right void with no
          column under it. This layer is centred on the same slab the turn is
          (AskMessage's `mx: 'auto'`) and steps in by the readings gutter at
          lg, so the chevron lands on the PROSE's right edge. The layer itself
          takes no clicks; the button does.

          AND IT SITS AT THE EDGE IT SCROLLS TOWARD. INVERTED IN ROUND 7, NOT
          DELETED: round 6 raised it to 56px to clear the newest answer's
          copy/share/regenerate/vote row. It could never have landed on that
          row — ScrollToBottom is disabled, `opacity: 0` and no pointer
          events, for as long as the viewport IS at the newest answer, so the
          button only exists while the reader has scrolled away from it. The
          48px was clearance bought against a collision that cannot happen,
          and it left the control hanging in the middle of the lower right.

          AND IT IS NOT MOUNTED AT ALL ON THE FRONT DOOR. The primitive
          disables itself when the viewport has nothing below it, which is
          true of an empty thread — until the viewport is squeezed, and then
          the front door itself is what lies below, so the control enables and
          anchors `bottom: 8` of a root that is now shorter than its own
          headline. That is the pill drawn across the words in the owner's
          photograph. A screen with no transcript has nothing to go to the
          latest of, so it has no control for it. */}
      {empty ? null : (
      <Box
        sx={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 8,
          display: 'flex',
          justifyContent: 'center',
          pointerEvents: 'none',
        }}
      >
        <Box
          sx={{ position: 'relative', width: '100%', maxWidth: `${ANSWER_MAX_REM}rem`, [WIDE_SLAB]: { maxWidth: `calc(${ANSWER_MAX_REM}rem + ${READINGS_GUTTER}px)` } }}
        >
          {/* "↓ Latest", labelled. The primitive already disables itself when
              there is nothing below the viewport, which is `showLatest`'s rule
              (askScroll.js) enforced by assistant-ui; the label is what makes
              the control say where it goes instead of only which way. */}
          <ThreadPrimitive.ScrollToBottom asChild>
            <Button
              size="small"
              aria-label="Go to the latest answer"
              startIcon={<KeyboardArrowDownRoundedIcon fontSize="small" />}
              sx={{
                position: 'absolute',
                bottom: 0,
                right: 4,
                [WIDE_SLAB]: { right: READINGS_GUTTER + 4 },
                pointerEvents: 'auto',
                bgcolor: 'background.paper',
                border: '1px solid',
                borderColor: 'divider',
                boxShadow: 2,
                transition: 'opacity 180ms ease-out',
                '&:disabled': { opacity: 0, pointerEvents: 'none' },
                '&:hover': { bgcolor: 'action.hover' },
                borderRadius: 999,
                px: 1.25,
                textTransform: 'none',
                color: 'text.secondary',
              }}
            >
              Latest
            </Button>
          </ThreadPrimitive.ScrollToBottom>
        </Box>
      </Box>
      )}
    </ThreadPrimitive.Root>
  );
}

AskThread.propTypes = {
  actions: PropTypes.node,
  compact: PropTypes.bool,
  composer: PropTypes.node,
  empty: PropTypes.bool,
  greeting: PropTypes.string,
  hint: PropTypes.string,
  siteName: PropTypes.string,
};
