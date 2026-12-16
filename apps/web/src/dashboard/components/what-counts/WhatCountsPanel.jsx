import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { WHAT_COUNTS } from '../../../../../../packages/db/src/owner-words';
import { setLiveAnswer, useLiveJson } from '../../internals/useLiveJson';
import { afterSave, choiceName, countingUrl, saveResults, timesLine, withResult } from '../../internals/what-counts';

/**
 * WHAT COUNTS AS YOUR RESULT? (owner rulings 15 Nov, to-do 10 and Q-S10). What the site sent in the last 30 days that
 * can be its result, each with its count and a tick box. On a service or lead-gen site a sent form and a contact tap
 * say Suggested and are never ticked for the owner. "Count these from now on" saves the newly ticked ones: they count
 * from the moment of saving, and past days are not recounted (said in one sentence). What counts already is ticked and
 * cannot be unticked here: Settings → This site removes it. A seat that may not change it (only the owner or an admin
 * may: the server's rule, `may_edit`) sees the same list read-only, with no button.
 *
 * Opened through internals/whatCountsOpen.js (WhatCountsHost.jsx); its own chunk.
 */
function Choice({ choice, checked, disabled, onToggle }) {
  const name = choiceName(choice.key);
  return (
    <Box component="label" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, py: 0.75, cursor: disabled ? 'default' : 'pointer' }}>
      <Checkbox
        checked={checked}
        disabled={disabled}
        onChange={() => onToggle(choice.key)}
        slotProps={{ input: { 'aria-label': name } }}
        sx={{ p: 0.5, mt: -0.25 }}
      />
      <Box sx={{ minWidth: 0 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere', fontFamily: choice.own ? 'monospace' : undefined }}>
            {name}
          </Typography>
          {choice.suggested ? <Chip size="small" variant="outlined" label={WHAT_COUNTS.suggested} /> : null}
          {choice.counts ? <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600 }}>{WHAT_COUNTS.countsNow}</Typography> : null}
        </Stack>
        <Typography variant="caption" component="p" sx={{ m: 0, color: 'text.secondary' }}>
          {timesLine(choice.events)}
        </Typography>
      </Box>
    </Box>
  );
}

Choice.propTypes = { checked: PropTypes.bool, choice: PropTypes.object.isRequired, disabled: PropTypes.bool, onToggle: PropTypes.func.isRequired };

export default function WhatCountsPanel({ ws, open, onClose }) {
  const url = countingUrl(ws);
  const { data, error } = useLiveJson(open ? url : null);
  const [picked, setPicked] = React.useState(() => new Set());
  const [saving, setSaving] = React.useState(false);
  const [note, setNote] = React.useState(null); // { ok, text }
  React.useEffect(() => { setPicked(new Set()); setNote(null); }, [ws, open]);

  const mayEdit = data?.may_edit === true;
  const choices = data?.choices ?? [];
  const toggle = (key) => setPicked((was) => {
    const next = new Set(was);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const save = async () => {
    setSaving(true);
    setNote(null);
    const result = await saveResults(ws, { count: [...picked] });
    setSaving(false);
    if (!result.ok) {
      setNote({ ok: false, text: result.message });
      return;
    }
    setLiveAnswer(url, (kept) => afterSave(kept, result.counting));
    setPicked(new Set());
    setNote({ ok: true, text: WHAT_COUNTS.saved });
  };

  let body;
  if (error && !data) body = <Typography variant="body2" sx={{ color: 'warning.main' }}>{WHAT_COUNTS.cantLoad}</Typography>;
  else if (!data) body = <Box aria-busy="true"><Skeleton variant="text" width="80%" /><Skeleton variant="text" width="60%" /><Skeleton variant="text" width="70%" /></Box>;
  else {
    body = (
      <>
        <Typography variant="body2" sx={{ mb: 1 }}>{withResult(WHAT_COUNTS.intro, data.siteType)}</Typography>
        {choices.length === 0 ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{WHAT_COUNTS.noneSent}</Typography>
        ) : (
          <Box role="group" aria-label={WHAT_COUNTS.title}>
            {choices.map((c) => (
              <Choice key={c.key} choice={c} checked={c.counts || picked.has(c.key)} disabled={!mayEdit || c.counts || saving} onToggle={toggle} />
            ))}
          </Box>
        )}
        {choices.some((c) => c.key === 'form_submit') ? (
          <Typography variant="caption" component="p" sx={{ mt: 1, color: 'text.secondary' }}>{WHAT_COUNTS.formsNote}</Typography>
        ) : null}
        <Typography variant="body2" sx={{ mt: 1.5 }}>{WHAT_COUNTS.forwardOnly}</Typography>
        {!mayEdit ? (
          <Typography variant="caption" component="p" sx={{ mt: 1, color: 'text.secondary' }}>{WHAT_COUNTS.readOnly}</Typography>
        ) : null}
        {note ? (
          <Typography variant="body2" role="status" sx={{ mt: 1, color: note.ok ? 'text.secondary' : 'error.main' }}>{note.text}</Typography>
        ) : null}
      </>
    );
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="what-counts-title">
      <DialogTitle id="what-counts-title">{WHAT_COUNTS.title}</DialogTitle>
      <DialogContent dividers>{body}</DialogContent>
      <DialogActions sx={{ px: 3, py: 1.5, gap: 1, flexWrap: 'wrap' }}>
        <Button onClick={onClose} color="inherit" sx={{ minHeight: { xs: 44, md: 36 } }}>{WHAT_COUNTS.close}</Button>
        {mayEdit ? (
          <Button variant="contained" onClick={save} disabled={saving || picked.size === 0} sx={{ minHeight: { xs: 44, md: 36 } }}>
            {saving ? WHAT_COUNTS.saving : WHAT_COUNTS.save}
          </Button>
        ) : null}
      </DialogActions>
    </Dialog>
  );
}

WhatCountsPanel.propTypes = { onClose: PropTypes.func.isRequired, open: PropTypes.bool, ws: PropTypes.string };
