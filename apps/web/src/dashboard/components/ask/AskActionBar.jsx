import * as React from 'react';
import PropTypes from 'prop-types';
import { ActionBarPrimitive, MessagePrimitive } from '@assistant-ui/react';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded';
import PushPinOutlinedIcon from '@mui/icons-material/PushPinOutlined';
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded';
import ThumbUpOutlinedIcon from '@mui/icons-material/ThumbUpOutlined';
import ThumbDownOutlinedIcon from '@mui/icons-material/ThumbDownOutlined';
import { WORK } from '../../../../../../packages/db/src/owner-words';

// The row under an answer: Copy · Regenerate · 👍 👎 · N readings (Share removed, CVL-388 S28).
//
// THE FEEDBACK GROUP ONLY FLOATS RIGHT FROM `sm` UP. At 390px an auto left
// margin threw it at the viewport's right edge, where AskThread's floating
// scroll-to-bottom chevron used to sit — the chevron landed on top of the
// thumbs-down. On a phone the group follows the buttons before it.
//
// THE 52px TOLL IS PAID OFF. Round 4 also reserved a chevron-sized right
// padding here on `xs` to dodge that collision. Round 6 moved the chevron
// instead: it rides the answer column's right edge and sits 56px up, clear of
// this row, so the reservation was a hole punched in every action bar on every
// phone for a collision that can no longer happen. The row has its width back.
//
// Every button is one of assistant-ui's action primitives where one exists,
// so copy, reload and the thumbs behave the way the library's own do; the
// share button and the readings pill are ours. Helpful / Not helpful is each member's own (CVL-664,
// `ask_turn_feedback`) and comes back pressed when a thread reopens; a repeat press is ignored (askShare.js).

const SIZE = { width: 32, height: 32, color: 'text.secondary' };

export default function AskActionBar({ turn, onPin, readingsCount, readingsOpen, onToggleReadings }) {
  const shareable = turn.status === 'ready' || turn.status === 'truncated';
  return (
    <Stack
      direction="row"
      className="ask-actions"
      sx={{ gap: 0.25, mt: 1, alignItems: 'center', flexWrap: 'wrap' }}
    >
      <ActionBarPrimitive.Copy asChild>
        <Tooltip title="Copy">
          <span>
            <IconButton size="small" aria-label="Copy this answer" disabled={!turn.answer} sx={SIZE}>
              <ContentCopyRoundedIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </span>
        </Tooltip>
      </ActionBarPrimitive.Copy>
      {/* D6 — PIN KEEPS THE QUESTION, not the answer. Pressing it shows what
          will be re-run and lets it be edited first: a follow-up pinned
          verbatim is a question that cannot answer itself. */}
      <Tooltip title="Pin this answer">
        <span>
          <IconButton
            size="small"
            aria-label="Pin this answer"
            disabled={!shareable || !onPin}
            onClick={() => onPin?.(turn)}
            sx={SIZE}
          >
            <PushPinOutlinedIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </span>
      </Tooltip>
      {/* CVL-388 S28: no Share — links that open without signing in are switched off. */}
      {/* REGENERATE SITS ON THE LAST TURN ONLY. Re-asking from the middle
          would answer with context the original never had. */}
      <MessagePrimitive.If last>
        <ActionBarPrimitive.Reload asChild>
          <Tooltip title="Regenerate">
            <IconButton size="small" aria-label="Regenerate this answer" sx={SIZE}>
              <RefreshRoundedIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
        </ActionBarPrimitive.Reload>
      </MessagePrimitive.If>

      <Stack direction="row" sx={{ ml: { xs: 0, sm: 'auto' }, gap: 0.25, alignItems: 'center' }}>
        {readingsCount > 0 ? (
          <Typography
            component="button"
            type="button"
            onClick={onToggleReadings}
            aria-expanded={readingsOpen}
            variant="caption"
            sx={{
              display: { xs: 'inline-flex', lg: 'none' },
              alignItems: 'center',
              height: 28,
              px: 1.25,
              mr: 0.5,
              borderRadius: '999px',
              border: '1px solid',
              borderColor: 'divider',
              bgcolor: readingsOpen ? 'action.selected' : 'transparent',
              color: 'text.secondary',
              cursor: 'pointer',
              font: 'inherit',
              fontSize: 12,
              '&:hover': { color: 'text.primary', bgcolor: 'action.hover' },
            }}
          >
            {readingsCount === 1 ? '1 reading' : `${readingsCount} readings`}
          </Typography>
        ) : null}
        {/* CVL-664: only under a finished answer the server takes feedback on (ready / truncated, as Pin); a stopped or
            failed one has no buttons rather than a press that flips and flips back. */}
        {shareable ? (
          <>
            <Tooltip title={WORK.helpful}>
              <ActionBarPrimitive.FeedbackPositive asChild>
                <IconButton
                  size="small"
                  aria-label={WORK.helpful}
                  sx={{ ...SIZE, '&[data-submitted="true"]': { color: 'primary.main' } }}
                >
                  <ThumbUpOutlinedIcon sx={{ fontSize: 16 }} />
                </IconButton>
              </ActionBarPrimitive.FeedbackPositive>
            </Tooltip>
            <Tooltip title={WORK.notHelpful}>
              <ActionBarPrimitive.FeedbackNegative asChild>
                <IconButton
                  size="small"
                  aria-label={WORK.notHelpful}
                  sx={{ ...SIZE, '&[data-submitted="true"]': { color: 'primary.main' } }}
                >
                  <ThumbDownOutlinedIcon sx={{ fontSize: 16 }} />
                </IconButton>
              </ActionBarPrimitive.FeedbackNegative>
            </Tooltip>
          </>
        ) : null}
      </Stack>
    </Stack>
  );
}

AskActionBar.propTypes = {
  onPin: PropTypes.func,
  onToggleReadings: PropTypes.func.isRequired,
  readingsCount: PropTypes.number.isRequired,
  readingsOpen: PropTypes.bool.isRequired,
  turn: PropTypes.object.isRequired,
};
