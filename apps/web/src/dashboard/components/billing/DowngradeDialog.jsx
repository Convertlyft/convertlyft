import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormGroup from '@mui/material/FormGroup';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { DOWNGRADE_REASONS, downgradeConsequences } from '../../internals/plans-logic';

// THE DOWNGRADE FLOW (pricing spec §5.6): the reason survey, then the
// consequences — before → after in the payload's own numbers, what is kept
// until when, that nothing is deleted — then two buttons. Keeping the plan is
// the prominent one; the downgrade (or the cancel, to Free) is the red one.
// Nothing here changes the plan: the route schedules it with Stripe for the
// end of the paid period, and the room says so when it answers.

export default function DowngradeDialog({ open, from, to, busy, onKeep, onConfirm }) {
  const [reasons, setReasons] = React.useState([]);
  const [note, setNote] = React.useState('');
  React.useEffect(() => {
    if (open) {
      setReasons([]);
      setNote('');
    }
  }, [open]);
  if (!to) return null;
  const c = downgradeConsequences({ from, to });
  const toggle = (key) => setReasons((r) => (r.includes(key) ? r.filter((k) => k !== key) : [...r, key]));
  const working = busy !== '';

  return (
    <Dialog open={open} onClose={working ? undefined : onKeep} fullWidth maxWidth="sm" aria-labelledby="downgrade-title">
      <DialogTitle id="downgrade-title">Before you continue</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ mb: 1 }}>Why are you changing? Tick what applies — optional, and it helps us.</Typography>
        <FormGroup>
          {DOWNGRADE_REASONS.map((r) => (
            <FormControlLabel
              key={r.key}
              control={<Checkbox size="small" checked={reasons.includes(r.key)} disabled={working} onChange={() => toggle(r.key)} />}
              label={r.label}
            />
          ))}
        </FormGroup>
        <TextField
          size="small"
          fullWidth
          multiline
          minRows={2}
          label="Anything else (optional)"
          value={note}
          disabled={working}
          onChange={(e) => setNote(e.target.value.slice(0, 500))}
          sx={{ mt: 1 }}
        />
        <Typography variant="subtitle2" sx={{ mt: 2 }}>What changes</Typography>
        {c.lines.map((line) => (
          <Typography key={line} variant="body2">{line}</Typography>
        ))}
        <Typography variant="body2" sx={{ mt: 1 }}>{c.keep}</Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>{c.retention}</Typography>
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" color="error" disabled={working} onClick={() => onConfirm(reasons, note.trim() === '' ? null : note.trim())}>
          {busy === 'downgrade' ? 'Scheduling…' : c.confirm}
        </Button>
        <Button variant="contained" autoFocus disabled={working} onClick={onKeep}>{c.keepButton}</Button>
      </DialogActions>
    </Dialog>
  );
}

DowngradeDialog.propTypes = {
  busy: PropTypes.string.isRequired,
  from: PropTypes.object,
  onConfirm: PropTypes.func.isRequired,
  onKeep: PropTypes.func.isRequired,
  open: PropTypes.bool.isRequired,
  to: PropTypes.object,
};
