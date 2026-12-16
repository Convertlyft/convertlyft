import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';

// REVOKE ASKS FIRST, AND SAYS WHAT HAPPENED (Developer redesign, app audit
// 2026-09-30).
//
// Revoking cannot be undone, and it used to be one click whose answer was
// thrown away: a 403 (a seat without API access), a 404 or a service that did
// not answer changed nothing on screen, so a person could leave believing a
// leaked token was dead when it was not. Now the row's Revoke opens this
// dialog, the request is sent only from "Revoke token", and every answer that
// leaves the token live says so in the dialog, beside the button that tries
// again. A 200 or a 404 closes it; the card says the rest.
//
// RED is used here for the confirm button and for a service that did not
// answer — broken. A refused seat is information, not breakage, so it is info.

export default function RevokeDialog({ row, onClose, onConfirm, onSettled }) {
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState(null);
  const ids = React.useId();
  // The name stays on the title while the dialog animates closed.
  const last = React.useRef(row);
  if (row) last.current = row;
  const shown = row ?? last.current;

  React.useEffect(() => {
    setResult(null);
    setBusy(false);
  }, [row?.id]);

  const confirm = async () => {
    setBusy(true);
    const outcome = await onConfirm(row.id);
    setBusy(false);
    if (outcome.kind === 'revoked' || outcome.kind === 'gone') {
      onSettled(outcome);
      return;
    }
    setResult(outcome);
  };

  const refused = result?.kind === 'refused';
  return (
    <Dialog
      open={Boolean(row)}
      onClose={busy ? undefined : onClose}
      fullWidth
      maxWidth="xs"
      aria-labelledby={`${ids}-title`}
      aria-describedby={`${ids}-what`}
    >
      <DialogTitle id={`${ids}-title`} sx={{ overflowWrap: 'anywhere' }}>
        Revoke “{shown?.name}”?
      </DialogTitle>
      <DialogContent>
        <DialogContentText id={`${ids}-what`} variant="body2">
          Anything using it is refused from its next call. This cannot be undone; you can create a new token any time.
        </DialogContentText>
        {result && (
          <Alert severity={result.severity} role="alert" sx={{ mt: 2 }}>
            {result.message}
          </Alert>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button variant="outlined" onClick={onClose} disabled={busy} sx={{ flex: { xs: 1, sm: 'none' } }}>
          {refused ? 'Close' : 'Cancel'}
        </Button>
        {/* The one irreversible action on the page: red (color="error", painted by the theme since CVL-580 Q29). */}
        {!refused && (
          <Button
            variant="contained"
            color="error"
            onClick={confirm}
            disabled={busy}
            sx={{ flex: { xs: 1, sm: 'none' } }}
          >
            {result?.kind === 'down' ? 'Try again' : 'Revoke token'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

RevokeDialog.propTypes = {
  row: PropTypes.object,
  onClose: PropTypes.func.isRequired,
  onConfirm: PropTypes.func.isRequired,
  onSettled: PropTypes.func.isRequired,
};
