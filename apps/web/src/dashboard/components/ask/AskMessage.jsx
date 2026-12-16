import * as React from 'react';
import PropTypes from 'prop-types';
import { MessagePrimitive } from '@assistant-ui/react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import AskAnswer from './AskAnswer';
import Readings from './AskReadings';
import { landingTarget } from '../../internals/askScroll';
import { ANSWER_MAX_REM, READINGS_MAX, READINGS_MIN, readingsTabLabel } from '../../internals/askLayout';
import AskActionBar from './AskActionBar';
import AskApplied from './AskApplied';
import AskExecute from './AskExecute';
import AskCharts from './AskCharts';
import { WIDE_SLAB, useAsk, useTurn } from './AskContext';
import { ShareDialog } from './AskDialogs';
import AskProposals from './AskProposals';
import AskQuestion from './AskQuestion';
import AskRelated from './AskRelated';
import AskSteps from './AskSteps';

// One turn of a conversation. The person's message sits in a quiet pill on
// the same left edge the answer uses; the assistant answers in prose — steps line, answer blocks, charts,
// proposal cards, action bar, follow-ups — with the readings the answer is
// made of in a pane beside it on a wide screen and behind a pill below.
//
// WHAT DID NOT MOVE AN INCH: every figure in the prose is a citation the
// server rendered — the model cannot type a numeral — and the receipt proving
// it is one click away, not deleted. The cost of every turn is still recorded
// against the daily ceiling; it lives in the ledger, not in the conversation.
//
// WHAT THIS SITE CANNOT PRODUCE A NUMBER FOR NO LONGER RENDERS HERE. Owner
// decision, 2026-08-29: the block crowded out the answer it was qualifying.
// The limits themselves are NOT dropped — `turn.cannotMeasure` still arrives
// on both live frames and on the stored row, and the Telegram digest still
// prints the full list.


/** The person's message — a quiet pill on the answer's own left edge. A
 *  thread that alternates between a right gutter and a left column zig-zags,
 *  and there is no single edge for the eye to run down. */
export function AskUserMessage() {
  const turn = useTurn();
  return (
    <MessagePrimitive.Root>
      <Box sx={{ display: 'flex', justifyContent: 'flex-start', mt: 3, maxWidth: `${ANSWER_MAX_REM}rem` }}>
        <Box sx={{ maxWidth: '82%', px: 2, py: 1.25, bgcolor: 'action.hover', borderRadius: '18px', borderTopLeftRadius: '6px' }}>
          <Typography sx={{ fontSize: 16, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{turn?.question ?? ''}</Typography>
        </Box>
      </Box>
    </MessagePrimitive.Root>
  );
}

export function AskAssistantMessage() {
  const turn = useTurn();
  const ask = useAsk();
  const [readingsOpen, setReadingsOpen] = React.useState(false);
  const answerRef = React.useRef(null);
  const [share, setShare] = React.useState({ open: false, state: null, turnId: null });
  const openReadings = React.useCallback(() => setReadingsOpen(true), []);

  const refused = turn?.status === 'refused';
  const writing = turn?.status === 'streaming';
  // THE WAIT ENDS ON THE FIRST TOKEN AND ON NOTHING ELSE. The readings now
  // land on screen seconds before it (the `meta` frame's sheet, askFrames.js),
  // and ending the wait when THEY arrive would stop the clock while the model
  // is still writing — a page frozen at 3s for another six seconds.
  const thinking = Boolean(writing && !turn?.answer);
  const readingsCount = new Set((turn?.citations ?? []).map((c) => c.id)).size;

  /** Mint (or re-show) the link for `targetId` and open the dialog. */
  const openShare = React.useCallback(
    async (targetId) => {
      if (!ask || !targetId) return { ok: false, line: 'There is no finished answer to share yet.' };
      setShare({ open: true, state: { busy: true }, turnId: targetId });
      const res = await ask.share(targetId);
      setShare({ open: true, state: res.ok ? { url: res.url } : { error: res.error ?? 'failed' }, turnId: targetId });
      return res.ok ? { ok: true, line: 'The link is ready — copy it from the dialog.' } : { ok: false, line: 'The link could not be made right now.' };
    },
    [ask],
  );

  // THE LEDGER OPENS ITSELF WHILE THE ANSWER IS BEING WRITTEN. On a wide
  // screen the pane is always drawn; below lg it is a disclosure, and the
  // control that opens it — the action bar's "N readings" pill — does not
  // exist until the turn has finished. So a phone would have spent the whole
  // wait on one status line while the figures sat in the client. It STAYS open
  // when the prose arrives: a ledger that shows itself for six seconds and
  // then hides is a worse jump than one that never showed.
  React.useEffect(() => {
    if (thinking && readingsCount > 0) setReadingsOpen(true);
  }, [thinking, readingsCount]);

  /**
   * R3 — THE VIEW LANDS AT THE START OF THE ANSWER when the turn finishes.
   *
   * It used to land at the BOTTOM of the thread, which on anything shorter
   * than the screen is past the answer: the one thing the person waited for
   * scrolled itself out of sight the moment it arrived. `landingTarget` is the
   * decision (askScroll.js); this only applies it, once per turn, so a later
   * re-render cannot yank a reader who has since scrolled away.
   */
  const landedRef = React.useRef(null);
  React.useEffect(() => {
    const target = landingTarget({ status: turn?.status, turnId: turn?.id ?? null });
    /**
     * `follow` IS OURS NOW. The viewport's own `autoScroll` used to provide it
     * — and also dragged the view to the bottom the moment a finished thread
     * was opened, which is the whole defect. With it off, following an answer
     * as it is written has to be done here, or the text would write itself off
     * the bottom of the screen. `turn.answer` is in the deps for exactly that:
     * the effect has to re-run as the answer grows, not only when it ends.
     */
    if (target.to === 'follow') {
      answerRef.current?.scrollIntoView({ block: 'end' });
      return;
    }
    if (target.to !== 'answer-start' || landedRef.current === target.turnId) return;
    landedRef.current = target.turnId;
    answerRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [turn?.status, turn?.id, turn?.answer]);

  if (!turn) return null;

  return (
    <MessagePrimitive.Root>
      <Box
        ref={answerRef}
        sx={{
          // `scroll-margin-top` is what makes "the start of the answer" mean
          // the start of the answer rather than its first line jammed against
          // the top edge of the viewport.
          scrollMarginTop: 12,
          mt: 1.5,
          // 36rem, down from 46: at the wider measure a 16px body set about
          // 90 characters to the line, and the eye loses the start of the
          // next one on the return sweep. This is 65–72, where prose is set.
          //
          // AND THE PAIR IS ONE SLAB, CENTRED. Judged blind, round 3: the
          // prose hung off the left edge with a card floating beside its head,
          // so the turn read as two unrelated columns. The readings column is
          // 320px — a label and its figure on one line, which 300 did not
          // always hold — and the two are centred together.
          //
          // THE SLAB IS ASKED OF THE THREAD, NOT THE WINDOW — see WIDE_SLAB.
          // R4 / D8a — THE ANSWER AND ITS EVIDENCE, SIDE BY SIDE. The prose
          // column is capped at 46rem rather than fixed at 36: measured at
          // 1745px, a centred 36rem column left ~390px of dead canvas on each
          // side. The readings column is a RANGE, so the extra width goes to
          // the prose first and the evidence takes what it needs, not more.
          [WIDE_SLAB]: {
            display: 'grid',
            gridTemplateColumns: `minmax(0, ${ANSWER_MAX_REM}rem) minmax(${READINGS_MIN}px, ${READINGS_MAX}px)`,
            maxWidth: `calc(${ANSWER_MAX_REM}rem + ${READINGS_MAX}px + 24px)`,
          },
          mx: 'auto',
          columnGap: 3,
          // The actions belong to the reply being read, not to the page: they
          // surface on hover and stay put where hover does not exist.
          '& .ask-actions': { opacity: 0.55, transition: 'opacity 150ms ease-out' },
          '&:hover .ask-actions, &:focus-within .ask-actions': { opacity: 1 },
          '@media (hover: none)': { '& .ask-actions': { opacity: 1 } },
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <AskSteps steps={turn.steps} status={turn.status} running={writing} thinking={thinking} statusLine={turn.statusLine} reasoning={turn.reasoning} />

          {/* R4 — ANSWER / READINGS, in a thread too narrow to hold both at
              once. The count rides in the label so the evidence is one tap
              away AND says how much of it there is. The strip is hidden by the
              same container query that makes the two columns, so a wide thread
              never shows a tab for something already on screen beside it. */}
          {readingsCount > 0 ? (
            <Box
              role="tablist"
              aria-label="Answer and readings"
              sx={{ display: 'flex', gap: 2, mb: 1, borderBottom: '1px solid', borderColor: 'divider', [WIDE_SLAB]: { display: 'none' } }}
            >
              {[
                { key: 'answer', label: 'Answer' },
                { key: 'readings', label: readingsTabLabel(readingsCount) },
              ].map((t) => (
                <Typography
                  key={t.key}
                  component="button"
                  type="button"
                  role="tab"
                  aria-selected={(t.key === 'readings') === readingsOpen}
                  onClick={() => setReadingsOpen(t.key === 'readings')}
                  sx={{
                    font: 'inherit',
                    fontSize: 14,
                    bgcolor: 'transparent',
                    border: 'none',
                    borderBottom: '2px solid',
                    borderColor: (t.key === 'readings') === readingsOpen ? 'primary.main' : 'transparent',
                    color: (t.key === 'readings') === readingsOpen ? 'text.primary' : 'text.secondary',
                    px: 0,
                    py: 0.5,
                    cursor: 'pointer',
                  }}
                >
                  {t.label}
                </Typography>
              ))}
            </Box>
          ) : null}

          {/* THE ANSWER PANEL. In a narrow thread the tabs above swap it for
              the readings; in a wide one both are on screen at once and this
              never hides, whichever tab was last pressed. */}
          <Box
            sx={{
              display: readingsOpen && readingsCount > 0 ? 'none' : 'block',
              [WIDE_SLAB]: { display: 'block' },
            }}
          >
          {/* A REFUSAL REPLACES THE ANSWER, it never sits under one. */}
          {refused ? (
            <Typography sx={{ fontSize: 16, lineHeight: '26px', color: 'text.secondary', fontStyle: 'italic' }}>{turn.refusal}</Typography>
          ) : (
            <MessagePrimitive.Parts components={{ Text: AskAnswer }} />
          )}
          {!refused && turn.refusal ? (
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>{turn.refusal}</Typography>
          ) : null}
          {turn.couldNotRead?.length ? (
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
              {`Could not be read for this answer: ${turn.couldNotRead.join(' · ')}`}
            </Typography>
          ) : null}

          {/* THE QUESTION THIS TURN ENDED ON, if it asked one (T5.2) — live and on reopen alike. */}
          <AskQuestion asked={turn.asked} />

          {/* A CHART IS DRAWN FROM WHAT THE ANSWER CITED, and which readings
              it cited is settled only when the turn ends. Drawn off the sheet
              the `meta` frame lays down, a bar chart would appear at 2s and
              vanish at 20s when `done` narrows the citations to the ones the
              prose used. */}
          {refused || writing ? null : <AskCharts citations={turn.citations} />}

          {/* WHAT THE TURN ACTUALLY CHANGED, above the offers. A receipt for
              something done outranks an offer of something that might be, and
              on a turn that both wrote and nominated, the owner's first
              question is what already happened. */}
          {/* WHAT IS RUNNING NOW, above what has already finished: a pull in
              flight is the more urgent of the two, and it resolves into its own
              line rather than moving. */}
          <AskExecute execute={turn.execute} />
          <AskApplied applied={turn.applied} />

          {/* The agent's nominations — owner-pressed, never agent-pressed. */}
          <AskProposals proposals={turn.proposals} onShareAnswer={() => openShare(ask?.resolveShareTarget(turn.id) ?? null)} />

          {turn.mode === 'router' ? (
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
              Answered from to-dos already measured, without AI.
            </Typography>
          ) : null}

          </Box>

          {writing || refused ? null : (
            /* D6 — PIN KEEPS THE QUESTION. `onPin` reaches this component through
               the context, because assistant-ui renders messages itself and props
               cannot be handed in. Without it `AskActionBar` disables the button on
               every answer forever, which is what production did. */
            <AskActionBar
              turn={turn}
              onPin={
                ask?.pins?.create
                  ? (t) => ask.pins.create(t?.question ?? turn.question, ask.page ?? null, ask.rangeKey ?? null)
                  : undefined
              }
              readingsCount={readingsCount}
              readingsOpen={readingsOpen}
              onToggleReadings={() => setReadingsOpen((v) => !v)}
            />
          )}
        </Box>

        {refused ? null : <Readings citations={turn.citations} turnId={turn.id} open={readingsOpen} onOpen={openReadings} />}

        <Box sx={{ minWidth: 0, [WIDE_SLAB]: { gridColumn: 1 } }}>
          <AskRelated turn={turn} />
        </Box>
      </Box>
      <ShareDialog
        open={share.open}
        state={share.state}
        onClose={() => setShare((s) => ({ ...s, open: false }))}
        onRevoke={async () => {
          if (share.turnId && ask) await ask.revokeShare(share.turnId);
          setShare({ open: false, state: null, turnId: null });
        }}
      />
    </MessagePrimitive.Root>
  );
}
