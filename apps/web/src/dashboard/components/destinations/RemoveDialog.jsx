import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import BlockRoundedIcon from '@mui/icons-material/BlockRounded';
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded';
import ToggleOffOutlinedIcon from '@mui/icons-material/ToggleOffOutlined';
import { removeLines } from '../../internals/destinations-view';

const ICONS = [BlockRoundedIcon, DeleteOutlineRoundedIcon, ToggleOffOutlinedIcon];

/**
 * REMOVE ASKS FIRST (app audit 2026-09-30). One click used to delete the place and,
 * by cascade (0134), its whole record. The dialog names what goes with it and offers
 * switching off instead. Escape and a click outside cancel; nothing is sent until
 * the red button.
 */
export default function RemoveDialog({ row, wsName, busy, onCancel, onRemove }) {
  const lines = row ? removeLines(row, wsName) : [];
  return (
    <Dialog
      open={Boolean(row)}
      onClose={busy ? undefined : onCancel}
      aria-labelledby="remove-h"
      fullWidth
      slotProps={{ paper: { sx: { maxWidth: 480, m: { xs: 2, sm: 4 }, width: { xs: 'calc(100% - 32px)', sm: '100%' } } } }}
    >
      {row && (
        <>
          <DialogTitle id="remove-h">Remove {row.label}?</DialogTitle>
          <DialogContent>
            {lines.map((line, i) => {
              const Icon = ICONS[i];
              return (
                <Box key={line} sx={{ display: 'flex', gap: 1.25, alignItems: 'flex-start', py: 0.5 }}>
                  <Icon aria-hidden fontSize="small" sx={{ color: 'text.secondary', mt: '2px' }} />
                  <Typography variant="body2">{line}</Typography>
                </Box>
              );
            })}
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <Button color="inherit" onClick={onCancel} disabled={busy}>Cancel</Button>
            <Button
              variant="contained"
              color="error"
              disabled={busy}
              onClick={() => onRemove(row)}
              // Red: color="error", painted by the theme (CVL-580 Q29).
              sx={{ overflowWrap: 'anywhere' }}
            >
              Remove {row.label}
            </Button>
          </DialogActions>
        </>
      )}
    </Dialog>
  );
}

RemoveDialog.propTypes = {
  busy: PropTypes.bool,
  onCancel: PropTypes.func.isRequired,
  onRemove: PropTypes.func.isRequired,
  row: PropTypes.object,
  wsName: PropTypes.string,
};
