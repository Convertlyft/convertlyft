import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';
import { approvalLine, approvalVerb, cardAction, feedState, withoutRetry } from '../../internals/askFeed';

// "SINCE YOU WERE LAST HERE" (D5, D9, D10).
//
// Every card is built from a row this product already wrote — an insight or a
// watch trip — so nothing here spent anything while the owner was away, and
// every word on a card came out of a script rather than out of a narration.
//
// NOTHING APPLIES ON THE FIRST CLICK. Pressing the action opens the approval
// card IN PLACE, showing exactly what will change; a second, separate press is
// the approval. That is D10, and it is the promise the rest of the product
// makes too.
//
// AN EMPTY LIST IS NEVER SHOWN AS A LIST. The four states and their sentences
// are in `internals/askFeed.js`, so the copy an owner reads is asserted
// without a DOM.

/** The approval card, mounted under the card whose action opened it. Home's
 *  "Needs you" mounts the same one, so Add a to-do asks twice there too. */
export function Approval({ card, action, onApprove, onDraft, onCancel }) {
  const [state, setState] = React.useState({ phase: action.drafted ? 'drafting' : 'offered', reason: null });
  const [draft, setDraft] = React.useState(null);

  /**
   * A DRAFTED ACTION IS WRITTEN BEFORE IT IS OFFERED. The card says
   * "Drafting…" while the turn runs, then shows what will change. A draft that
   * failed or was refused applies NOTHING and leaves Cancel — which is the
   * whole point of drafting before approving.
   */
  React.useEffect(() => {
    if (!action.drafted) return undefined;
    let live = true;
    void (async () => {
      const out = await onDraft(card, action);
      if (!live) return;
      setDraft(out?.applied ?? null);
      setState(
        out?.drafted
          ? { phase: 'offered', reason: null }
          : { phase: 'failed', reason: out?.reason ?? null },
      );
    })();
    return () => {
      live = false;
    };
  }, [action, card, onDraft]);

  const approve = async () => {
    setState({ phase: 'running', reason: null });
    const outcome = await onApprove(card, action);
    setState(outcome.ok ? { phase: 'done', reason: null } : { phase: 'failed', reason: outcome.reason ?? null });
  };

  const line = approvalLine(state.phase, { action: action.label, reason: state.reason });
  const settled = state.phase === 'done';

  return (
    <Box sx={{ mt: 1, p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: '6px' }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {action.label}
      </Typography>
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.25 }}>
        {action.summary}
      </Typography>
      {/* THE DRAFT, VERBATIM. What Approve will save, shown before it is. */}
      {Array.isArray(draft) && draft.length > 0 ? (
        <Box sx={{ mt: 1, p: 1, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
          {draft.map((row, i) => (
            <Typography key={i} variant="caption" sx={{ display: 'block' }}>
              {typeof row === 'string' ? row : (row?.what ?? row?.title ?? JSON.stringify(row))}
            </Typography>
          ))}
        </Box>
      ) : null}
      {line ? (
        <Typography
          variant="caption"
          sx={{ display: 'block', mt: 1, color: settled ? SEVERITIES.win.ink : SEVERITIES.warn.ink }}
        >
          {line}
        </Typography>
      ) : null}
      {settled ? null : (
        <Stack direction="row" sx={{ gap: 1, mt: 1.25 }}>
          <Button
            size="small"
            variant="contained"
            onClick={approve}
            disabled={state.phase === 'running' || state.phase === 'drafting'}
          >
            {approvalVerb(state.phase)}
          </Button>
          <Button color="inherit" size="small" onClick={onCancel} sx={{ color: 'text.secondary' }}>
            Cancel
          </Button>
        </Stack>
      )}
    </Box>
  );
}

Approval.propTypes = {
  action: PropTypes.object.isRequired,
  card: PropTypes.object.isRequired,
  onApprove: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
  // Absent with Ask switched off; then no action is `drafted`, so none is called.
  onDraft: PropTypes.func,
};

export default function AskFeed({ cards, failed, hasEvents, lastVisit, onAsk, onDismiss, onApprove, onDraft, onRetry }) {
  const [openCard, setOpenCard] = React.useState(null);
  const state = feedState({ failed, cards, hasEvents, lastVisit });

  if (state.kind !== 'cards') {
    return (
      <Stack direction="row" sx={{ gap: 1, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {/* The button below IS the retry, so the sentence does not say it
              a second time an inch to the left. */}
          {state.kind === 'failed' && onRetry ? withoutRetry(state.line) : state.line}
        </Typography>
        {state.kind === 'failed' && onRetry ? (
          <Button size="small" onClick={onRetry} sx={{ p: 0, minWidth: 0 }}>
            Try again
          </Button>
        ) : null}
      </Stack>
    );
  }

  return (
    <Stack sx={{ gap: 1.5 }}>
      {cards.map((card) => {
        const action = cardAction(card, { canDraft: Boolean(onDraft) });
        const severity = SEVERITIES[card.severity] ?? SEVERITIES.info;
        return (
          <Box key={card.id} sx={{ p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: '8px' }}>
            <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
              {/* THE LABEL AND THE COLOUR TRAVEL TOGETHER, always — voice.md. */}
              <Chip size="small" label={severity.label} sx={severity.chip} />
              {card.isNew ? <Chip size="small" label="new" variant="outlined" /> : null}
              <Typography variant="body2" sx={{ fontWeight: 600, minWidth: 0 }}>
                {card.title}
              </Typography>
            </Stack>
            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}>
              {[card.rule, card.detectedSaid].filter(Boolean).join(' · ')}
            </Typography>
            {card.body ? (
              <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
                {card.body}
              </Typography>
            ) : null}
            <Stack direction="row" sx={{ gap: 1, mt: 1, flexWrap: 'wrap' }}>
              {/* THE ONLY PLACE A CARD STARTS AN ASK TURN, and it carries the
                  door it came through so D13a can count it. Absent while Ask
                  is switched off. */}
              {onAsk ? (
                <Button size="small" onClick={() => onAsk(card, 'feed')} sx={{ color: 'text.secondary' }}>
                  Continue in chat
                </Button>
              ) : null}
              {action ? (
                <Button size="small" onClick={() => setOpenCard(card.id)} sx={{ color: 'text.secondary' }}>
                  {action.label}
                </Button>
              ) : null}
              <Button color="inherit" size="small" onClick={() => onDismiss(card)} sx={{ color: 'text.secondary' }}>
                Dismiss
              </Button>
            </Stack>
            {openCard === card.id && action ? (
              <Approval
                card={card}
                action={action}
                onApprove={onApprove}
                onDraft={onDraft}
                onCancel={() => setOpenCard(null)}
              />
            ) : null}
          </Box>
        );
      })}
    </Stack>
  );
}

AskFeed.propTypes = {
  cards: PropTypes.array,
  failed: PropTypes.bool,
  hasEvents: PropTypes.bool,
  lastVisit: PropTypes.string,
  onApprove: PropTypes.func.isRequired,
  onAsk: PropTypes.func,
  onDraft: PropTypes.func,
  onDismiss: PropTypes.func.isRequired,
  onRetry: PropTypes.func,
};
