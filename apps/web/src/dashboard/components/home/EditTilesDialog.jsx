import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import { useTheme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import { slotOptions } from '../../internals/homeTiles';

/**
 * "Edit tiles": four slots, each a select of every metric Home can show for
 * this site (internals/homeTiles.js decides which are open). A metric in
 * another slot, or one the site can't measure yet, is disabled and says why.
 * Full-screen on a phone.
 */
export default function EditTilesDialog({ open, options, tiles, onClose, onSave }) {
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const [draft, setDraft] = React.useState(tiles);
  React.useEffect(() => {
    if (open) setDraft(tiles);
  }, [open, tiles]);

  const set = (slot, key) => setDraft((d) => d.map((k, i) => (i === slot ? key : k)));
  const save = () => {
    onSave(draft);
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} fullScreen={narrow} fullWidth maxWidth="xs" aria-labelledby="edit-tiles-title">
      <DialogTitle id="edit-tiles-title">Edit tiles</DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 2 }}>Pick the four numbers Home shows first. Only you see this choice. “From Google” is Google search alone; “Google &amp; other search” adds every other search engine.</DialogContentText>
        <Stack spacing={2} sx={{ mt: 0.5 }}>
          {draft.map((key, slot) => (
            <TextField
              key={slot}
              select
              fullWidth
              label={`Tile ${slot + 1}`}
              value={key}
              onChange={(e) => set(slot, e.target.value)}
              slotProps={{ select: { renderValue: (k) => options.find((o) => o.key === k)?.label ?? k } }}
            >
              {slotOptions(options, draft, slot).map((o) => (
                <MenuItem key={o.key} value={o.key} disabled={o.disabled} aria-disabled={o.disabled || undefined} sx={{ minHeight: 44, whiteSpace: 'normal' }}>
                  <ListItemText primary={o.label} secondary={o.why} />
                </MenuItem>
              ))}
            </TextField>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={save}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}

EditTilesDialog.propTypes = {
  onClose: PropTypes.func.isRequired,
  onSave: PropTypes.func.isRequired,
  open: PropTypes.bool.isRequired,
  options: PropTypes.array.isRequired,
  tiles: PropTypes.array.isRequired,
};
