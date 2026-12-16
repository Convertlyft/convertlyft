import * as React from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import { totpErrorText } from './lib/copy';
import { submitStepUp } from './lib/step-up';

// Step-up for money actions (decisions doc §2): one authenticator code, then
// onDone() runs the parked action. Later slices render this; it holds no money logic.
export default function StepUpDialog({ open, onDone, onCancel, action }) {
  const [code, setCode] = React.useState('');
  const [error, setError] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await submitStepUp(code);
      setCode('');
      onDone();
    } catch (e) {
      setError(totpErrorText(e.code));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={onCancel}>
      <form onSubmit={submit}>
        <DialogTitle>Confirm with your authenticator</DialogTitle>
        <DialogContent>
          {action ? <p>{action}</p> : null}
          <TextField
            label="6-digit code"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            slotProps={{ htmlInput: { inputMode: 'numeric', autoComplete: 'one-time-code' } }}
            autoFocus
            fullWidth
            margin="dense"
          />
          {error ? <Alert severity="error">{error}</Alert> : null}
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="contained" disabled={busy || code.length !== 6}>
            Confirm
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
