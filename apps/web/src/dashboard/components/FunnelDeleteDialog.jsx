import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Snackbar from '@mui/material/Snackbar';
import Typography from '@mui/material/Typography';
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded';
import { deleteBlock, deleteQuestion } from '../internals/funnelStore';

/** Beside "Edit steps": Delete, or for the site's default funnel the reason there is none. */
export function FunnelDeleteButton({ funnel, busy, onAsk }) {
  if (!funnel) return null;
  const blocked = deleteBlock(funnel);
  if (blocked) return <Typography variant="caption" sx={{ color: 'text.secondary' }}>{blocked}</Typography>;
  return (
    <Button
      size="small"
      color="error"
      aria-label={`Delete funnel “${funnel.name}”`}
      startIcon={<DeleteOutlineRoundedIcon />}
      disabled={busy}
      onClick={() => onAsk(funnel)}
    >
      Delete
    </Button>
  );
}

FunnelDeleteButton.propTypes = {
  busy: PropTypes.bool,
  funnel: PropTypes.object,
  onAsk: PropTypes.func.isRequired,
};

/**
 * DELETE ASKS FIRST, BY NAME — the house shape of developer/RevokeDialog.jsx.
 * The funnel's steps go with it (FK cascade, 0115); the visits it counted do
 * not, because a step funnel stores no measurement. Every refusal is said in the
 * dialog (funnelStore.deleteRefusal): a FINAL one (a protected funnel, a seat
 * without the right, a funnel already gone) is information and leaves only
 * Close; one that may pass is red, beside "Try again". Escape and a click
 * outside cancel.
 */
export default function FunnelDeleteDialog({ funnel, busy, failure, onCancel, onDelete, toast, onToastClose, disablePortal }) {
  const ids = React.useId();
  // The name stays on the title while the dialog animates closed.
  const last = React.useRef(funnel);
  if (funnel) last.current = funnel;
  const shown = funnel ?? last.current;
  const words = shown ? deleteQuestion(shown) : null;
  return (
    <>
      <Dialog
        open={Boolean(funnel)}
        onClose={busy ? undefined : onCancel}
        aria-labelledby={`${ids}-title`}
        aria-describedby={`${ids}-what`}
        disablePortal={disablePortal}
        fullWidth
        slotProps={{ paper: { sx: { maxWidth: 480, m: { xs: 2, sm: 4 }, width: { xs: 'calc(100% - 32px)', sm: '100%' } } } }}
      >
        {words && (
          <>
            <DialogTitle id={`${ids}-title`} sx={{ overflowWrap: 'anywhere' }}>{words.title}</DialogTitle>
            <DialogContent>
              <DialogContentText id={`${ids}-what`} variant="body2">{words.body}</DialogContentText>
              {failure && (
                <Alert severity={failure.severity} role="alert" sx={{ mt: 2 }}>{failure.message}</Alert>
              )}
            </DialogContent>
            <DialogActions sx={{ px: 3, pb: 2 }}>
              <Button variant="outlined" onClick={onCancel} disabled={busy} sx={{ flex: { xs: 1, sm: 'none' } }}>
                {failure?.final ? 'Close' : 'Cancel'}
              </Button>
              {!failure?.final && (
                <Button
                  variant="contained"
                  color="error"
                  disabled={busy}
                  onClick={() => onDelete(shown)}
                  // Red: color="error", painted by the theme (CVL-580 Q29).
                  sx={{ flex: { xs: 1, sm: 'none' } }}
                >
                  {failure ? 'Try again' : words.confirm}
                </Button>
              )}
            </DialogActions>
          </>
        )}
      </Dialog>
      {/* The toast outlives the dialog: it says the delete worked after the question has gone. */}
      <Snackbar
        open={Boolean(toast)}
        message={toast}
        autoHideDuration={6000}
        onClose={(_, reason) => reason !== 'clickaway' && onToastClose()}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      />
    </>
  );
}

FunnelDeleteDialog.propTypes = {
  busy: PropTypes.bool,
  disablePortal: PropTypes.bool,
  failure: PropTypes.shape({ message: PropTypes.string, severity: PropTypes.string, final: PropTypes.bool }),
  funnel: PropTypes.object,
  onCancel: PropTypes.func.isRequired,
  onDelete: PropTypes.func.isRequired,
  onToastClose: PropTypes.func,
  toast: PropTypes.string,
};
