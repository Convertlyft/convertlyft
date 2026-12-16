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
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import AllowanceGrantPanel from '../AllowanceGrantPanel';
import PlanPanel from '../PlanPanel';
import StepUpDialog from '../StepUpDialog';
import { adminFetch } from '../lib/api';
import {
  accountStatus, creditErrorText, creditRequestBody, executePath, grantOption, previewLine,
} from '../lib/credits';
import { needsStepUp } from '../lib/step-up';
import { formatAt } from '../lib/time';
import { useZone } from '../timezone';

// Tab 4, Usage & credits (admin module A2). Every billing account's balance
// and this UTC month's grant and spend, lowest balance first; one account's
// ledger; and the grant / clawback action: Preview changes (a real write,
// rolled back) → Confirm → authenticator step-up → run. The reading of every
// answer is in ../lib/credits.js and tested there.

const num = (v) => Number(v).toLocaleString('en-US');
const EMPTY = { kind: 'grant', credits: '', reason: '', expiresOn: '', grantId: '', allowNegative: false };

function AccountDetail({ account, onChanged }) {
  const { zone } = useZone();
  const [view, setView] = React.useState(null);
  const [form, setForm] = React.useState(EMPTY);
  const [held, setHeld] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [done, setDone] = React.useState(null);
  const [stepUp, setStepUp] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(() => {
    adminFetch(`/api/admin/credits?account=${account.id}`).then(setView).catch(() => setError(creditErrorText('load')));
  }, [account.id]);
  React.useEffect(() => {
    setForm(EMPTY);
    setHeld(null);
    setDone(null);
    setError(null);
    load();
  }, [load]);

  const set = (patch) => {
    setForm((f) => ({ ...f, ...patch }));
    setHeld(null);
    setDone(null);
  };

  const runPreview = async () => {
    setBusy(true);
    setError(null);
    try {
      setHeld(await adminFetch('/api/admin/credits/preview', { method: 'POST', body: creditRequestBody({ ...form, accountId: account.id }) }));
    } catch (e) {
      setError(creditErrorText(e.code));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await adminFetch(executePath(form.kind), { method: 'POST', body: { nonce: held.nonce } });
      setDone(`Done. Balance is now ${num(result.after)}.`);
      setHeld(null);
      setForm(EMPTY);
      load();
      onChanged();
    } catch (e) {
      if (needsStepUp(e)) setStepUp(true);
      else setError(creditErrorText(e.code));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card variant="outlined" sx={{ mt: 2 }}>
      <CardContent>
        <Typography variant="subtitle1">{account.ownerEmail ?? account.id}</Typography>
        <Typography variant="caption" color="text.secondary">{account.id} · plan {account.plan ?? 'not set'}</Typography>

        <Stack spacing={1.5} sx={{ mt: 2, maxWidth: 560 }}>
          <ToggleButtonGroup size="small" exclusive value={form.kind} onChange={(_e, v) => v && set({ kind: v })}>
            <ToggleButton value="grant">Grant</ToggleButton>
            <ToggleButton value="clawback">Clawback</ToggleButton>
          </ToggleButtonGroup>
          {form.kind === 'clawback' ? (
            <TextField select size="small" label="Claw back from" value={form.grantId} onChange={(e) => set({ grantId: e.target.value })}>
              <MenuItem value="">General clawback (not linked to a grant)</MenuItem>
              {(view?.grants ?? []).map((g) => <MenuItem key={g.id} value={g.id}>{grantOption(g)}</MenuItem>)}
            </TextField>
          ) : null}
          <TextField
            size="small"
            label={form.kind === 'clawback' && form.grantId ? 'Credits (blank = all that is left)' : 'Credits'}
            value={form.credits}
            onChange={(e) => set({ credits: e.target.value.replace(/\D/g, '') })}
          />
          {form.kind === 'grant' ? (
            <TextField size="small" type="date" label="Expires on (UTC, blank = never)" value={form.expiresOn}
              onChange={(e) => set({ expiresOn: e.target.value })} slotProps={{ inputLabel: { shrink: true } }} />
          ) : null}
          {form.kind === 'clawback' && !form.grantId ? (
            <FormControlLabel
              control={<Checkbox checked={form.allowNegative} onChange={(e) => set({ allowNegative: e.target.checked })} />}
              label="Allow the balance to go below zero (super admin)"
            />
          ) : null}
          <TextField size="small" label="Reason (required, kept in the audit log)" value={form.reason} multiline
            onChange={(e) => set({ reason: e.target.value })} />
          <Button variant="outlined" disabled={busy} onClick={runPreview}>Preview changes</Button>
          {held ? (
            <Alert severity="info" action={<Button onClick={confirm} disabled={busy}>Confirm</Button>}>
              {previewLine(held.preview)}
            </Alert>
          ) : null}
          {error ? <Alert severity="error">{error}</Alert> : null}
          {done ? <Alert severity="success">{done}</Alert> : null}
        </Stack>

        {/* Admin A3: the account's plan — comp, end override, change paid plan. */}
        <PlanPanel accountId={account.id} onChanged={onChanged} />
        <AllowanceGrantPanel accountId={account.id} />

        <Typography variant="subtitle2" sx={{ mt: 3, mb: 1 }}>Ledger (newest first)</Typography>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>{`When (${zone})`}</TableCell>
              <TableCell>Kind</TableCell>
              <TableCell>Action</TableCell>
              <TableCell>Who</TableCell>
              <TableCell>Reason</TableCell>
              <TableCell align="right">Credits</TableCell>
              <TableCell align="right">Balance after</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {(view?.entries ?? []).map((r) => (
              <TableRow key={r.id}>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatAt(r.at, zone)}</TableCell>
                <TableCell>{r.kind}</TableCell>
                <TableCell>{r.action}{r.expiresAt ? ` · expires ${r.expiresAt.slice(0, 10)}` : ''}</TableCell>
                <TableCell>{r.actorEmail ?? ''}</TableCell>
                <TableCell>{r.reason ?? ''}</TableCell>
                <TableCell align="right">{num(r.credits)}</TableCell>
                <TableCell align="right">{num(r.balanceAfter)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      <StepUpDialog
        open={stepUp}
        action={previewLine(held?.preview)}
        onCancel={() => setStepUp(false)}
        onDone={() => {
          setStepUp(false);
          confirm();
        }}
      />
    </Card>
  );
}

export default function Credits() {
  const [rows, setRows] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const [picked, setPicked] = React.useState(null);
  const load = React.useCallback(() => {
    adminFetch('/api/admin/credits').then((b) => setRows(b.data)).catch(() => setFailed(true));
  }, []);
  React.useEffect(load, [load]);
  const month = rows?.[0]?.month;
  return (
    <Box sx={{ p: 2 }}>
      <Title title="Usage & credits" />
      {failed ? <Alert severity="error">The accounts did not load. No balance is shown.</Alert> : null}
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>Owner</TableCell>
            <TableCell>Plan</TableCell>
            <TableCell align="right">Balance</TableCell>
            <TableCell align="right">{`Granted ${month ?? ''} (UTC)`}</TableCell>
            <TableCell align="right">{`Spent ${month ?? ''} (UTC)`}</TableCell>
            <TableCell>Status</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {(rows ?? []).map((r) => {
            const status = accountStatus(r);
            return (
              <TableRow key={r.id} hover selected={picked?.id === r.id} onClick={() => setPicked(r)} sx={{ cursor: 'pointer' }}>
                <TableCell>{r.ownerEmail ?? r.id}</TableCell>
                <TableCell>{r.plan ?? 'not set'}</TableCell>
                <TableCell align="right">{num(r.balance)}</TableCell>
                <TableCell align="right">{num(r.grantedThisMonth)}</TableCell>
                <TableCell align="right">{num(r.spentThisMonth)}</TableCell>
                <TableCell>{status ? <Chip size="small" color={status.severity} label={status.label} /> : null}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {picked ? <AccountDetail account={picked} onChanged={load} /> : null}
    </Box>
  );
}
