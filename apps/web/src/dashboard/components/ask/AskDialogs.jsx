import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';

// The dialogs Ask opens: renaming a thread, naming a new project, and the
// public link for one answer. MUI dialogs, so they follow the scheme and the
// focus rules — not the browser's own prompt box, which follows neither.

export function RenameDialog({ row, onClose, onSubmit }) {
  const [title, setTitle] = React.useState('');
  React.useEffect(() => {
    if (row) setTitle(row.title ?? '');
  }, [row]);
  const submit = (e) => {
    e.preventDefault();
    const next = title.trim();
    if (next) onSubmit(row, next);
    onClose();
  };
  return (
    <Dialog open={Boolean(row)} onClose={onClose} maxWidth="xs" fullWidth>
      <form onSubmit={submit}>
        <DialogTitle sx={{ fontSize: 16 }}>Name this conversation</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            size="small"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            slotProps={{ htmlInput: { 'aria-label': 'Conversation title', maxLength: 120 } }}
            sx={{ mt: 0.5 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} color="inherit">
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!title.trim()}>
            Save
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

RenameDialog.propTypes = {
  onClose: PropTypes.func.isRequired,
  onSubmit: PropTypes.func.isRequired,
  row: PropTypes.object,
};

/**
 * D15 — naming a new project. `onSubmit` is `projects.create` from useAskShell,
 * which POSTs, reloads the list and opens the new project, and resolves false
 * on a refusal. The limits are the route's own (ask-projects-route.ts: name
 * 1-120 characters, description cut at 500), so the field refuses what the
 * server would.
 */
export function ProjectDialog({ open, onClose, onSubmit }) {
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    setName('');
    setDescription('');
    setFailed(false);
  }, [open]);
  const submit = async (e) => {
    e.preventDefault();
    const next = name.trim();
    if (!next || saving) return;
    setSaving(true);
    setFailed(false);
    const ok = await onSubmit?.(next, description.trim() || undefined);
    setSaving(false);
    // A refusal keeps the dialog open and says so. Closing on a false would be
    // the same silence the chip had before this dialog existed.
    if (!ok) {
      setFailed(true);
      return;
    }
    onClose();
  };
  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} maxWidth="xs" fullWidth>
      <form onSubmit={submit}>
        <DialogTitle sx={{ fontSize: 16 }}>New project</DialogTitle>
        <DialogContent>
          <Stack sx={{ gap: 1.5, mt: 0.5 }}>
            <TextField
              autoFocus
              fullWidth
              size="small"
              label="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              slotProps={{ htmlInput: { maxLength: 120 } }}
            />
            <TextField
              fullWidth
              size="small"
              label="What it is for (optional)"
              multiline
              minRows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              slotProps={{ htmlInput: { maxLength: 500 } }}
            />
            {failed ? (
              <Typography variant="body2" role="alert" sx={{ color: 'error.main' }}>
                The project was not created. Try again.
              </Typography>
            ) : null}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} color="inherit" disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!name.trim() || saving}>
            {saving ? 'Creating…' : 'Create'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

ProjectDialog.propTypes = {
  onClose: PropTypes.func.isRequired,
  onSubmit: PropTypes.func,
  open: PropTypes.bool.isRequired,
};

/** Copies text; falls back to selecting it when the clipboard is unavailable. */
async function copyText(text, inputEl) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (inputEl) {
      inputEl.select();
      try {
        return document.execCommand('copy');
      } catch {
        return false;
      }
    }
    return false;
  }
}

/**
 * THE SHARE DIALOG. Opened by the action bar's Share and by the "share this
 * answer" card. `state` is what the runtime's `share()` returned: busy while
 * the link is being minted, the URL when it is, the reason when it was not.
 */
export function ShareDialog({ open, state, onClose, onRevoke }) {
  const [copied, setCopied] = React.useState(false);
  const inputRef = React.useRef(null);
  React.useEffect(() => {
    if (!open) setCopied(false);
  }, [open]);

  const line = state?.error
    ? state.error === 'not_ready'
      ? 'This answer is still being written — share it once it has finished.'
      : state.error === 'no_such_turn'
        ? 'That answer is not in this workspace any more.'
        : 'The link could not be made right now. Nothing was shared.'
    : null;

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ fontSize: 16 }}>Share this answer</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
          Anyone with the link can read this answer and the questions that led to it. Revoke it here
          when you no longer want that.
        </Typography>
        {state?.busy ? (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            Making the link…
          </Typography>
        ) : state?.url ? (
          <Stack direction="row" sx={{ gap: 1, alignItems: 'center' }}>
            <TextField
              fullWidth
              size="small"
              value={state.url}
              inputRef={inputRef}
              slotProps={{ htmlInput: { readOnly: true, 'aria-label': 'Share link', onFocus: (e) => e.target.select() } }}
              sx={(t) => ({ '& input': { fontFamily: t.typography.fontFamilyMono, fontSize: 13 } })}
            />
            <Button
              variant="contained"
              onClick={async () => setCopied(await copyText(state.url, inputRef.current))}
              sx={{ flexShrink: 0 }}
            >
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </Stack>
        ) : line ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {line}
          </Typography>
        ) : null}
      </DialogContent>
      <DialogActions>
        {state?.url ? (
          <Button onClick={onRevoke} color="error" sx={{ mr: 'auto' }}>
            Revoke link
          </Button>
        ) : null}
        <Button onClick={onClose} color="inherit">
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}

ShareDialog.propTypes = {
  onClose: PropTypes.func.isRequired,
  onRevoke: PropTypes.func.isRequired,
  open: PropTypes.bool.isRequired,
  state: PropTypes.object,
};
