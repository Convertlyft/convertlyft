import * as React from 'react';
import PropTypes from 'prop-types';
import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import { useReducedMotion } from '../../internals/reduced-motion';
import { SEVERITIES } from '../../internals/severity';
import { REACH_MINUTES, pausedBody } from '../../internals/swaps-logic';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';

// The Swaps room's small pieces (app audit 2026-09-30, 05-grow/swaps): the
// loading shape, the paused card and the delete confirmation.

/** The final layout in grey: a site check of two bars, and three rows. */
export function SwapsLoading() {
  const animation = useReducedMotion() ? false : 'wave';
  const bar = (width, height = 12, sx = {}) => <Skeleton animation={animation} variant="rounded" width={width} height={height} sx={sx} />;
  return (
    <Box aria-busy="true">
      <Card variant="outlined" aria-label="Checking your site" sx={{ p: { xs: 2, sm: 2.5 } }}>
        {bar('60%', 14)}
        {bar('85%', 11, { mt: 1.25 })}
      </Card>
      <Card variant="outlined" sx={{ mt: 2, p: { xs: 2, sm: 2.5 } }}>
        <Typography component="h3" variant="subtitle2">Your changes</Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.25 }}>Reading your changes…</Typography>
        {['34%', '42%', '28%'].map((w) => (
          <Box key={w} sx={{ mt: 1.5, p: 1.5, border: 1, borderColor: 'divider', borderRadius: 1 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
              {bar(w, 14)}
              <Skeleton animation={animation} variant="rounded" width={96} height={22} sx={{ borderRadius: 11 }} />
              <Skeleton animation={animation} variant="rounded" width={34} height={14} sx={{ ml: 'auto', borderRadius: 7 }} />
            </Box>
            {bar('62%', 11, { mt: 1.5 })}
            {bar('48%', 11, { mt: 0.75 })}
          </Box>
        ))}
      </Card>
    </Box>
  );
}

/** Since when, that nothing is changed, and what happens to a swap saved now. */
export function PausedCard({ state, count, host, busy, note, onResume }) {
  return (
    <Card variant="outlined" component="section" aria-labelledby="swaps-paused" sx={{ p: { xs: 2, sm: 2.5 }, borderColor: SEVERITIES.info.ink }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5 }}>
        <Typography id="swaps-paused" component="h3" variant="subtitle2" sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
          <PauseRoundedIcon fontSize="small" sx={{ color: 'text.secondary' }} />
          <span>{ROOMS.swaps.menu}: paused on {host}</span>
        </Typography>
        <Button size="small" variant="outlined" startIcon={<PlayArrowRoundedIcon />} disabled={busy} onClick={onResume} sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
          Resume all
        </Button>
      </Box>
      <Typography variant="body2" sx={{ mt: 0.75, maxWidth: '86ch' }}>{pausedBody(state, count)}</Typography>
      {note ? <Typography role="status" variant="caption" sx={{ display: 'block', mt: 1, color: 'text.secondary' }}>{note}</Typography> : null}
    </Card>
  );
}

PausedCard.propTypes = {
  busy: PropTypes.bool,
  count: PropTypes.number.isRequired,
  host: PropTypes.string.isRequired,
  note: PropTypes.string,
  onResume: PropTypes.func.isRequired,
  state: PropTypes.object.isRequired,
};

/** Delete asks first, and offers the reversible way out beside it. */
export function DeleteDialog({ row, host, siteOk, busy, onCancel, onOff, onDelete }) {
  const on = Boolean(row?.enabled);
  const gone = siteOk === true && on ? `It comes off ${host} within ${REACH_MINUTES} minutes and cannot be brought back.` : 'It cannot be brought back.';
  return (
    <Dialog open={Boolean(row)} onClose={onCancel} aria-labelledby="swap-delete-title" aria-describedby="swap-delete-body" maxWidth="xs" fullWidth>
      <DialogTitle id="swap-delete-title" sx={{ overflowWrap: 'anywhere' }}>Delete “{row?.name}”?</DialogTitle>
      <DialogContent>
        <Typography id="swap-delete-body" variant="body2">
          {gone}
          {on ? ' To stop it for now, switch it off instead.' : ''}
        </Typography>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onCancel}>Cancel</Button>
        {on ? <Button variant="outlined" disabled={busy} onClick={onOff}>Switch it off instead</Button> : null}
        <Button variant="contained" color="error" disabled={busy} onClick={onDelete}>Delete</Button>
      </DialogActions>
    </Dialog>
  );
}

DeleteDialog.propTypes = {
  busy: PropTypes.bool,
  host: PropTypes.string.isRequired,
  onCancel: PropTypes.func.isRequired,
  onDelete: PropTypes.func.isRequired,
  onOff: PropTypes.func.isRequired,
  row: PropTypes.object,
  siteOk: PropTypes.bool,
};
