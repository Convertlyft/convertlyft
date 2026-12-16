import * as React from 'react';
import PropTypes from 'prop-types';
import FormControlLabel from '@mui/material/FormControlLabel';
import MuiSwitch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { CONNECT_BASE } from '../../internals/channels-logic';
import { connectCall } from '../../internals/connect-call';
import { RIGHT_LABELS } from '../../internals/team-logic';
import { setLiveAnswer, useLiveJson } from '../../internals/useLiveJson';
import { CAPTURE } from '../../../../../../packages/db/src/owner-words';
import { CantLoad, RowSkeleton } from './SettingsRow';

// Owner 2026-10-20 "Record every visit" (packages/db/src/capture-store.ts): on by default; the owner, or a seat with
// the experiments right (the page lists' right), turns it down so only the visits that matter are recorded.
export default function CaptureSetting({ ws, reload }) {
  const url = `${CONNECT_BASE}/connect/capture?ws=${ws}`;
  const { data, error } = useLiveJson(url, { reread: String(reload ?? 0) });
  const [saving, setSaving] = React.useState(false);
  const [note, setNote] = React.useState(null);
  React.useEffect(() => setNote(null), [ws]);
  if (error && !data) return <CantLoad />;
  if (!data) return <RowSkeleton lines={1} />;
  const on = data.capture !== 'problems_only';
  const toggle = async (event) => {
    const capture = event.target.checked ? 'every_visit' : 'problems_only';
    setSaving(true);
    setNote(null);
    const res = await connectCall('/connect/capture', { method: 'POST', body: { ws, capture, confirm: true } });
    setSaving(false);
    if (res.status === 200 && res.body?.status === 'saved') {
      setLiveAnswer(url, (kept) => (kept ? { ...kept, capture } : kept));
      setNote({ ok: true, text: res.body.message });
    } else setNote({ ok: false, text: 'Not saved. Try again.' });
  };
  return (
    <>
      <FormControlLabel
        control={<MuiSwitch checked={on} onChange={toggle} disabled={saving || data.may_edit !== true} slotProps={{ input: { 'aria-label': CAPTURE.label } }} />}
        label={<Typography variant="body2" sx={{ fontWeight: 600 }}>{on ? CAPTURE.everyVisit : CAPTURE.problemsOnly}</Typography>}
      />
      {note ? (
        <Typography variant="caption" component="p" role="status" sx={{ m: 0, color: note.ok ? 'text.secondary' : 'error.main' }}>{note.text}</Typography>
      ) : data.may_edit !== true ? (
        <Typography variant="caption" component="p" sx={{ m: 0, color: 'text.secondary' }}>
          Only the owner, or someone the owner gave the {RIGHT_LABELS.experiments} right, can change this.
        </Typography>
      ) : null}
    </>
  );
}

CaptureSetting.propTypes = { reload: PropTypes.number, ws: PropTypes.string };
