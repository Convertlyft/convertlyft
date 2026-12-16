import * as React from 'react';
import PropTypes from 'prop-types';
import { SuggestionPrimitive, ThreadPrimitive, useAui, useAuiState } from '@assistant-ui/react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import SubdirectoryArrowRightRoundedIcon from '@mui/icons-material/SubdirectoryArrowRightRounded';

// The follow-ups an answer offers — "↳ I use the default multi-step
// checkout…" — phrased as the thing the owner would type next, not as
// questions (BAR.md §2). The model writes them at the end of its answer and
// the server strips them before the citation gate; nothing here is invented.
//
// EACH ONE IS A TARGET, AND NONE OF THEM SHOUTS. They were set in saturated
// link blue on a top hairline: three blue lines under a black answer take the
// page away from the answer, and a hairline is not a target — nothing says
// where the press begins or ends, so the only pressable thing on the screen
// read as coloured prose. A row is a rounded outline with a fill on hover, a
// trailing chevron, and the question at the body's own size and ink.
//
// ONE OF THEM IS DRAWN THAT WAY. Judged blind, round 6: three equal outlined
// boxes under an answer are three targets of equal weight, and together they
// outweigh the prose they follow — the turn ends on a menu instead of on a
// finding. The FIRST follow-up keeps the bounded row; the rest are lines at
// the body's own size and ink, still thumb-sized, still led by the ↳.
//
// The LAST turn's rows come through assistant-ui's own suggestions, so the
// thread's primitive sends them the way it sends any suggestion. Older turns
// keep theirs on the turn row and send through the thread directly.

function Row({ text, onPick, disabled, asTrigger, bounded }) {
  const inner = (
    <ButtonBase
      disabled={disabled}
      onClick={asTrigger ? undefined : onPick}
      sx={{
        width: '100%',
        justifyContent: 'flex-start',
        alignItems: 'flex-start',
        gap: 1.25,
        textAlign: 'left',
        px: bounded ? 1.5 : 0.5,
        py: bounded ? 1.25 : 0.5,
        // The row stays a thumb-sized target whether or not it is drawn as
        // one — a borderless follow-up is still something a person taps.
        minHeight: bounded ? 48 : 44,
        mb: bounded ? 1 : 0,
        // THE ROW IS THE TARGET, and the FIRST one is bounded: a rounded
        // outline says where the press begins and ends, and the fill answers
        // the pointer. Three of these under one answer, judged blind in round
        // 6, were three targets of equal weight that together outweighed the
        // prose they follow — the turn ended on a menu rather than on a
        // finding. The rest are lines at the body's own size and ink.
        borderRadius: '10px',
        border: bounded ? '1px solid' : 'none',
        borderColor: 'divider',
        color: 'text.primary',
        '&:hover': { bgcolor: 'action.hover' },
        '&.Mui-disabled': { color: 'text.disabled' },
      }}
    >
      <SubdirectoryArrowRightRoundedIcon sx={{ fontSize: 18, color: 'text.secondary', mt: '3px', flexShrink: 0 }} />
      <Typography sx={{ fontSize: 16, lineHeight: 1.5, flexGrow: 1, minWidth: 0 }}>{text}</Typography>
      {bounded ? (
        <ChevronRightRoundedIcon sx={{ fontSize: 18, color: 'text.secondary', mt: '3px', flexShrink: 0 }} />
      ) : null}
    </ButtonBase>
  );
  if (!asTrigger) return inner;
  return (
    <SuggestionPrimitive.Trigger send asChild>
      {inner}
    </SuggestionPrimitive.Trigger>
  );
}

Row.propTypes = {
  asTrigger: PropTypes.bool,
  bounded: PropTypes.bool,
  disabled: PropTypes.bool,
  onPick: PropTypes.func,
  text: PropTypes.string.isRequired,
};

function Frame({ children }) {
  return (
    <Box sx={{ mt: 1.5 }} aria-label="Follow-ups">
      {children}
    </Box>
  );
}

Frame.propTypes = { children: PropTypes.node };

export default function AskRelated({ turn }) {
  const aui = useAui();
  const isLast = useAuiState((s) => s.message.isLast);
  const running = useAuiState((s) => s.thread.isRunning);
  const offered = useAuiState((s) => s.suggestions?.suggestions?.length ?? 0);
  // Which of the offered follow-ups is the bounded one. The render prop hands
  // back a suggestion and no index, so the first one is named here.
  const firstPrompt = useAuiState((s) => s.suggestions?.suggestions?.[0]?.prompt ?? null);
  const finished = turn.status === 'ready' || turn.status === 'truncated';
  if (!finished) return null;

  if (isLast) {
    if (offered === 0) return null;
    return (
      <Frame>
        <ThreadPrimitive.Suggestions>
          {({ suggestion }) => (
            <Row
              text={suggestion.prompt}
              disabled={running}
              asTrigger
              bounded={suggestion.prompt === firstPrompt}
            />
          )}
        </ThreadPrimitive.Suggestions>
      </Frame>
    );
  }

  const rows = turn.related ?? [];
  if (rows.length === 0) return null;
  const send = (text) => {
    aui.thread().append({ role: 'user', content: [{ type: 'text', text }] });
  };
  return (
    <Frame>
      {rows.map((text, i) => (
        <Row key={text} text={text} disabled={running} onPick={() => send(text)} bounded={i === 0} />
      ))}
    </Frame>
  );
}

AskRelated.propTypes = { turn: PropTypes.object.isRequired };
