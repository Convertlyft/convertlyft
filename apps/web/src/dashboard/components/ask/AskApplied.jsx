import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded';

// WHAT ACTUALLY CHANGED, AND WHERE TO SEE IT (design D15).
//
// This is the half of the write layer the owner can see. On 2026-08-31 Ask said
// "I'm applying the rage-click + home page filter now" and applied nothing —
// prose is not evidence that anything happened, and the owner had to ask three
// more times before finding out it had not. So a change is never reported by
// the narration alone: the server sends an `applied` frame off the OUTCOME, and
// this row is drawn from that frame. A write that refused sends none, so this
// panel cannot say something changed when nothing did.
//
// IT IS A ROW, NOT A CARD. The proposal card next to it is an OFFER and has to
// carry weight — a title, a price, a button. This is a receipt for something
// already done, and a receipt that shouts competes with the answer it belongs
// to. One line, one tick, one way in.
//
// YOU STAY WHERE YOU ARE. The link is offered, never taken: the owner asked a
// question from wherever they were standing, and navigating them somewhere else
// mid-sentence is the product deciding what they should be looking at. If the
// room is already open in another tab it refetches itself, which is the case
// where nothing needs to be clicked at all.

function AppliedRow({ change }) {
  return (
    <Stack
      direction="row"
      sx={{ alignItems: 'flex-start', gap: 1, py: 0.5, minWidth: 0 }}
    >
      <CheckCircleRoundedIcon sx={{ fontSize: 16, mt: '3px', flexShrink: 0, color: 'success.main' }} />
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ color: 'text.primary' }}>
          {change.summary}
        </Typography>
        {change.url ? (
          <Typography
            component="a"
            href={change.url}
            variant="caption"
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 0.25,
              mt: 0.25,
              color: 'primary.main',
              textDecoration: 'none',
              '&:hover': { textDecoration: 'underline' },
            }}
          >
            {`Open ${change.surface}`}
            <ArrowForwardRoundedIcon sx={{ fontSize: 14 }} />
          </Typography>
        ) : null}
      </Box>
    </Stack>
  );
}

AppliedRow.propTypes = { change: PropTypes.object.isRequired };

export default function AskApplied({ applied }) {
  if (!Array.isArray(applied) || applied.length === 0) return null;
  return (
    <Box
      aria-label="What changed"
      sx={{ mt: 1.5, pl: 1.5, borderLeft: '2px solid', borderColor: 'success.main' }}
    >
      {applied.map((change, i) => (
        <AppliedRow key={`${change.action}-${i}`} change={change} />
      ))}
    </Box>
  );
}

AskApplied.propTypes = { applied: PropTypes.array };
