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
import StepUpDialog from '../StepUpDialog';
import { adminFetch } from '../lib/api';
import {
  EMPTY_FORM, generateCode, isVanity, promoErrorText, promoRequestBody, shareableLink, statusChip,
  summaryLines, usedLine, valueLine,
} from '../lib/promos';
import { needsStepUp } from '../lib/step-up';
import { formatAt } from '../lib/time';
import { useZone } from '../timezone';

// Tab 10, Promo codes (admin module A3). Create (Stripe's coupon form +
// Shopify's "Generate code" + a live summary card), the list (status / used /
// expires), one code's redemptions, deactivate, duplicate, copy the shareable
// link. Credits and plan-trial codes: tick + audit. Discount codes: tick, then
// the authenticator (the server parks the request until the TOTP is fresh).
// The reading of every answer is in ../lib/promos.js and tested there.

function CreateForm({ onCreated, tiers }) {
  const [form, setForm] = React.useState(EMPTY_FORM);
  const [confirm, setConfirm] = React.useState(false);
  const [error, setError] = React.useState(null);
  const [held, setHeld] = React.useState(null);
  const [stepUp, setStepUp] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const set = (patch) => {
    setForm((f) => ({ ...f, ...patch }));
    setError(null);
    setHeld(null);
  };
  // The trial picker starts on the first tier the server offers.
  React.useEffect(() => {
    if (!form.trialPlan && tiers[0]) setForm((f) => ({ ...f, trialPlan: tiers[0].id }));
  }, [tiers, form.trialPlan]);

  const finish = (promo) => {
    setForm(EMPTY_FORM);
    setConfirm(false);
    setHeld(null);
    onCreated(promo);
  };

  const runHeld = async (nonce) => {
    setBusy(true);
    try {
      finish((await adminFetch('/api/admin/promos/run', { method: 'POST', body: { nonce } })).promo);
    } catch (e) {
      if (needsStepUp(e)) setStepUp(true);
      else setError(promoErrorText(e.code));
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await adminFetch('/api/admin/promos', { method: 'POST', body: promoRequestBody(form, confirm) });
      if (out.stepUp) {
        setHeld(out.nonce);
        setBusy(false);
        await runHeld(out.nonce);
        return;
      }
      finish(out.promo);
    } catch (e) {
      setError(promoErrorText(e.code));
    } finally {
      setBusy(false);
    }
  };

  const num = (v) => v.replace(/\D/g, '');
  return (
    <Card variant="outlined" sx={{ mb: 2 }}>
      <CardContent>
        <Typography variant="subtitle1" sx={{ mb: 1 }}>New promo code</Typography>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={3}>
          <Stack spacing={1.5} sx={{ flex: 1, maxWidth: 520 }}>
            <ToggleButtonGroup size="small" exclusive value={form.kind} onChange={(_e, v) => v && set({ kind: v })}>
              <ToggleButton value="credits">Credits</ToggleButton>
              <ToggleButton value="plan_trial">Plan trial</ToggleButton>
              <ToggleButton value="discount">Discount</ToggleButton>
            </ToggleButtonGroup>
            <Stack direction="row" spacing={1}>
              <TextField size="small" label="Code (blank = generated)" value={form.code} fullWidth
                onChange={(e) => set({ code: e.target.value.toUpperCase() })} />
              <Button size="small" onClick={() => set({ code: generateCode() })}>Generate code</Button>
            </Stack>
            {form.kind === 'credits' ? (
              <TextField size="small" label="Credits" value={form.credits} onChange={(e) => set({ credits: num(e.target.value) })} />
            ) : null}
            {form.kind === 'plan_trial' ? (
              <Stack direction="row" spacing={1}>
                <TextField select size="small" label="Tier" value={form.trialPlan} onChange={(e) => set({ trialPlan: e.target.value })} sx={{ minWidth: 160 }}>
                  {tiers.map((t) => <MenuItem key={t.id} value={t.id}>{t.label}</MenuItem>)}
                </TextField>
                <TextField size="small" label="Days" value={form.trialDays} onChange={(e) => set({ trialDays: num(e.target.value) })} />
              </Stack>
            ) : null}
            {form.kind === 'discount' ? (
              <Stack direction="row" spacing={1}>
                <TextField size="small" label="Percent off" value={form.percentOff} onChange={(e) => set({ percentOff: num(e.target.value) })} />
                <TextField select size="small" label="Duration" value={form.duration} onChange={(e) => set({ duration: e.target.value })} sx={{ minWidth: 140 }}>
                  <MenuItem value="once">Once</MenuItem>
                  <MenuItem value="repeating">Multiple months</MenuItem>
                  <MenuItem value="forever">Forever</MenuItem>
                </TextField>
                {form.duration === 'repeating' ? (
                  <TextField size="small" label="Months" value={form.durationMonths} onChange={(e) => set({ durationMonths: num(e.target.value) })} />
                ) : null}
              </Stack>
            ) : null}
            <Stack direction="row" spacing={1}>
              <TextField size="small" label="Max redemptions (blank = no limit)" value={form.maxRedemptions} fullWidth
                onChange={(e) => set({ maxRedemptions: num(e.target.value) })} />
              <TextField size="small" type="date" label="Expires on (UTC)" value={form.expiresOn}
                onChange={(e) => set({ expiresOn: e.target.value })} slotProps={{ inputLabel: { shrink: true } }} />
            </Stack>
            <TextField size="small" label="Internal note (never shown to customers)" value={form.note} onChange={(e) => set({ note: e.target.value })} />
            <FormControlLabel control={<Checkbox checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />}
              label="I have checked this code and want to create it" />
            <Button variant="contained" disabled={busy || !confirm} onClick={create}>Create code</Button>
            {error ? <Alert severity="error">{error}</Alert> : null}
          </Stack>
          <Card variant="outlined" sx={{ flex: 1, alignSelf: 'flex-start', maxWidth: 420 }}>
            <CardContent>
              <Typography variant="subtitle2" sx={{ mb: 1 }}>Summary</Typography>
              {summaryLines(form).map((l) => <Typography key={l} variant="body2" sx={{ mb: 0.5 }}>{l}</Typography>)}
            </CardContent>
          </Card>
        </Stack>
      </CardContent>
      <StepUpDialog open={stepUp} action="Create a discount code" onCancel={() => setStepUp(false)}
        onDone={() => { setStepUp(false); if (held) runHeld(held); }} />
    </Card>
  );
}

function Detail({ id, onChanged }) {
  const { zone } = useZone();
  const [view, setView] = React.useState(null);
  const [confirm, setConfirm] = React.useState(false);
  const [msg, setMsg] = React.useState(null);
  const [held, setHeld] = React.useState(null);
  const load = React.useCallback(() => {
    adminFetch(`/api/admin/promos?id=${id}`).then(setView).catch(() => setMsg({ severity: 'error', text: 'This code did not load.' }));
  }, [id]);
  React.useEffect(() => { setConfirm(false); setMsg(null); load(); }, [load]);
  if (!view) return msg ? <Alert severity={msg.severity}>{msg.text}</Alert> : null;
  const p = view.promo;
  const runHeld = async (nonce) => {
    try {
      const made = await adminFetch('/api/admin/promos/run', { method: 'POST', body: { nonce } });
      setMsg({ severity: 'success', text: `Duplicated as ${made.promo.code}.` });
      onChanged();
    } catch (e) {
      if (needsStepUp(e)) setHeld(nonce);
      else setMsg({ severity: 'error', text: promoErrorText(e.code) });
    }
  };
  const act = async (op) => {
    try {
      const out = await adminFetch('/api/admin/promos', { method: 'POST', body: { op, id, confirm } });
      // A discount copy is parked until the authenticator says yes.
      if (out.stepUp) return runHeld(out.nonce);
      setMsg({ severity: 'success', text: op === 'deactivate' ? 'Deactivated.' : `Duplicated as ${out.promo.code}.` });
      load();
      onChanged();
    } catch (e) {
      setMsg({ severity: 'error', text: promoErrorText(e.code) });
    }
    return undefined;
  };
  const copy = () => navigator.clipboard?.writeText(shareableLink(p.code)).then(() => setMsg({ severity: 'success', text: 'Link copied.' }));
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="subtitle1" sx={{ fontFamily: 'monospace' }}>{p.code}</Typography>
        <Typography variant="body2" sx={{ mb: 1 }}>{valueLine(p)} · used {usedLine(p)}{p.note ? ` · ${p.note}` : ''}</Typography>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1 }}>
          {!isVanity(p.code) ? <Button size="small" onClick={copy}>Copy shareable link</Button> : (
            <Typography variant="caption" color="text.secondary">Vanity code: redeemable in Billing only, so it has no link.</Typography>
          )}
          <FormControlLabel control={<Checkbox size="small" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />} label="Confirm" />
          <Button size="small" disabled={!confirm} onClick={() => act('duplicate')}>Duplicate</Button>
          <Button size="small" color="error" disabled={!confirm || !p.active} onClick={() => act('deactivate')}>Deactivate</Button>
        </Stack>
        {msg ? <Alert severity={msg.severity} sx={{ mb: 1 }}>{msg.text}</Alert> : null}
        <Typography variant="subtitle2">Redemptions</Typography>
        <Table size="small">
          <TableHead><TableRow><TableCell>{`When (${zone})`}</TableCell><TableCell>Account owner</TableCell><TableCell>Door</TableCell><TableCell>Status</TableCell></TableRow></TableHead>
          <TableBody>
            {view.redemptions.map((r) => (
              <TableRow key={r.id}>
                <TableCell>{formatAt(r.at, zone)}</TableCell>
                <TableCell>{r.ownerEmail ?? r.billingAccountId}</TableCell>
                <TableCell>{r.via}</TableCell>
                <TableCell>{r.status}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {view.redemptions.length === 0 ? <Typography variant="body2" color="text.secondary">Nobody has redeemed this code yet.</Typography> : null}
      </CardContent>
      <StepUpDialog open={Boolean(held)} action="Duplicate a discount code" onCancel={() => setHeld(null)}
        onDone={() => { const n = held; setHeld(null); runHeld(n); }} />
    </Card>
  );
}

export default function PromoCodes() {
  const { zone } = useZone();
  const [rows, setRows] = React.useState(null);
  const [tiers, setTiers] = React.useState([]);
  const [failed, setFailed] = React.useState(false);
  const [picked, setPicked] = React.useState(null);
  const load = React.useCallback(() => {
    adminFetch('/api/admin/promos').then((b) => { setRows(b.data); setTiers(b.tiers ?? []); }).catch(() => setFailed(true));
  }, []);
  React.useEffect(load, [load]);
  return (
    <Box sx={{ p: 2 }}>
      <Title title="Promo codes" />
      <CreateForm tiers={tiers} onCreated={(p) => { load(); setPicked(p.id); }} />
      {failed ? <Alert severity="error">The codes did not load.</Alert> : null}
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>Code</TableCell><TableCell>Gives</TableCell><TableCell>Status</TableCell>
            <TableCell align="right">Used</TableCell><TableCell>{`Expires (${zone})`}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {(rows ?? []).map((p) => {
            const chip = statusChip(p.status);
            return (
              <TableRow key={p.id} hover selected={picked === p.id} onClick={() => setPicked(p.id)} sx={{ cursor: 'pointer' }}>
                <TableCell sx={{ fontFamily: 'monospace' }}>{p.code}</TableCell>
                <TableCell>{valueLine(p)}</TableCell>
                <TableCell><Chip size="small" color={chip.color} label={chip.label} /></TableCell>
                <TableCell align="right">{usedLine(p)}</TableCell>
                <TableCell>{p.expiresAt ? formatAt(p.expiresAt, zone) : 'never'}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {rows && rows.length === 0 ? <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>No promo codes yet.</Typography> : null}
      {picked ? <Box sx={{ mt: 2 }}><Detail id={picked} onChanged={load} /></Box> : null}
    </Box>
  );
}
