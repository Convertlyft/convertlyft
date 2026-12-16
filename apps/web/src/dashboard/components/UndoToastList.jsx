import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import { dismissToast, toastMs } from '../internals/undoToasts';
import { SEVERITIES } from '../internals/severity';

/**
 * L8 (docs/design/SPEED-SCALE-BUILD.md; master plan 7.8): the toasts optimistic edits raise
 * (internals/undoToasts.js), drawn inside the live regions UndoToasts.jsx keeps on the page. Bottom-right,
 * newest last, at most three. A done toast closes after 8 s (10 s when it asks to be long: the SEO room's, CVL-482 1.11); the timer stops while the pointer is over
 * it (and while it has focus), so an Undo can be reached. A refusal stays until it is closed, names the
 * edit it is about, and keeps the broken colour on its edge only (voice: colour never carries the
 * meaning alone). Closing a toast that holds focus gives focus back to where it was.
 */
function Toast({ toast }) {
  const left = React.useRef(toastMs(toast));
  const started = React.useRef(0);
  const timer = React.useRef(null);
  const run = React.useCallback(() => {
    started.current = Date.now();
    timer.current = setTimeout(() => dismissToast(toast.id), left.current);
  }, [toast.id]);
  const pause = React.useCallback(() => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    left.current = Math.max(0, left.current - (Date.now() - started.current));
  }, []);
  const resume = React.useCallback(() => {
    if (!timer.current) run();
  }, [run]);
  const refused = toast.tone === 'refused';
  React.useEffect(() => {
    if (refused) return undefined;
    run();
    return () => clearTimeout(timer.current);
  }, [run, refused]);
  const box = React.useRef(null);
  const undoRef = React.useRef(null);
  React.useEffect(() => {
    if (toast.focus) undoRef.current?.focus();
  }, [toast.focus]);
  // Focus inside a toast that goes would fall to the top of the page; give it back.
  const close = (opts) => {
    const had = box.current?.contains(document.activeElement);
    dismissToast(toast.id, opts);
    if (had && toast.origin?.isConnected) toast.origin.focus();
  };
  return (
    <Paper
      data-undo-toast=""
      data-toast-scope={toast.scope ?? undefined}
      ref={box}
      elevation={6}
      onMouseOver={pause}
      onMouseOut={resume}
      onFocus={pause}
      onBlur={resume}
      sx={{
        display: 'flex', alignItems: 'center', gap: 1, pl: 2, pr: 0.5, py: 0.75,
        borderLeft: '4px solid', borderLeftColor: refused ? SEVERITIES.broken.color : 'divider',
      }}
    >
      <Typography variant="body2" sx={{ flex: 1, overflowWrap: 'anywhere' }}>
        {refused ? <Box component="span" sx={{ fontWeight: 600 }}>{toast.what ? `Not saved: ${toast.what}. ` : 'Not saved. '}</Box> : null}
        {toast.message}
      </Typography>
      {toast.action ? (
        <Button size="small" variant="contained" onClick={() => { close(); toast.action.run(); }}>{toast.action.label}</Button>
      ) : null}
      {toast.undo ? (
        <Button size="small" ref={undoRef} onClick={() => { close({ undone: true }); toast.undo(); }}>Undo</Button>
      ) : null}
      <IconButton size="small" aria-label="Close this message" onClick={() => close()}>
        <CloseRoundedIcon fontSize="small" />
      </IconButton>
    </Paper>
  );
}

Toast.propTypes = {
  toast: PropTypes.shape({ id: PropTypes.number, message: PropTypes.string, undo: PropTypes.func, long: PropTypes.bool, tone: PropTypes.string, what: PropTypes.string, focus: PropTypes.bool, origin: PropTypes.object, action: PropTypes.shape({ label: PropTypes.string, run: PropTypes.func }) }).isRequired,
};

export default function UndoToastList({ toasts }) {
  return toasts.map((t) => <Toast key={t.id} toast={t} />);
}

UndoToastList.propTypes = { toasts: PropTypes.arrayOf(PropTypes.object).isRequired };
