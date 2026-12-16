import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import BarChartRoundedIcon from '@mui/icons-material/BarChartRounded';
import LinkOffRoundedIcon from '@mui/icons-material/LinkOffRounded';
import ReplayRoundedIcon from '@mui/icons-material/ReplayRounded';
import StopCircleRoundedIcon from '@mui/icons-material/StopCircleRounded';
import { PROVIDERS, disconnectLines, disconnectTitle } from '../../internals/connectionsPage';

/**
 * The Disconnect dialog (replaces the two-click "Really disconnect" that never
 * disarmed). It names the account and the site and gives each consequence its
 * own line: what stops, which pages lose numbers, what happens at Pipedream, and
 * how to undo it. Cancel, Escape and a click outside all close it without a
 * request; only the red button sends one.
 */

const ICONS = [StopCircleRoundedIcon, BarChartRoundedIcon, LinkOffRoundedIcon, ReplayRoundedIcon];

export default function DisconnectDialog({ entry, site, busy, onCancel, onConfirm }) {
  const open = Boolean(entry);
  const P = entry ? PROVIDERS[entry.provider] : null;
  const close = busy ? undefined : onCancel;
  return (
    <Dialog
      open={open}
      onClose={close}
      aria-labelledby="disconnect-title"
      slotProps={{ paper: { sx: { width: 480, maxWidth: 'calc(100% - 32px)', m: 2 } } }}
    >
      {entry && (
        <>
          <DialogTitle id="disconnect-title" variant="h6" component="h2" sx={{ pb: 1, overflowWrap: 'anywhere' }}>
            {disconnectTitle(entry.provider, site)}
          </DialogTitle>
          <DialogContent>
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
              {disconnectLines(entry, site).map((line, i) => {
                const Icon = ICONS[i];
                return (
                  <Box component="li" key={line} sx={{ display: 'grid', gridTemplateColumns: '20px minmax(0, 1fr)', gap: 1.5, alignItems: 'start' }}>
                    <Icon aria-hidden="true" sx={{ fontSize: 20, mt: '1px', color: 'text.secondary' }} />
                    <Typography variant="body2">{line}</Typography>
                  </Box>
                );
              })}
            </Box>
          </DialogContent>
          <DialogActions
            sx={{
              px: 3,
              pb: 3,
              gap: 1,
              flexDirection: { xs: 'column-reverse', sm: 'row' },
              alignItems: { xs: 'stretch', sm: 'center' },
              '& > :not(style) ~ :not(style)': { ml: { xs: 0, sm: 1 } },
            }}
          >
            <Button color="inherit" variant="text" size="small" onClick={onCancel} disabled={busy} sx={{ minHeight: { xs: 40, sm: 'auto' } }}>
              Cancel
            </Button>
            <Button
              variant="contained"
              color="error"
              size="small"
              onClick={onConfirm}
              disabled={busy}
              sx={{ minHeight: { xs: 40, sm: 'auto' } }}
            >
              {busy ? 'Disconnecting…' : `Disconnect ${P.short}`}
            </Button>
          </DialogActions>
        </>
      )}
    </Dialog>
  );
}

DisconnectDialog.propTypes = {
  busy: PropTypes.bool,
  entry: PropTypes.shape({ provider: PropTypes.string.isRequired, row: PropTypes.object }),
  onCancel: PropTypes.func.isRequired,
  onConfirm: PropTypes.func.isRequired,
  site: PropTypes.string.isRequired,
};
