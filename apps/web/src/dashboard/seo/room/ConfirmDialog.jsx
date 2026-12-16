import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { ActionButton } from './action';

/** One owner confirm: a title, the consequence in a sentence, Cancel and the action. CVL-482 3.6 (owner Q8): the action is a
 *  Short press (pressed at once, "Working…" and locked, a tick); `onConfirm` resolving false means it did not happen. */
export default function ConfirmDialog({ open, title, text, confirmLabel, onConfirm, onClose, busy = false }) {
  const id = React.useId();
  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} aria-labelledby={id} fullWidth maxWidth="xs">
      <DialogTitle id={id}>{title}</DialogTitle>
      <DialogContent><Typography variant="body2">{text}</Typography></DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose} disabled={busy} sx={{ minHeight: 44 }}>Cancel</Button>
        <ActionButton kind="short" variant="contained" size="medium" label={confirmLabel} busyLabel="Working…" disabled={busy} run={() => onConfirm()} />
      </DialogActions>
    </Dialog>
  );
}
ConfirmDialog.propTypes = {
  open: PropTypes.bool.isRequired, title: PropTypes.string.isRequired, text: PropTypes.string.isRequired,
  confirmLabel: PropTypes.string.isRequired, onConfirm: PropTypes.func.isRequired, onClose: PropTypes.func.isRequired, busy: PropTypes.bool,
};
