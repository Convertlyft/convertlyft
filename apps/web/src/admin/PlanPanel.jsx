import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import StepUpDialog from './StepUpDialog';
import { adminFetch } from './lib/api';
import { holdLine, leftOverLine, overrideLine, overridePreviewLine, paidChangeReason, promoErrorText, tierLabel } from './lib/promos';
import { needsStepUp } from './lib/step-up';

// One account's plan (admin module A3; decisions §6.3, R12): the paid tier
// (Stripe's), the override, the effective plan (the higher of the two), and
// three separate actions — Comp plan (a free override, live), End override
// (the sandbox one-click reset too) and Change paid plan (Stripe; disabled with
// its reason while paid plans are closed or there is no subscription). Each:
// tick + reason → Preview changes → Confirm → authenticator → run. A plan
// change Stripe never confirmed (held, 0447) shows here with "Clear plan-change
// hold" (CVL-448), the same flow, after ops has checked the subscription in Stripe.

const EMPTY = { kind: 'comp', plan: '', endsOn: '', interval: 'month', reason: '' };

export default function PlanPanel({ accountId, onChanged }) {
  const [state, setState] = React.useState(null);
  const [form, setForm] = React.useState(EMPTY);
  const [confirm, setConfirm] = React.useState(false);
  const [held, setHeld] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [done, setDone] = React.useState(null);
  const [stepUp, setStepUp] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(() => {
    adminFetch(`/api/admin/plans?account=${accountId}`).then(setState).catch((e) => setError(promoErrorText(e.code)));
  }, [accountId]);
  React.useEffect(() => {
    setForm(EMPTY);
    setHeld(null);
    setDone(null);
    setError(null);
    setConfirm(false);
    load();
  }, [load]);
  const set = (patch) => {
    setForm((f) => ({ ...f, ...patch }));
    setHeld(null);
    setDone(null);
    setError(null);
  };

  const preview = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = {
        kind: form.kind, billing_account_id: accountId, reason: form.reason.trim(), confirm,
        ...(form.kind === 'end' || form.kind === 'clear-hold' ? {} : { plan: form.plan }),
        ...(form.kind === 'comp' ? { ends_on: form.endsOn || null } : {}),
        ...(form.kind === 'change' ? { interval: form.interval } : {}),
      };
      setHeld(await adminFetch('/api/admin/plans/preview', { method: 'POST', body }));
    } catch (e) {
      setError(promoErrorText(e.code));
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await adminFetch('/api/admin/plans/run', { method: 'POST', body: { kind: form.kind, nonce: held.nonce } });
      setDone('Done.');
      setHeld(null);
      setForm(EMPTY);
      setConfirm(false);
      load();
      onChanged?.();
    } catch (e) {
      if (needsStepUp(e)) setStepUp(true);
      else setError(promoErrorText(e.code));
    } finally {
      setBusy(false);
    }
  };

  // The tier picker starts on the first tier the server offers (plans.ts order).
  React.useEffect(() => {
    if (!form.plan && state?.tiers?.[0]) setForm((f) => ({ ...f, plan: state.tiers[0].id }));
  }, [state, form.plan]);

  const changeBlocked = paidChangeReason(state);
  return (
    <Stack spacing={1.5} sx={{ mt: 2, maxWidth: 560 }}>
      <Typography variant="subtitle2">Plan</Typography>
      {state ? (
        <Typography variant="body2">
          Paid (Stripe): {tierLabel(state.paidPlan)} · {overrideLine(state.override)} · Effective: <b>{tierLabel(state.effectivePlan)}</b>
        </Typography>
      ) : null}
      {state?.hold ? (
        <Alert severity="warning" action={
          <Button size="small" disabled={form.kind === 'clear-hold'} onClick={() => set({ kind: 'clear-hold' })}>Clear plan-change hold</Button>
        }>
          {holdLine(state.hold)} Check the subscription in Stripe first. Clearing only removes the hold here; it changes nothing on Stripe, and it stops the automatic Stripe check, so any price-book move left pending as unconfirmed and any downgrade the owner scheduled are no longer picked up: check those by hand. {leftOverLine(state.hold.leftOver)}
        </Alert>
      ) : null}
      <ToggleButtonGroup size="small" exclusive value={form.kind} onChange={(_e, v) => v && set({ kind: v })}>
        <ToggleButton value="comp">Comp plan</ToggleButton>
        <ToggleButton value="end" disabled={!state?.override}>{state?.override?.source === 'sandbox' ? 'Reset sandbox' : 'End override'}</ToggleButton>
        <ToggleButton value="change">Change paid plan</ToggleButton>
      </ToggleButtonGroup>
      {form.kind === 'change' && changeBlocked ? <Alert severity="info">{changeBlocked}</Alert> : null}
      {form.kind !== 'end' && form.kind !== 'clear-hold' ? (
        <TextField select size="small" label="Tier" value={form.plan} onChange={(e) => set({ plan: e.target.value })}>
          {(state?.tiers ?? []).map((t) => <MenuItem key={t.id} value={t.id}>{t.label}</MenuItem>)}
        </TextField>
      ) : null}
      {form.kind === 'comp' ? (
        <TextField size="small" type="date" label="Ends on (UTC, blank = until ended)" value={form.endsOn}
          onChange={(e) => set({ endsOn: e.target.value })} slotProps={{ inputLabel: { shrink: true } }} />
      ) : null}
      {form.kind === 'change' ? (
        <TextField select size="small" label="Billed" value={form.interval} onChange={(e) => set({ interval: e.target.value })}>
          <MenuItem value="month">Monthly</MenuItem>
          <MenuItem value="year">Yearly</MenuItem>
        </TextField>
      ) : null}
      <TextField size="small" label="Reason (required, kept in the audit log)" value={form.reason} multiline
        onChange={(e) => set({ reason: e.target.value })} />
      <FormControlLabel control={<Checkbox checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />} label="I have checked this change" />
      <Button variant="outlined" disabled={busy || !confirm || (form.kind === 'change' && Boolean(changeBlocked))} onClick={preview}>
        Preview changes
      </Button>
      {held ? (
        <Alert severity="info" action={<Button onClick={run} disabled={busy}>Confirm</Button>}>{overridePreviewLine(held.preview)}</Alert>
      ) : null}
      {error ? <Alert severity="error">{error}</Alert> : null}
      {done ? <Alert severity="success">{done}</Alert> : null}
      <StepUpDialog open={stepUp} action={overridePreviewLine(held?.preview)} onCancel={() => setStepUp(false)}
        onDone={() => { setStepUp(false); run(); }} />
    </Stack>
  );
}

PlanPanel.propTypes = { accountId: PropTypes.string.isRequired, onChanged: PropTypes.func };
