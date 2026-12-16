import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { ASK_PRESS } from '../../../../../../packages/db/src/owner-words';
import { LOOK_C } from '../../../shared-theme/lookC';
import { PHONE_BELOW } from '../../internals/askPane';
import { PRESS_AGAIN, cardLine, cardRows, changeOf } from '../../internals/askPress';

// CVL-770 item 5 (S24) P2 — ONE PROPOSED CHANGE, UNDER THE ANSWER THAT PROPOSED IT (design §1.1–1.5, owner Q114). It
// shows exactly what will be written, each field by its owner word and each value whole and as written: plain text, no
// markup parsed (a note's `**` shows as typed). Apply is the only way the change happens; the server decides whether it
// still may. Applying… keeps the button (aria-disabled, so focus stays where the press left it).

const small = { fontSize: LOOK_C.type.small, color: 'text.secondary' };

export default function AskPressCard({ card, note = null, onApply }) {
  const rows = cardRows(card);
  if (rows === null) return null; // a field or value with no word: not offered (fail closed)
  const waiting = card.state === 'proposed';
  const pressing = waiting && note === 'pressing';
  const canApply = waiting && (!note || PRESS_AGAIN.has(note));
  const working = pressing || card.state === 'pressed' || card.state === 'applying';
  const line = working ? null : waiting ? (note && note !== 'pressing' ? ASK_PRESS[note] : null) : cardLine(card);
  return (
    <Box data-ask-card="" data-ask-card-state={pressing ? 'pressed' : card.state} sx={{ border: `${LOOK_C.line} solid`, borderColor: 'divider', borderRadius: LOOK_C.radius.card, p: 1.5, display: 'flex', flexDirection: 'column', gap: 1, overflowWrap: 'anywhere' }}>
      <Typography component="p" sx={{ fontWeight: 650, fontSize: LOOK_C.type.body }}>{`${ASK_PRESS.cardHead}: ${changeOf(card.tool)}`}</Typography>
      {rows.length > 0 && (
        <Box>
          <Typography component="p" sx={small}>{ASK_PRESS.willWrite}</Typography>
          <Box component="dl" sx={{ m: 0, mt: 0.5, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
            {rows.map((r, i) => (
              <div key={i}>
                <Box component="dt" sx={small}>{r.label}</Box>
                <Box component="dd" data-ask-card-value="" sx={{ m: 0, fontSize: LOOK_C.type.body, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.value}</Box>
              </div>
            ))}
          </Box>
        </Box>
      )}
      {waiting && !pressing && <Typography sx={small}>{card.why === 'untrusted' ? ASK_PRESS.whyUntrusted : ASK_PRESS.whyAlways}</Typography>}
      {(canApply || working) && (
        <Button
          variant="contained"
          data-ask-apply=""
          aria-disabled={canApply ? undefined : 'true'}
          onClick={() => { if (canApply) onApply(card); }}
          sx={{
            alignSelf: 'flex-start', minHeight: LOOK_C.tap, fontWeight: 600,
            [`@media (max-width:${PHONE_BELOW - 0.02}px)`]: { alignSelf: 'stretch' },
            '&.Mui-focusVisible': { outline: `${LOOK_C.focus} solid`, outlineColor: 'primary.main', outlineOffset: '2px' },
            '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
          }}
        >
          {canApply ? ASK_PRESS.apply : ASK_PRESS.applying}
        </Button>
      )}
      {line && <Typography data-ask-card-line="" sx={{ fontSize: LOOK_C.type.body }}>{line}</Typography>}
    </Box>
  );
}

AskPressCard.propTypes = {
  /** AskPressCardView (S3a): on a turn's steps read, never its args. */
  card: PropTypes.shape({
    id: PropTypes.string.isRequired,
    tool: PropTypes.string.isRequired,
    args_digest: PropTypes.string.isRequired,
    why: PropTypes.oneOf(['always', 'untrusted']),
    writes: PropTypes.arrayOf(PropTypes.shape({ field: PropTypes.string, text: PropTypes.string })),
    state: PropTypes.string.isRequired,
    result_code: PropTypes.string,
  }).isRequired,
  /** 'pressing' while the press is out or just taken; an ASK_PRESS key when the route did not take it. */
  note: PropTypes.string,
  onApply: PropTypes.func.isRequired,
};
