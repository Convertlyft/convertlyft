import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import StepUpDialog from './StepUpDialog';
import { adminFetch } from './lib/api';
import { GRANT_KIND_LABEL, grantErrorText, grantPreviewLine, grantRequestBody } from './lib/allowance-grants';
import { needsStepUp } from './lib/step-up';

// CVL-388 S-A (0404): a support grant adds to ONE allowance until a day — "+100 SEO content briefs this
// month (support)" — where a comp (PlanPanel) moves the whole plan. Preview (rolled back) → Confirm →
// authenticator step-up → run; the grant and its audit row commit together.

const EMPTY = { kind: 'page_plans', extra: '', until: '', reason: '' };

export default function AllowanceGrantPanel({ accountId }) {
  const [form, setForm] = React.useState(EMPTY);
  const [held, setHeld] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [done, setDone] = React.useState(null);
  const [stepUp, setStepUp] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { setForm(EMPTY); setHeld(null); setDone(null); setError(null); }, [accountId]);
  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setHeld(null); setDone(null); };

  const run = async (path, body, onOk) => {
    setBusy(true);
    setError(null);
    try {
      onOk(await adminFetch(path, { method: 'POST', body }));
    } catch (e) {
      if (needsStepUp(e)) setStepUp(true);
      else setError(grantErrorText(e.code));
    } finally {
      setBusy(false);
    }
  };
  const preview = () => run('/api/admin/allowances/preview', grantRequestBody(form, accountId), setHeld);
  const confirm = () => run('/api/admin/allowances/grant', { nonce: held.nonce }, (r) => {
    setDone(`Done. ${grantPreviewLine(r)}`);
    setHeld(null);
    setForm(EMPTY);
  });

  return (
    <Stack spacing={1.5} sx={{ mt: 3, maxWidth: 560 }}>
      <Typography variant="subtitle2">Allowance grant (support)</Typography>
      <TextField select size="small" label="Allowance" value={form.kind} onChange={(e) => set({ kind: e.target.value })}>
        {Object.entries(GRANT_KIND_LABEL).map(([k, label]) => <MenuItem key={k} value={k}>{label}</MenuItem>)}
      </TextField>
      <TextField size="small" label="How many more" value={form.extra} onChange={(e) => set({ extra: e.target.value.replace(/\D/g, '') })} />
      <TextField size="small" type="date" label="Last day (UTC)" value={form.until}
        onChange={(e) => set({ until: e.target.value })} slotProps={{ inputLabel: { shrink: true } }} />
      <TextField size="small" label="Reason (required, kept in the audit log)" value={form.reason} multiline
        onChange={(e) => set({ reason: e.target.value })} />
      <Button variant="outlined" disabled={busy} onClick={preview}>Preview changes</Button>
      {held ? (
        <Alert severity="info" action={<Button onClick={confirm} disabled={busy}>Confirm</Button>}>{grantPreviewLine(held.preview)}</Alert>
      ) : null}
      {error ? <Alert severity="error">{error}</Alert> : null}
      {done ? <Alert severity="success">{done}</Alert> : null}
      <StepUpDialog
        open={stepUp}
        action={grantPreviewLine(held?.preview)}
        onCancel={() => setStepUp(false)}
        onDone={() => { setStepUp(false); confirm(); }}
      />
    </Stack>
  );
}

AllowanceGrantPanel.propTypes = { accountId: PropTypes.string.isRequired };
