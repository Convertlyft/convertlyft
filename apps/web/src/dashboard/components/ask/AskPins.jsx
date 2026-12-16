import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { pinState } from '../../internals/askPins';
import { emptyLine } from '../../internals/askHome';

// D6 / D7 — THE PINNED GRID.
//
// RENDERING THIS RUNS NOTHING. Every card is drawn from stored state: the
// question, when it last ran, and whether a re-run is in flight. Pressing a
// pin is the only thing here that can spend, and even then only when an event
// has arrived since the last run — the server decides that from rows, not from
// anything this component believes.

export default function AskPins({ pins, onOpen, onRefresh, onUnpin }) {
  const rows = Array.isArray(pins) ? pins : [];
  if (rows.length === 0) {
    return (
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {emptyLine('pins')}
      </Typography>
    );
  }
  return (
    <Stack sx={{ gap: 1 }}>
      {rows.map((pin) => {
        const state = pinState({ running: pin.running, asOf: pin.as_of, hasNew: pin.has_new });
        return (
          <Box key={pin.id} sx={{ p: 1.25, border: '1px solid', borderColor: 'divider', borderRadius: '8px' }}>
            <Typography
              variant="body2"
              sx={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              title={pin.prompt}
            >
              {pin.prompt}
            </Typography>
            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.25 }}>
              {state.line}
            </Typography>
            <Stack direction="row" sx={{ gap: 0.5, mt: 0.75 }}>
              <Button size="small" onClick={() => onOpen(pin)} disabled={state.kind === 'running'}>
                Open
              </Button>
              {/* REFRESH IS THE OWNER SAYING "ANYWAY". Open re-runs only on new
                  data; this is the way to force one, and it is a separate
                  press so it can never happen by accident. */}
              <Button
                size="small"
                onClick={() => onRefresh(pin)}
                disabled={state.kind === 'running'}
                sx={{ color: 'text.secondary' }}
              >
                Refresh
              </Button>
              <Button size="small" onClick={() => onUnpin(pin)} sx={{ color: 'text.secondary' }}>
                Unpin
              </Button>
            </Stack>
          </Box>
        );
      })}
    </Stack>
  );
}

AskPins.propTypes = {
  onOpen: PropTypes.func.isRequired,
  onRefresh: PropTypes.func.isRequired,
  onUnpin: PropTypes.func.isRequired,
  pins: PropTypes.array,
};
