import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import { visuallyHidden } from '@mui/utils';
import { ASK_PANE } from '../../../../../../packages/db/src/owner-words';
import { LOOK_C } from '../../../shared-theme/lookC';
import { lineMark } from '../../internals/askPaneRunner';
import { askedOnLine } from '../../internals/askConversations';
import { answerShown } from '../../internals/askPane';
import AskPaneAnswer from './AskPaneAnswer';
import AskPaneFeedback from './AskPaneFeedback';
import { cardsById } from '../../internals/askPress';
import AskPressCard from './AskPressCard';
import AskMemory from './AskMemory';

// CVL-661 Ask S10: what the pane's body shows. Before a question: what Ask reads on this page (or what it can help
// with where it cannot read, G21) and the starters from the site's own to-dos. With one: each question and the lines
// Ask writes for it, in the order they come, only ever added (R3-1). S11 (visible thinking) replaces the line list
// with the ticking checklist that folds to "What Ask did · N ›", and adds the answer; S14 (CVL-667) fills Past conversations
// and shows a reopened conversation's answers as written and dated.

/** Each mark as a word for screen readers, and a glyph for the eye (S12: trail marks carry words). */
const MARKS = {
  working: ['●', ASK_PANE.markWorking],
  done: ['✓', ASK_PANE.markDone],
  stopped: ['–', ASK_PANE.markStopped],
  failed: ['×', ASK_PANE.markFailed],
};

function Starter({ starter, onPick }) {
  const { text, slot } = starter;
  return (
    <ButtonBase
      onClick={() => onPick(starter)}
      sx={{
        justifyContent: 'flex-start', textAlign: 'left', minHeight: LOOK_C.tap, px: 1.5, py: 1, maxWidth: '100%',
        border: `${LOOK_C.line} solid`, borderColor: 'divider', borderRadius: LOOK_C.radius.pill, fontSize: LOOK_C.type.body,
        color: 'text.primary', overflowWrap: 'anywhere', '&.Mui-focusVisible': { outline: `${LOOK_C.focus} solid`, outlineColor: 'primary.main' },
      }}
    >
      <span>
        {slot ? text.slice(0, slot.start) : text}
        {slot && (
          <Box component="span" sx={{ color: 'primary.main', bgcolor: 'action.hover', borderRadius: LOOK_C.radius.tag, px: 0.5 }}>
            {text.slice(slot.start, slot.end)}
          </Box>
        )}
        {slot ? text.slice(slot.end) : null}
      </span>
    </ButtonBase>
  );
}
Starter.propTypes = { starter: PropTypes.object.isRequired, onPick: PropTypes.func.isRequired };

const ENDED = ['done', 'failed', 'cancelled'];

// CVL-770 (owner 3 Nov: "the motion of response is slow … like when I prompt Claude, I see something like an
// interstitial"): what arrives fades in (from 0.4, never from blank: S12 rule 2), and the mark of what Ask is on now
// pulses. Reduced motion: neither (S12 rule 5).
const arrive = { animation: 'askArrive 180ms ease-out', '@keyframes askArrive': { from: { opacity: 0.4 }, to: { opacity: 1 } }, '@media (prefers-reduced-motion: reduce)': { animation: 'none' } };
const pulse = { animation: 'askPulse 1.2s ease-in-out infinite', '@keyframes askPulse': { '0%, 100%': { opacity: 1 }, '50%': { opacity: 0.3 } }, '@media (prefers-reduced-motion: reduce)': { animation: 'none' } };

function Turn({ turn, run, newest, onCreateFunnel = null, cards = [], press = null, ws = null }) {
  const steps = (run?.steps ?? []).filter((s) => s.visible?.label);
  // CVL-661 follow-up: a question reopened from Past conversations (S14), or one asked here that has ended, shows its
  // answer as written and when it was asked; a stopped or unfinished one says no answer was written.
  const ended = turn.past || ENDED.includes(run?.status);
  // CVL-770 (pitch walk 3 Nov): a question asked here whose answer didn't arrive ends in ×, never a trail of ✓ alone.
  const failed = !turn.past && run?.status === 'failed';
  const answer = turn.past ? turn.answer : run?.status === 'done' ? run.answer : null;
  const askedAt = turn.past ? turn.askedAt : run?.steps?.[0]?.created_at ?? null;
  // While Ask works and none of its lines is the one it is on: "Starting…" before its first line, "Thinking…" after.
  const marks = steps.map((s) => lineMark(s, run.status));
  const between = !ended && !marks.includes('working');
  // CVL-770 5a: the funnel Ask drafted and could not save, on its step (sent only to a seat that may save it). A turn
  // that draws a funnel card offers it there alone: Apply is the one way it happens (Apply check, live 4 Nov).
  const carded = press && cards.some((c) => c.tool === 'cvl_create_funnel');
  const draft = ended && !turn.past && !carded ? [...(run?.steps ?? [])].reverse().find((s) => s.visible?.funnel_draft)?.visible.funnel_draft ?? null : null;
  return (
    <Box data-ask-turn="" data-ask-newest={newest ? '' : undefined} sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box sx={{ alignSelf: 'flex-end', maxWidth: '85%', bgcolor: 'action.hover', borderRadius: '12px 12px 4px 12px', px: 1.5, py: 1, overflowWrap: 'anywhere' }}>
        {turn.question}
      </Box>
      {steps.length > 0 && (
        <Box component="ol" data-ask-trail="" aria-label={ASK_PANE.whatAskDid} sx={{ m: 0, pl: 1.25, listStyle: 'none', borderLeft: '2px solid', borderColor: 'divider', display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          {steps.map((s, i) => {
            const [glyph, word] = MARKS[marks[i]];
            return (
              <Box component="li" key={s.step_no} data-ask-trail-line="" sx={{ display: 'flex', gap: 1, alignItems: 'baseline', fontSize: LOOK_C.type.small, overflowWrap: 'anywhere', ...arrive }}>
                <Box component="span" data-ask-mark="" sx={{ flex: 'none', width: '1em', color: 'text.secondary', ...(marks[i] === 'working' ? pulse : {}) }}>
                  <span aria-hidden="true">{glyph}</span>
                  <Box component="span" sx={visuallyHidden}>{word}</Box>
                </Box>
                <span>{s.visible.label}</span>
              </Box>
            );
          })}
        </Box>
      )}
      {/* CVL-770 (owner 3 Nov): a question just sent says so at once, and Ask keeps saying it is on it between its lines,
          until its next line or the answer arrives. Not a trail line: the S12 gate's "text only grows" rule reads those,
          and this one goes. Keyed by the lines shown, so it is a new line after each one, never one that moves. */}
      {between && (
        <Box key={steps.length} data-ask-working-line="" sx={{ display: 'flex', gap: 1, alignItems: 'baseline', pl: 1.25, borderLeft: '2px solid', borderColor: 'divider', fontSize: LOOK_C.type.small, color: 'text.secondary', ...arrive }}>
          <Box component="span" aria-hidden="true" sx={{ flex: 'none', width: '1em', ...pulse }}>{MARKS.working[0]}</Box>
          {steps.length === 0 ? <span data-ask-starting="">{ASK_PANE.starting}</span> : <span data-ask-thinking="">{ASK_PANE.thinking}</span>}
        </Box>
      )}
      {ended && askedAt && (
        <Typography data-ask-asked-on="" sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary' }}>{askedOnLine(askedAt)}</Typography>
      )}
      {ended && answer ? (
        <Box data-ask-answer="" sx={{ fontSize: LOOK_C.type.body, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', ...(turn.past ? {} : arrive) }}>
          {/* The full view's parser (answer-blocks.mjs): lists, bold and headings as React elements, never innerHTML. */}
          <AskPaneAnswer text={answerShown(answer)} />
          {/* CVL-664: this run's done answer (a past one is not this run's turn); `answer` is set only once it is done. */}
          {!turn.past && ws && run?.turnId ? <AskPaneFeedback ws={ws} turnId={run.turnId} initial={run.feedback ?? null} /> : null}
        </Box>
      ) : failed ? (
        <Box data-ask-failed-line="" sx={{ display: 'flex', gap: 1, alignItems: 'baseline', pl: 1.25, borderLeft: '2px solid', borderColor: 'divider', fontSize: LOOK_C.type.small, color: 'text.secondary', ...arrive }}>
          <Box component="span" aria-hidden="true" sx={{ flex: 'none', width: '1em' }}>{MARKS.failed[0]}</Box>
          <span>{ASK_PANE.didNotFinish}</span>
        </Box>
      ) : ended ? (
        <Typography data-ask-no-answer="" sx={{ fontSize: LOOK_C.type.body, color: 'text.secondary' }}>{ASK_PANE.noAnswer}</Typography>
      ) : null}
      {draft && onCreateFunnel && (
        <Box data-ask-funnel-draft="" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.75 }}>
          <Typography sx={{ fontSize: LOOK_C.type.body, color: 'text.secondary' }}>{ASK_PANE.funnelReady}</Typography>
          <Button variant="contained" size="small" onClick={() => onCreateFunnel(draft)} sx={{ minHeight: LOOK_C.tap }}>{ASK_PANE.createThisFunnel}</Button>
        </Box>
      )}
      {/* CVL-770 S24: each change this turn proposed, under its answer; Apply is the only way it happens. */}
      {press && cards.map((c) => <AskPressCard key={c.id} card={c} note={press.notes[c.id] ?? null} onApply={press.apply} />)}
    </Box>
  );
}
Turn.propTypes = { turn: PropTypes.object.isRequired, run: PropTypes.object, newest: PropTypes.bool, onCreateFunnel: PropTypes.func, cards: PropTypes.array, press: PropTypes.object, ws: PropTypes.string };

/** The pane's text link (Your past conversations, What Ask knows about this site): a 44 px tap, the primary colour. */
function TextLink({ onClick, children }) {
  return (
    <ButtonBase onClick={onClick} sx={{ alignSelf: 'flex-start', minHeight: LOOK_C.tap, color: 'primary.main', fontSize: LOOK_C.type.body, fontWeight: 600, '&.Mui-focusVisible': { outline: `${LOOK_C.focus} solid`, outlineColor: 'primary.main' } }}>
      {children}
    </ButtonBase>
  );
}
TextLink.propTypes = { onClick: PropTypes.func.isRequired, children: PropTypes.node.isRequired };

export default function AskPaneBody({ view, intro, starters, turns, runs, notice, onPick, past = null, onPast = null, onCreateFunnel = null, press = null, onMemory = null, memory = null, ws = null }) {
  const cards = cardsById(runs);
  // CVL-770 (4 Nov): the notes Ask keeps, with AskMemory's own Delete; the runtime's list, re-read after a delete.
  if (view === 'memory') return memory && <AskMemory notes={memory.notes} failed={memory.failed} onForget={memory.onForget} compact />;
  if (view === 'past') {
    // S14: the pane hands in Past conversations (AskPast); without it, the line that says where they will be.
    const list = past ?? <Typography sx={{ color: 'text.secondary', fontSize: LOOK_C.type.body }}>{ASK_PANE.pastEmpty}</Typography>;
    // CVL-770: above the list, the way to what Ask knows about this site (a press can keep a note there).
    return onMemory ? <><TextLink onClick={onMemory}>{ASK_PANE.whatAskKnows}</TextLink>{list}</> : list;
  }
  return (
    <>
      {notice && <Typography role="note" sx={{ fontSize: LOOK_C.type.body, color: 'text.secondary' }}>{notice}</Typography>}
      {turns.length === 0 ? (
        <>
          {intro && (
            <Box>
              <Typography component="p" sx={{ fontWeight: 650, fontSize: LOOK_C.type.body }}>{intro.head}</Typography>
              {intro.line && <Typography component="p" sx={{ color: 'text.secondary', fontSize: LOOK_C.type.body }}>{intro.line}</Typography>}
            </Box>
          )}
          {/* CVL-770 (UX review 3 Nov A3): starters as pills in a row that wraps, never a full-width box that reads as a field. */}
          {starters.length > 0 && (
            <Box data-ask-starters="" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              {starters.map((s) => <Starter key={s.key} starter={s} onPick={onPick} />)}
            </Box>
          )}
          {/* CVL-770: an empty new conversation links to Past conversations when there are some. */}
          {onPast && (
            <TextLink onClick={onPast}>{ASK_PANE.yourPast}</TextLink>
          )}
        </>
      ) : (
        <Box data-ask-convo="" sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {turns.map((t, i) => (
            <Turn
              key={t.clientTurnId} turn={t} run={runs[t.clientTurnId]} newest={i === turns.length - 1} onCreateFunnel={onCreateFunnel} ws={ws}
              cards={t.turnId ? [...cards.values()].filter((c) => c.turn_id === t.turnId) : []} press={press}
            />
          ))}
        </Box>
      )}
    </>
  );
}

AskPaneBody.propTypes = {
  view: PropTypes.oneOf(['conversation', 'past', 'memory']).isRequired,
  intro: PropTypes.shape({ head: PropTypes.string, line: PropTypes.string }),
  starters: PropTypes.array.isRequired,
  turns: PropTypes.array.isRequired,
  runs: PropTypes.object.isRequired,
  notice: PropTypes.string,
  onPick: PropTypes.func.isRequired,
  past: PropTypes.node,
  /** CVL-770: opens Past conversations from an empty new conversation; null when there are none. */
  onPast: PropTypes.func,
  /** CVL-770 5a: hands a funnel Ask drafted to Funnels, Make your own (the pane opens it there; nothing is saved). */
  onCreateFunnel: PropTypes.func,
  /** CVL-770 S24: Apply on each card (askPress.js useAskPress): `{ notes, apply }`. */
  press: PropTypes.shape({ notes: PropTypes.object, apply: PropTypes.func }),
  /** CVL-770: opens what Ask knows about this site from Past conversations. */
  onMemory: PropTypes.func,
  /** CVL-770: the runtime's notes for the memory view: `{ notes, failed, onForget }`. */
  memory: PropTypes.shape({ notes: PropTypes.array, failed: PropTypes.bool, onForget: PropTypes.func }),
  /** CVL-664: the site, for Helpful / Not helpful under this run's done answer; null shows none. */
  ws: PropTypes.string,
};
