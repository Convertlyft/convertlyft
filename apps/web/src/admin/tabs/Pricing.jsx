import * as React from 'react';
import { Title } from 'react-admin';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import StepUpDialog from '../StepUpDialog';
import { adminFetch } from '../lib/api';
import {
  MODE_TEXT, ROW_FIELDS, cellEdit, impactRows, impactSummary, mapTargets, mrrLine, noticeLine, planName,
  pricingErrorText, publishBody, retentionLine, rowKey, rowName, switchLines, usd, versionChip, violationLine,
} from '../lib/pricing';
import { needsStepUp } from '../lib/step-up';
import { LoadFailed, Section, SimpleTable, ToneChip } from '../ops-parts';

// Tab 11, Pricing (admin module A4). Price book versions, a draft copied from
// a published one, the impact preview, and publish (tick + preview + TOTP
// step-up). Grandfather is preselected (Q7). PAID_PLANS_OPEN, the Stripe mode
// and the notice sign-off are shown, never set here. The reading of every
// answer is in ../lib/pricing.js and tested there.

const post = (body) => adminFetch('/api/admin/pricing', { method: 'POST', body });

function NoticeCard({ state, onSaved }) {
  const [days, setDays] = React.useState('');
  const [reason, setReason] = React.useState('');
  const [tick, setTick] = React.useState(false);
  const [error, setError] = React.useState(null);
  const save = async () => {
    setError(null);
    try {
      await post({ op: 'notice', days: Number(days), reason, confirm: tick });
      setDays('');
      setReason('');
      setTick(false);
      onSaved();
    } catch (e) {
      setError(pricingErrorText(e.code));
    }
  };
  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={0.5} sx={{ mb: 1.5 }}>
          {switchLines(state).map((line) => <Typography key={line} variant="body2">{line}</Typography>)}
          <Typography variant="body2">{retentionLine(state.retention)}</Typography>
          <Typography variant="body2">{noticeLine(state.notice_days)}</Typography>
        </Stack>
        <Stack sx={{ alignItems: { sm: 'center' } }} direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <TextField size="small" label="Notice period (days)" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} />
          <TextField size="small" label="Reason (audited)" value={reason} onChange={(e) => setReason(e.target.value)} sx={{ flex: 1 }} />
          <FormControlLabel control={<Checkbox checked={tick} onChange={(e) => setTick(e.target.checked)} />} label="Set it" />
          <Button variant="outlined" size="small" disabled={!days || !reason} onClick={save}>Save</Button>
        </Stack>
        {error ? <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert> : null}
      </CardContent>
    </Card>
  );
}

function RowsTable({ version, modes, onEdit }) {
  const draft = version.status === 'draft';
  const columns = [
    { key: 'name', label: 'Plan', render: (r) => `${rowName(r)}${r.legacy ? ' (legacy)' : ''}` },
    ...ROW_FIELDS.map(([field, label]) => ({
      key: field,
      label: `${label} · ${modes?.[field] === 'enforced' ? 'enforced' : 'display'}`,
      align: 'right',
      render: (r) => (draft
        ? <TextField size="small" variant="standard" defaultValue={r[field] ?? ''} sx={{ width: 90 }}
            onBlur={(e) => String(e.target.value) !== String(r[field] ?? '') && onEdit(cellEdit(r, field, e.target.value))} />
        : (field.startsWith('price') ? usd(r[field]) : (r[field] ?? '—'))),
    })),
  ];
  return <SimpleTable columns={columns} rows={version.plans} rowKey={rowKey} />;
}

function PublishPanel({ version, onDone }) {
  const [grandfather, setGrandfather] = React.useState(true);
  const [map, setMap] = React.useState({});
  const [impact, setImpact] = React.useState(null);
  const [tick, setTick] = React.useState(false);
  const [nonce, setNonce] = React.useState(null);
  const [stepUp, setStepUp] = React.useState(false);
  const [error, setError] = React.useState(null);
  const [result, setResult] = React.useState(null);
  const targets = mapTargets(version);
  const reset = () => {
    setImpact(null);
    setTick(false);
    setError(null);
  };
  const preview = async () => {
    reset();
    try {
      setImpact((await post({ op: 'preview', version: version.version, grandfather, tier_map: map })).impact);
    } catch (e) {
      setError(pricingErrorText(e.code));
    }
  };
  const run = async (n) => {
    try {
      setResult(await adminFetch('/api/admin/pricing/run', { method: 'POST', body: { nonce: n } }));
      setStepUp(false);
      onDone();
    } catch (e) {
      if (needsStepUp(e)) setStepUp(true);
      else setError(pricingErrorText(e.code));
    }
  };
  const publish = async () => {
    setError(null);
    try {
      const out = await post(publishBody({ version: version.version, grandfather, tierMap: map, hash: impact.hash, confirm: tick }));
      setNonce(out.nonce);
      await run(out.nonce);
    } catch (e) {
      setError(pricingErrorText(e.code));
    }
  };
  return (
    <Card variant="outlined" sx={{ mt: 2 }}>
      <CardContent>
        <Typography variant="subtitle1">Publish version {version.version}</Typography>
        <RadioGroup value={grandfather ? 'keep' : 'move'} onChange={(e) => { setGrandfather(e.target.value === 'keep'); reset(); }}>
          <FormControlLabel value="keep" control={<Radio size="small" />} label="Grandfather: existing accounts keep their price; new accounts start on this version" />
          <FormControlLabel value="move" control={<Radio size="small" />} label="Move existing accounts at their first renewal after the notice period" />
        </RadioGroup>
        {!grandfather ? (
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', my: 1 }}>
            {[...new Set(version.plans.map((r) => r.plan))].map((from) => (
              <TextField key={from} select size="small" label={`${planName(from)} moves to`} value={map[from] ?? from} sx={{ minWidth: 170 }}
                onChange={(e) => { setMap((m) => ({ ...m, [from]: e.target.value })); reset(); }}>
                {[...new Set([from, ...targets])].map((t) => <MenuItem key={t} value={t}>{planName(t)}</MenuItem>)}
              </TextField>
            ))}
          </Stack>
        ) : null}
        <Button size="small" variant="outlined" onClick={preview} sx={{ mt: 1 }}>Preview impact</Button>
        {impact ? (
          <Box sx={{ mt: 2 }}>
            <Typography variant="body2">{impactSummary(impact)}</Typography>
            <Typography variant="body2" sx={{ mb: 1 }}>{mrrLine(impact)}</Typography>
            <SimpleTable rows={impactRows(impact)} rowKey={(r) => r.key} empty="No existing account moves."
              columns={[
                { key: 'account', label: 'Account', mono: true }, { key: 'plan', label: 'Plan' }, { key: 'subscription', label: 'How' },
                { key: 'effective', label: 'Effective (UTC)' }, { key: 'now', label: 'Now' }, { key: 'next', label: 'Then' },
              ]} />
            <FormControlLabel control={<Checkbox checked={tick} onChange={(e) => setTick(e.target.checked)} />}
              label="I have read the impact above and want to publish it" />
            <Button variant="contained" size="small" disabled={!tick} onClick={publish}>Publish (asks for your authenticator)</Button>
          </Box>
        ) : null}
        {error ? <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert> : null}
        {result ? (
          <Alert severity="success" sx={{ mt: 1 }}>
            Version {result.version} published. {result.affected} account{result.affected === 1 ? '' : 's'} moving;
            {' '}{result.schedules.filter((x) => x.ok).length} Stripe schedule(s) made, {result.schedules.filter((x) => !x.ok).length} failed;
            {' '}{result.notices.held} notice(s) queued; the lifecycle email pass sends them.
          </Alert>
        ) : null}
        <StepUpDialog open={stepUp} action={`Publish price book version ${version.version}`}
          onCancel={() => setStepUp(false)} onDone={() => nonce && run(nonce)} />
      </CardContent>
    </Card>
  );
}

export default function Pricing() {
  const [state, setState] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const [selected, setSelected] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [label, setLabel] = React.useState('');
  const load = React.useCallback(async () => {
    try {
      const s = await adminFetch('/api/admin/pricing');
      setState(s);
      setSelected((cur) => cur ?? s.versions[0]?.version ?? null);
    } catch {
      setFailed(true);
    }
  }, []);
  React.useEffect(() => { load(); }, [load]);
  if (failed) return <LoadFailed what="price books" />;
  if (!state) return null;
  const version = state.versions.find((v) => v.version === selected) ?? state.versions[0];
  const draft = state.versions.find((v) => v.status === 'draft');
  const act = async (body) => {
    setError(null);
    try {
      const out = await post(body);
      if (out.version) setSelected(out.version);
      await load();
    } catch (e) {
      setError(pricingErrorText(e.code));
    }
  };
  const pins = Object.fromEntries((state.pins ?? []).map((p) => [p.version, p.accounts]));
  return (
    <Box sx={{ p: 2, maxWidth: 1700 }}>
      <Title title="Pricing" />
      <NoticeCard state={state} onSaved={load} />
      <Section title="Price book versions">
        <SimpleTable rows={state.versions} rowKey={(v) => v.version}
          columns={[
            { key: 'version', label: 'Version', render: (v) => <Button size="small" onClick={() => setSelected(v.version)}>v{v.version}</Button> },
            { key: 'label', label: 'Label' },
            { key: 'status', label: 'Status', render: (v) => <ToneChip {...versionChip(v)} /> },
            { key: 'effectiveAt', label: 'New accounts from (UTC)', render: (v) => v.effectiveAt?.slice(0, 10) ?? '—' },
            { key: 'creditMultiplier', label: 'Credits per $1 of vendor cost', align: 'right' },
            { key: 'pack', label: 'Pack', render: (v) => `${v.packCredits.toLocaleString('en-US')} credits · ${usd(v.packUsd)}` },
            { key: 'pins', label: 'Accounts pinned', align: 'right', render: (v) => pins[v.version] ?? 0 },
          ]} />
        {!draft ? (
          <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
            <TextField size="small" label="New draft label" value={label} onChange={(e) => setLabel(e.target.value)} />
            <Button size="small" variant="outlined" disabled={!label || version?.status !== 'published'}
              onClick={() => act({ op: 'draft_create', based_on: version.version, label, confirm: true })}>
              New draft from v{version?.version}
            </Button>
          </Stack>
        ) : null}
        {error ? <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert> : null}
      </Section>
      {version ? (
        <Section title={`Version ${version.version} — ${version.label}`}>
          <Typography variant="caption" color="text.secondary" component="p">{MODE_TEXT.enforced} {MODE_TEXT.display}</Typography>
          {violationLine(version, state.retention) ? <Alert severity="warning" sx={{ my: 1 }}>{violationLine(version, state.retention)}</Alert> : null}
          {version.status === 'draft' ? (
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ my: 1 }}>
              <TextField size="small" label={`Credits per $1 · ${state.field_modes?.credit_multiplier}`} defaultValue={version.creditMultiplier}
                onBlur={(e) => act({ op: 'draft_update', version: version.version, edit: { credit_multiplier: Number(e.target.value) } })} />
              <TextField size="small" label={`Pack $ · ${state.field_modes?.pack_usd}`} defaultValue={version.packUsd}
                onBlur={(e) => act({ op: 'draft_update', version: version.version, edit: { pack_usd: Number(e.target.value) } })} />
              <Button size="small" color="error" onClick={() => act({ op: 'draft_delete', version: version.version, confirm: true })}>Delete draft</Button>
            </Stack>
          ) : null}
          <RowsTable version={version} modes={state.field_modes}
            onEdit={(row) => act({ op: 'draft_update', version: version.version, edit: { plans: [row] } })} />
          {version.status === 'draft' ? <PublishPanel key={version.version} version={version} onDone={load} /> : null}
        </Section>
      ) : null}
      <Section title="Moves">
        <SimpleTable rows={state.moves} rowKey={(m) => m.id} empty="No account is moving."
          columns={[
            { key: 'account_id', label: 'Account', mono: true, render: (m) => m.account_id.slice(0, 8) },
            { key: 'kind', label: 'Kind' },
            { key: 'v', label: 'Version', render: (m) => `v${m.from_version} → v${m.to_version}` },
            { key: 'plan', label: 'Plan', render: (m) => `${planName(m.from_plan)} → ${planName(m.to_plan)}` },
            { key: 'effective_at', label: 'Effective (UTC)', render: (m) => m.effective_at.slice(0, 10) },
            { key: 'status', label: 'Status' },
            { key: 'stripe_schedule_id', label: 'Stripe schedule', mono: true },
          ]} />
      </Section>
    </Box>
  );
}
