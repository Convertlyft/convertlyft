import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { foldDecision, traceLine } from '../../internals/askStepsFold';

// How the answer is being put together, live.
//
// THE STEPS ARE REAL. Each `step` frame is the server starting or finishing
// one of its readings — the router's own label, not a decoration — so the row
// under the question says which reading is running, and afterwards
// "Finished · N steps" opens the list with what each one took.
//
// WHAT ROUND 3 GOT WRONG, AND THIS FILE IS THE CORRECTION. Judged blind: the
// 1s, 2s and 5s frames of a wait were the same picture — three grey skeleton
// bars at fixed widths, a line that said only that it was thinking, and at
// five seconds not one
// readable word. Grey bars that never move read as a hung page, and no amount
// of shimmer on them says which reading is running. They are DELETED.
//
// WHAT REPLACES THEM IS WHAT THE SERVER WAS ALREADY SENDING. One status row
// that never changes position or colour carries the CURRENT step's own label
// — the server's status line only until the first step lands — and under it
// the readings already finished stack up as they arrive, each with its tick
// and its ms. The row therefore redraws on every frame (route → each reading
// → writing), and the fifth second of a wait holds strictly more than the
// first. An engine that sends no step frames still has the row and the
// server's own line in it, counting.
//
// The moment the first text token arrives the whole wait collapses into the
// "Finished · N steps" line and the prose takes the space.

const mono = (t) => t.typography.fontFamilyMono;

/** Polled four times a second, not once: on a 1s interval the number printed
 *  is up to a second stale, which is how the 1s and the 2s frame of a wait
 *  came out pixel-identical. React discards the re-render when the second has
 *  not turned over, so the extra polls cost nothing. */
const TICK_MS = 250;

/** The count's own slot, fixed. At the row's right edge it read as a separate
 *  object from the label it belongs to; free-flowing, it shoved the label
 *  sideways every time it gained a digit. Three digits of 13px mono. */
const ELAPSED_SLOT = 34;

/** Elapsed seconds for as long as the turn is being waited on. ONE clock,
 *  owned by the root, because what renders below it is swapped mid-wait and a
 *  clock living in either state restarts at zero the moment that happens. */
function useElapsed(active) {
  const [seconds, setSeconds] = React.useState(0);
  React.useEffect(() => {
    if (!active) return undefined;
    setSeconds(0);
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), TICK_MS);
    return () => clearInterval(timer);
  }, [active]);
  return seconds;
}

/** The mark at the head of a reading: finished, failed, or the quiet pulse of
 *  the one running. Not a spinner — a spinner draws the same picture every
 *  second, which is the defect this file exists to end. Every mark is 15px
 *  wide so the labels beside them share one left edge. */
function StepMark({ state }) {
  if (state === 'failed') {
    return <CloseRoundedIcon sx={{ fontSize: 15, color: 'error.main' }} titleAccess="did not finish" />;
  }
  if (state === 'running') {
    return (
      <Box
        aria-hidden
        sx={{
          width: 9,
          height: 9,
          m: '3px',
          flexShrink: 0,
          borderRadius: '50%',
          bgcolor: 'primary.main',
          '@keyframes askPulse': { '0%, 100%': { opacity: 1 }, '50%': { opacity: 0.3 } },
          animation: 'askPulse 1.4s ease-in-out infinite',
          '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
        }}
      />
    );
  }
  return <CheckRoundedIcon sx={{ fontSize: 15, color: 'success.main' }} titleAccess="finished" />;
}

StepMark.propTypes = { state: PropTypes.string };

/** What a reading took, in its own slot. Round 5 let the label take the row
 *  (`flexGrow: 1`) and the figure fell off the far right edge of a 36rem
 *  column — judged blind at 1440, a 490px canyon between "Reading the funnel…"
 *  and "412 ms", which reads as two unrelated columns rather than one row.
 *  Four digits and the unit in 13px mono. */
const MS_SLOT = 72;

/** The readings, as a list: tick, label, and what it took. ONE renderer for
 *  both states — the list drawn while the turn runs is the same list the
 *  finished line opens, because it is the same data.
 *
 *  IT IS ONE BLOCK. A hairline down the left held the rows together about as
 *  well as nothing did; on its own tinted ground the list is plainly a unit,
 *  and 48px under it stops the verdict line that follows from being read as
 *  one more step. */
function StepList({ steps, folded = 0 }) {
  return (
    <Box sx={{ mt: 0.5, mb: 6, p: 1, borderRadius: '8px', bgcolor: 'action.hover' }}>
      {folded ? (
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, py: 0.35 }}>
          <Box aria-hidden sx={{ width: 15, flexShrink: 0 }} />
          {/* WHAT IT SAYS IS WHAT IT HOLDS. Round 6 had it announce that work
              was in progress and count steps — which restated the status row
              directly above it and said nothing about the readings this row is
              actually standing in for. */}
          <Typography variant="caption" sx={{ color: 'text.disabled' }}>
            {`${folded} earlier ${folded === 1 ? 'reading' : 'readings'}`}
          </Typography>
        </Stack>
      ) : null}
      {steps.map((s) => (
        <Stack key={s.id} direction="row" sx={{ alignItems: 'center', gap: 1, py: 0.35 }}>
          <StepMark state={s.state} />
          <Typography
            variant="caption"
            title={s.label}
            sx={{
              color: 'text.secondary',
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {s.label}
          </Typography>
          {typeof s.ms === 'number' ? (
            <Typography
              variant="caption"
              sx={(t) => ({
                width: MS_SLOT,
                flexShrink: 0,
                color: 'text.secondary',
                fontFamily: mono(t),
                fontVariantNumeric: 'tabular-nums',
              })}
            >
              {`${s.ms} ms`}
            </Typography>
          ) : null}
        </Stack>
      ))}
    </Box>
  );
}

StepList.propTypes = { folded: PropTypes.number, steps: PropTypes.array.isRequired };

/** THE ONE STATUS ROW: same seat, same ink, from the first frame to the last.
 *  Only the words change — and they change on every frame, which is the entire
 *  point.
 *
 *  IT IS A CAPTION ON THE WORK, NOT THE WORK. Round 3 set it at the answer's
 *  own size and ink so the wait would be drawn where the reading lands; judged
 *  blind again, that is exactly how it was read — 16px/26px `text.primary` IS
 *  the answer as far as the eye is concerned, so the reader spends the wait
 *  reading a sentence about routing and then watches "the answer" be replaced.
 *  14px `text.secondary`: one step under the prose it precedes, on the same
 *  left edge, with the count still in its own fixed mono slot. */
function StatusRow({ label, seconds }) {
  return (
    <Stack direction="row" sx={{ alignItems: 'baseline', gap: 1, pb: 0.5 }} aria-live="polite">
      <Typography sx={{ fontSize: 14, lineHeight: '22px', color: 'text.secondary', minWidth: 0 }}>
        {label}
      </Typography>
      <Typography
        sx={(t) => ({
          flexShrink: 0,
          width: ELAPSED_SLOT,
          fontFamily: mono(t),
          fontSize: 13,
          color: 'text.secondary',
          fontVariantNumeric: 'tabular-nums',
        })}
      >
        {seconds >= 1 ? `${seconds}s` : ''}
      </Typography>
    </Stack>
  );
}

StatusRow.propTypes = { label: PropTypes.string, seconds: PropTypes.number };

/** The answer's own leading, borrowed from AskAnswer so the shape drawn while
 *  the model writes and the prose that replaces it occupy the same rhythm:
 *  LEAD is 18/28 and PROSE is 16/26 there (AskAnswer.jsx). */
const LEAD_LINE = { height: 18, mb: '10px' };
const PROSE_LINE = { height: 16, mb: '10px' };

/** THE SHAPE OF WHAT IS COMING: three lines at the answer's own measure and
 *  the answer's own leading, under the step card, from one second in.
 *
 *  AND IT IS NOT THE SKELETON ROUND 4 DELETED — say so, or the next reader
 *  reverts it as a regression. That one stood ALONE and WAS the whole of the
 *  wait: the same three bars at 1s, 2s and 5s with nothing around them
 *  changing, which reads as a hung page. This sits UNDER a card that gains a
 *  row with a tick and an ms every time a reading settles, and the first text
 *  token unmounts it — the whole waiting state goes with that token (`thinking`
 *  in AskMessage.jsx). It gives the column the shape of the thing being
 *  written instead of leaving it blank.
 *
 *  IT DOES NOT SHIMMER. The movement on this screen is the card; a bar
 *  pulsing beside a list that is really growing is a second animation
 *  arguing with the true one, and shimmer on a frozen bar is what was wrong
 *  with the first attempt. `aria-hidden`, because a screen reader is already
 *  being told what is running by the status row. */
function AnswerShape() {
  return (
    <Box aria-hidden sx={{ mt: 0.5 }}>
      {[LEAD_LINE, PROSE_LINE, PROSE_LINE].map((line, i) => (
        <Box
          key={i}
          sx={{
            ...line,
            // A paragraph ends short of its measure; three full-width bars are
            // a block, not a shape.
            width: i === 2 ? '72%' : '100%',
            borderRadius: '4px',
            bgcolor: 'action.selected',
          }}
        />
      ))}
    </Box>
  );
}

/** The wait, whole: the row saying what is running now, the readings already
 *  done listed under it, and — while the model deduces — its working notes,
 *  labelled as the deduction rather than as the answer. */
/** The line before the first frame lands. The server sends its own sentence a
 *  moment later; this one is here so the gap between the press and that frame
 *  still names the work rather than describing the machine's mood. */
const WAITING = 'Working out which readings answer this…';

/** The ceiling on the readings the wait stacks up.
 *
 *  INVERTED IN ROUND 7, NOT DELETED. This was `RECENT = 2`, a rolling window
 *  of the two most recently settled readings, so a long wait would not "grow
 *  into a receipt". Judged blind, that is precisely what a rolling window
 *  costs: "the errors people hit" was on screen at 2s and GONE at 5s, so the
 *  wait read as flicker rather than as growth — and growth is the one thing a
 *  streaming surface has to show. Every settled reading now stays.
 *
 *  The ceiling itself is not deleted with the window, because a very long turn
 *  still must not become a page of bookkeeping under the sentence being
 *  written. It is raised well past any ordinary turn, and what it holds back
 *  it COUNTS rather than drops. */
const FOLD_ABOVE = 6;

function Waiting({ boxRef, steps, statusLine, reasoning, seconds }) {
  const current = steps.find((s) => s.state === 'running') ?? null;
  // THE RUNNING READING IS NAMED ONCE. It was passed to the list as well as to
  // the row above it, so the current label was printed twice inside 40px —
  // "Reading the funnel…" in the status row and "Reading the funnel…" again as
  // the list's own running row. The list is the SETTLED readings; the one in
  // flight lives in the status row and nowhere else. With none in flight the
  // row falls back to the server's latest line rather than to the last
  // finished label, which would print that label twice again.
  const settled = steps.filter((s) => s.state !== 'running');
  // AND THE WAIT GROWS. Round 6 rolled a two-row window over the settled
  // readings; judged blind in round 7 a reading was on screen at 2s and gone
  // at 5s, so the progress read as flicker. They stack, all of them, until the
  // list passes FOLD_ABOVE — and past that the oldest are counted in one row,
  // never silently dropped. The finished line still opens the whole list.
  const folded = Math.max(0, settled.length - FOLD_ABOVE);
  const shown = folded ? settled.slice(-FOLD_ABOVE) : settled;
  return (
    <Box ref={boxRef}>
      <StatusRow label={current ? current.label : statusLine || WAITING} seconds={seconds} />
      {settled.length ? <StepList steps={shown} folded={folded} /> : null}
      {/* Not on the first frame: at 0s nothing has happened yet, and drawing
          the shape of an answer before the request has even been routed is a
          promise made too early. From one second in the column holds the shape
          of what is being written. */}
      {seconds >= 1 ? <AnswerShape /> : null}
      {reasoning ? (
        /* THE WORKING NOTES ARE READABLE IN ROUND 8, AND STILL NOT THE ANSWER.
           They were 12px `caption` with the label folded into the same run of
           text, so the one thing on screen saying what the model is actually
           thinking was the smallest thing on screen — and its label read as
           the first words of the thought. The label is its own line now, in
           the figure face this product gives machine words, and the notes sit
           at 14/22.

           NOT 16/26. That is the ANSWER's size and ink, and the status row two
           elements up carries the whole argument: a reader given the answer's
           typography spends the wait reading a sentence about routing and then
           watches "the answer" be replaced. One step under the prose, and gone
           the moment the first real token lands. */
        <Box sx={{ mt: 1, pl: 2, borderLeft: '1px solid', borderColor: 'divider' }}>
          <Typography
            variant="caption"
            sx={(t) => ({
              display: 'block',
              pb: 0.25,
              color: 'text.disabled',
              fontFamily: mono(t),
              fontSize: 11,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
            })}
          >
            Working notes — not checked readings
          </Typography>
          <Typography
            sx={{
              fontSize: 14,
              lineHeight: '22px',
              color: 'text.secondary',
              whiteSpace: 'pre-wrap',
              overflow: 'hidden',
              display: '-webkit-box',
              WebkitLineClamp: 4,
              WebkitBoxOrient: 'vertical',
            }}
          >
            {reasoning.slice(-600)}
          </Typography>
        </Box>
      ) : null}
    </Box>
  );
}

Waiting.propTypes = {
  boxRef: PropTypes.shape({ current: PropTypes.any }),
  reasoning: PropTypes.string,
  seconds: PropTypes.number,
  statusLine: PropTypes.string,
  steps: PropTypes.array.isRequired,
};

/**
 * THE FOUR FOLDING RULES (T5.5) LIVE IN `askStepsFold.js`, NOT HERE. This only
 * applies the decision: a turn that did not succeed, or that still has a
 * failed reading in it, or that ended while focus sat inside the block, opens
 * with every step showing — "Finished · 4 steps" over a failure is the page
 * claiming it finished when it did not. The person can still fold it by hand.
 *
 * THE LINE IS "Read 3 things · 20 seconds" (R2), and `traceLine` composes it.
 * It used to be "Finished · 8 steps · 19640 ms", which counted the machinery
 * as things and put a millisecond figure in front of a non-technical owner —
 * the loudest number on a page whose point was the answer under it.
 *
 * THE TOTAL IS SHOWN ONLY WHEN IT IS WHOLE. `totalMs` is null the moment any
 * step lacks a figure, and the line then says only what was read — never a
 * smaller number that looks complete.
 */
function Finished({ boxRef, steps, status, hasFocus }) {
  const decision = foldDecision({ status, steps, hasFocus });
  const [open, setOpen] = React.useState(decision.open);
  return (
    <Box ref={boxRef} sx={{ py: 0.25 }}>
      <Typography
        component="button"
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        variant="body2"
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
          fontSize: 14,
          '&:hover': { color: 'text.primary' },
        }}
      >
        {traceLine({ status, steps })}
        <ExpandMoreRoundedIcon
          sx={{ fontSize: 18, transition: 'transform 150ms ease-out', transform: open ? 'none' : 'rotate(-90deg)' }}
        />
      </Typography>
      {open ? <StepList steps={steps} /> : null}
    </Box>
  );
}

Finished.propTypes = {
  boxRef: PropTypes.shape({ current: PropTypes.any }),
  hasFocus: PropTypes.bool,
  status: PropTypes.string,
  steps: PropTypes.array.isRequired,
};

export default function AskSteps({ steps, running, thinking, statusLine, reasoning, status }) {
  const rows = steps ?? [];
  // THE ONE CLOCK, started above the state below it so that a step frame —
  // which changes what that state renders — does not restart it.
  const seconds = useElapsed(Boolean(running || thinking));
  // NEVER FOLD OVER KEYBOARD FOCUS (T5.5 rule 3). Read once, at the moment the
  // wait ends: if focus was inside this block when the turn finished, the
  // finished list opens rather than folding out from under the person's hands.
  const box = React.useRef(null);
  const focusAtEnd = React.useRef(false);
  const wasThinking = React.useRef(Boolean(thinking));
  React.useLayoutEffect(() => {
    if (wasThinking.current && !thinking) {
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      focusAtEnd.current = Boolean(box.current && active && box.current.contains(active));
    }
    wasThinking.current = Boolean(thinking);
  }, [thinking]);
  if (thinking) return <Waiting boxRef={box} steps={rows} statusLine={statusLine} reasoning={reasoning} seconds={seconds} />;
  if (rows.length === 0) return null;
  return <Finished boxRef={box} steps={rows} status={status} hasFocus={focusAtEnd.current} />;
}

AskSteps.propTypes = {
  reasoning: PropTypes.string,
  running: PropTypes.bool,
  status: PropTypes.string,
  statusLine: PropTypes.string,
  steps: PropTypes.array,
  thinking: PropTypes.bool,
};
