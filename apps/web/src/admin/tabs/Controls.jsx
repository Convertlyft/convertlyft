import * as React from 'react';
import { Title } from 'react-admin';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import StepUpDialog from '../StepUpDialog';
import { adminFetch } from '../lib/api';
import { ACTION_COPY, AMEND_FIELDS, amendBody, controlBody, controlErrorText, needsStepUpAction, stateChips } from '../lib/controls';
import { needsStepUp } from '../lib/step-up';
import { formatAt } from '../lib/time';
import { useZone } from '../timezone';

// Account controls (admin module A7; decisions §1.2, §4, §6.3): the workspace
// actions — suspend / lock, pause / resume ingest, revoke a token, view-as and
// amend mode. A minimal workspace view of its own because A5's Workspaces tab
// is not on master yet; when it lands, its detail links here. Words and request
// bodies: ../lib/controls.js (tested there).

// Label and colour together (voice.md): red = locked, amber = suspended/paused, green = active.
const CHIP_COLOR = { broken: 'error', warn: 'warning', win: 'success' };
const STRIPES = 'repeating-linear-gradient(45deg, rgba(220,38,38,0.12) 0 12px, transparent 12px 24px)';

/** One action: reason + tick, then (for the step-up actions) the authenticator. Also used by People (mfa_reset). */
export function ActionForm({ action, target, onDone }) {
  const [reason, setReason] = React.useState('');
  const [tick, setTick] = React.useState(false);
  const [error, setError] = React.useState(null);
  const [held, setHeld] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const copy = ACTION_COPY[action];

  const runHeld = async (nonce) => {
    try {
      onDone(await adminFetch('/api/admin/controls/run', { method: 'POST', body: { action, nonce } }), action);
      setHeld(null);
    } catch (e) {
      if (needsStepUp(e)) setHeld(nonce);
      else setError(controlErrorText(e.code));
    }
  };
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const answer = await adminFetch('/api/admin/controls', { method: 'POST', body: controlBody(action, target, reason, tick) });
      if (answer.held) {
        setHeld(answer.nonce);
      } else {
        onDone(answer, action);
        setReason('');
        setTick(false);
      }
    } catch (e) {
      setError(controlErrorText(e.code));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}>
      <Typography variant="subtitle2">{copy.title}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{copy.confirm}</Typography>
      <TextField size="small" fullWidth label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} slotProps={{ htmlInput: { maxLength: 500 } }} />
      <FormControlLabel control={<Checkbox checked={tick} onChange={(e) => setTick(e.target.checked)} />} label="I have read this and want to do it" />
      <Button size="small" variant="contained" disabled={busy || !tick || !reason.trim()} onClick={submit}>
        {needsStepUpAction(action) ? `${copy.title} (needs authenticator)` : copy.title}
      </Button>
      {error ? <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert> : null}
      <StepUpDialog open={held !== null} action={copy.title} onCancel={() => setHeld(null)} onDone={() => runHeld(held)} />
    </Box>
  );
}

function AmendPanel({ grant, onClosed }) {
  const [op, setOp] = React.useState('workspace.rename');
  const [value, setValue] = React.useState('');
  const [msg, setMsg] = React.useState(null);
  const left = Math.max(0, Math.round((Date.parse(grant.expiresAt) - Date.now()) / 60000));
  const run = async () => {
    try {
      const r = await adminFetch('/api/admin/amend', { method: 'POST', body: amendBody(grant.id, op, value) });
      setMsg({ ok: true, text: `Changed: ${JSON.stringify(r.before)} → ${JSON.stringify(r.after)}` });
    } catch (e) {
      setMsg({ ok: false, text: controlErrorText(e.code) });
    }
  };
  const end = async () => {
    await adminFetch('/api/admin/controls', { method: 'POST', body: { action: 'end_amend', id: grant.id } }).catch(() => {});
    onClosed();
  };
  return (
    <Box sx={{ backgroundImage: STRIPES, border: 2, borderColor: 'error.main', borderRadius: 1, p: 2 }}>
      <Typography variant="subtitle1" sx={{ color: 'error.main', fontWeight: 700 }}>
        Amend mode: changes are made as Convertlyft support, audited, and the customer sees a notice. About {left} min left.
      </Typography>
      <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
        <TextField select size="small" label="Field" value={op} onChange={(e) => setOp(e.target.value)} sx={{ minWidth: 240 }}>
          {Object.entries(AMEND_FIELDS).map(([k, f]) => <MenuItem key={k} value={k}>{f.label}</MenuItem>)}
        </TextField>
        <TextField size="small" label="New value" value={value} onChange={(e) => setValue(e.target.value)} />
        <Button variant="contained" color="error" onClick={run}>Apply</Button>
        <Button onClick={end}>End amend mode</Button>
      </Stack>
      {msg ? <Alert severity={msg.ok ? 'success' : 'error'} sx={{ mt: 1 }}>{msg.text}</Alert> : null}
    </Box>
  );
}

function Detail({ id }) {
  const { zone } = useZone();
  const [view, setView] = React.useState(null);
  const [amend, setAmend] = React.useState(null);
  const [note, setNote] = React.useState(null);
  const load = React.useCallback(() => {
    adminFetch(`/api/admin/controls?workspace=${id}`).then(setView).catch((e) => setNote(controlErrorText(e.code)));
  }, [id]);
  React.useEffect(load, [load]);
  if (!view) return note ? <Alert severity="error">{note}</Alert> : null;
  const w = view.workspace;
  const target = { accountId: w.billing_account_id, workspaceId: w.id };
  const onDone = (answer, action) => {
    if (action === 'view_as' && answer.enterUrl) {
      window.open(answer.enterUrl, '_blank', 'noopener,noreferrer');
      setNote(`View-as opened in a new tab until ${formatAt(answer.expiresAt, zone)}.`);
    } else if (action === 'amend_start') {
      setAmend({ id: answer.id, expiresAt: answer.expiresAt });
    } else {
      setNote(`${ACTION_COPY[action].title}: done.`);
    }
    load();
  };
  const actions = [w.suspend_kind ? 'unsuspend' : 'suspend_soft', w.suspend_kind === 'lock' ? null : 'suspend_lock',
    w.ingest_disabled_at ? 'resume_ingest' : 'pause_ingest', 'view_as', 'amend_start'].filter(Boolean);
  return (
    <Stack spacing={2}>
      <Typography variant="h6">{w.name} <Typography component="span" color="text.secondary">{w.site_url ?? 'no address'}</Typography></Typography>
      <Stack direction="row" spacing={1}>{stateChips(w).map((c) => <Chip key={c.label} label={c.label} size="small" variant="outlined" color={CHIP_COLOR[c.tone]} />)}</Stack>
      {w.suspend_reason ? <Typography variant="body2">Suspension reason: {w.suspend_reason}</Typography> : null}
      {note ? <Alert severity="info" onClose={() => setNote(null)}>{note}</Alert> : null}
      {amend ? <AmendPanel grant={amend} onClosed={() => { setAmend(null); load(); }} /> : null}
      <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: { md: '1fr 1fr' } }}>
        {actions.map((a) => <ActionForm key={a} action={a} target={target} onDone={onDone} />)}
      </Box>
      <Typography variant="subtitle1">API / MCP tokens</Typography>
      <Table size="small">
        <TableHead><TableRow><TableCell>Name</TableCell><TableCell>Client</TableCell><TableCell>Last used</TableCell><TableCell>State</TableCell><TableCell /></TableRow></TableHead>
        <TableBody>
          {view.tokens.map((t) => (
            <TableRow key={t.id}>
              <TableCell>{t.name}</TableCell>
              <TableCell>{t.client_id ?? '—'}</TableCell>
              <TableCell>{t.last_used_at ? formatAt(t.last_used_at, zone) : 'never'}</TableCell>
              <TableCell>{t.revoked_at ? `revoked ${formatAt(t.revoked_at, zone)}` : 'open'}</TableCell>
              <TableCell>{t.revoked_at ? null : <ActionForm action="revoke_token" target={{ ...target, tokenId: t.id }} onDone={onDone} />}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Typography variant="subtitle1">Notices the customer sees</Typography>
      {view.notices.length === 0 ? <Typography variant="body2" color="text.secondary">None.</Typography> : view.notices.map((n) => (
        <Typography key={n.id} variant="body2">{formatAt(n.created_at, zone)} · {n.kind} · {n.message}{n.cleared_at ? ' (cleared)' : ''}</Typography>
      ))}
      <Typography variant="subtitle1">View-as and amend windows</Typography>
      {[...view.viewAs.map((g) => ({ ...g, kind: 'view-as' })), ...view.amend.map((g) => ({ ...g, kind: 'amend' }))].map((g) => (
        <Typography key={g.id} variant="body2">{formatAt(g.created_at, zone)} · {g.kind} · {g.reason} · {g.ended_at ? 'ended' : `until ${formatAt(g.expires_at, zone)}`}</Typography>
      ))}
    </Stack>
  );
}

export default function Controls() {
  const [rows, setRows] = React.useState(null);
  const [pick, setPick] = React.useState(null);
  const [error, setError] = React.useState(null);
  React.useEffect(() => {
    adminFetch('/api/admin/controls').then((r) => setRows(r.data)).catch((e) => setError(controlErrorText(e.code)));
  }, []);
  return (
    <Card sx={{ mt: 2 }}>
      <Title title="Account controls" />
      <CardContent>
        {error ? <Alert severity="error">{error}</Alert> : null}
        <Box sx={{ display: 'grid', gap: 3, gridTemplateColumns: { lg: 'minmax(280px, 1fr) 2fr' } }}>
          <Table size="small">
            <TableHead><TableRow><TableCell>Workspace</TableCell><TableCell>State</TableCell></TableRow></TableHead>
            <TableBody>
              {(rows ?? []).map((w) => (
                <TableRow key={w.id} hover selected={pick === w.id} onClick={() => setPick(w.id)} sx={{ cursor: 'pointer' }}>
                  <TableCell>{w.name}<Typography variant="caption" display="block" color="text.secondary">{w.site_url ?? 'no address'}</Typography></TableCell>
                  <TableCell>{stateChips(w).map((c) => <Chip key={c.label} label={c.label} size="small" variant="outlined" color={CHIP_COLOR[c.tone]} sx={{ mr: 0.5 }} />)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {pick ? <Detail id={pick} /> : <Typography color="text.secondary">Pick a workspace.</Typography>}
        </Box>
      </CardContent>
    </Card>
  );
}
