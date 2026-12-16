import * as React from 'react';
import { Title } from 'react-admin';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import TextInput from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { LoadFailed, Section, useAdminGet } from '../ReportParts';
import { adminFetch } from '../lib/api';
import StepUpDialog from '../StepUpDialog';
import { costLine, decisionText, money } from '../lib/reporting';
import { needsStepUp } from '../lib/step-up';
import { formatAt } from '../lib/time';
import { useZone } from '../timezone';

// Tab 5, Revenue & costs (decisions doc §1.1, §5, §6.3; R13, R22). Per workspace and
// per lane for one UTC month. Revenue: "Paid plans not open / sandbox" until a live
// payment exists — never $0. Fixed costs: owner-entered, "Not entered" when empty.
// Refund and dispute proposals: Confirm or Dismiss with a reason (audited).

function Row({ children }) {
  return <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>{children}</Typography>;
}

function useAction(onDone) {
  const [error, setError] = React.useState(null);
  const run = async (body) => {
    setError(null);
    try {
      await adminFetch('/api/admin/revenue', { method: 'POST', body });
      onDone();
      return true;
    } catch (e) {
      setError(e.code === 'bad_input' ? 'check the fields' : e.code ?? 'failed');
      return false;
    }
  };
  return { error, run };
}

function FixedCostForm({ onDone }) {
  const blank = { vendor: '', description: '', amount: '', currency: 'USD', cadence: 'month', effectiveFrom: '' };
  const [f, setF] = React.useState(blank);
  const { error, run } = useAction(onDone);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center', mt: 1 }}>
      <TextInput size="small" label="Vendor" value={f.vendor} onChange={set('vendor')} />
      <TextInput size="small" label="What for" value={f.description} onChange={set('description')} />
      <TextInput size="small" label="Amount" value={f.amount} onChange={set('amount')} sx={{ width: 110 }} />
      <TextInput size="small" label="Currency" value={f.currency} onChange={set('currency')} sx={{ width: 90 }} />
      <TextInput size="small" select label="Every" value={f.cadence} onChange={set('cadence')} sx={{ width: 120 }}>
        <MenuItem value="month">month</MenuItem><MenuItem value="year">year</MenuItem><MenuItem value="one_off">one-off</MenuItem>
      </TextInput>
      <TextInput size="small" type="date" label="From" InputLabelProps={{ shrink: true }} value={f.effectiveFrom} onChange={set('effectiveFrom')} />
      <Button variant="outlined" onClick={async () => { if (await run({ action: 'fixed_cost.add', ...f })) setF(blank); }}>Add</Button>
      {error ? <Typography color="error">{`Not saved (${error}).`}</Typography> : null}
    </Box>
  );
}

function OpenedOnForm({ value, onDone }) {
  const [date, setDate] = React.useState(value ?? '');
  const { error, run } = useAction(onDone);
  return (
    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mt: 1 }}>
      <TextInput size="small" type="date" label="Paid plans opened on" InputLabelProps={{ shrink: true }} value={date} onChange={(e) => setDate(e.target.value)} />
      <Button variant="outlined" onClick={() => run({ action: 'paid_plans_opened_on', date })}>Save</Button>
      {error ? <Typography color="error">{`Not saved (${error}).`}</Typography> : null}
    </Box>
  );
}

function Proposal({ p, zone, onDone }) {
  const [reason, setReason] = React.useState('');
  const [credits, setCredits] = React.useState('');
  const [held, setHeld] = React.useState(null);
  const [stepUp, setStepUp] = React.useState(false);
  const [error, setError] = React.useState(null);
  const { error: dismissError, run } = useAction(onDone);
  const pre = p.prefill ?? {};
  const post = async (body) => {
    setError(null);
    try {
      return await adminFetch('/api/admin/revenue', { method: 'POST', body });
    } catch (e) {
      if (needsStepUp(e)) setStepUp(true);
      else setError(e.code ?? 'failed');
      return null;
    }
  };
  // Preview first (a dry run of the A2 clawback, nothing posted), then Confirm after a fresh TOTP.
  const preview = async () => setHeld(await post({ action: 'proposal.preview', id: p.id, reason, credits: credits || undefined }));
  const confirm = async () => {
    const done = await post({ action: 'proposal.confirm', nonce: held.nonce });
    if (done) { setHeld(null); onDone(); }
  };
  return (
    <Box sx={{ borderTop: 1, borderColor: 'divider', py: 1 }}>
      <Row>{`${formatAt(p.created_at, zone)} · ${p.event_type} · ${p.label ?? 'unmatched account'} · proposal: ${p.kind} · ${p.status}`}</Row>
      <Row>
        {pre.matched_payment
          ? `${money(pre.amount_back_cents, pre.currency)} back of a ${pre.payment_kind} payment of ${money(pre.payment_total_cents, pre.currency)}; it granted ${pre.credits_granted} credits. Proposed clawback: ${pre.clawback_credits} credits${pre.downgrade_to ? `, downgrade to ${pre.downgrade_to}` : ''}.`
          : `${money(pre.amount_cents, pre.currency)}; no payment of ours matched, so there is nothing to prefill.`}
      </Row>
      {p.status === 'open' ? (
        <>
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mt: 1, flexWrap: 'wrap' }}>
            <TextInput size="small" label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
            {p.kind === 'review' ? null : (
              <TextInput size="small" label="Credits (blank = proposed)" value={credits} onChange={(e) => setCredits(e.target.value.replace(/\D/g, ''))} sx={{ width: 190 }} />
            )}
            <Button variant="outlined" disabled={!reason.trim()} onClick={preview}>Preview</Button>
            <Button color="inherit" disabled={!reason.trim()} onClick={() => run({ action: 'proposal.dismiss', id: p.id, reason })}>Dismiss</Button>
            {error || dismissError ? <Typography color="error">{`Not saved (${error ?? dismissError}).`}</Typography> : null}
          </Box>
          {held ? (
            <Box sx={{ mt: 1 }}>
              <Row>{held.preview ? `Dry run: balance ${held.preview.before} → ${held.preview.after} credits.` : 'No credits would move.'}</Row>
              {held.planChange ? <Row>{held.planChange}</Row> : null}
              <Button variant="contained" size="small" onClick={confirm}>Confirm</Button>
            </Box>
          ) : null}
          <StepUpDialog open={stepUp} action="Confirm this refund or dispute decision" onCancel={() => setStepUp(false)}
            onDone={() => { setStepUp(false); confirm(); }} />
        </>
      ) : (
        <Row>{`${p.decision_reason ?? ''}${decisionText(p.decision_result)}`}</Row>
      )}
    </Box>
  );
}

export default function Revenue() {
  const { zone } = useZone();
  const [month, setMonth] = React.useState(new Date().toISOString().slice(0, 7));
  const { data: d, failed, reload } = useAdminGet(`/api/admin/revenue?month=${month}`);
  return (
    <Box sx={{ p: 2 }}>
      <Title title="Revenue & costs" />
      <TextInput size="small" type="month" label="UTC month" InputLabelProps={{ shrink: true }} value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} sx={{ mb: 2 }} />
      {failed ? <LoadFailed what="Revenue and costs" /> : null}
      {d ? (
        <>
          <Section title="Revenue">
            {d.revenue ? (
              <>
                {d.revenue.byLane.map((r) => <Row key={`${r.lane}-${r.currency}`}>{`${r.lane}: ${money(r.cents, r.currency)} (${r.payments} payments)`}</Row>)}
                {d.revenue.byWorkspace.map((r) => <Row key={`${r.id}-${r.currency}`}>{`${r.label ?? r.id}: ${money(r.cents, r.currency)}`}</Row>)}
                <Typography variant="caption" color="text.secondary">{`${d.window} · ${d.revenue.source}`}</Typography>
              </>
            ) : (
              <Alert severity="info">{`${d.revenueText}. ${d.sandboxPayments} sandbox payments on file, never counted as revenue.`}</Alert>
            )}
            <Row>{`Paid plans: ${d.paidPlansOpen ? 'open' : 'not open'} (code switch). Opened on: ${d.paidPlansOpenedOn ?? 'not entered'}.`}</Row>
            <OpenedOnForm value={d.paidPlansOpenedOn} onDone={reload} />
          </Section>
          <Section title="Vendor cost">
            {d.costs.byLane.length === 0 ? <Row>No vendor cost recorded this month.</Row> : d.costs.byLane.map((c) => <Row key={`${c.lane}-${c.origin}`}>{costLine(c)}</Row>)}
            <Box sx={{ mt: 1 }}>{d.costs.byWorkspace.map((c) => <Row key={c.id}>{costLine({ ...c, lane: c.label ?? c.id })}</Row>)}</Box>
            <Row>{d.costs.perCallSince ? `Per-call records since ${formatAt(d.costs.perCallSince, zone)}; earlier days come from the cost columns.` : 'No per-call records yet; figures come from the cost columns.'}</Row>
            <Typography variant="caption" color="text.secondary">{`${d.window} · ${d.costs.source}`}</Typography>
          </Section>
          <Section title="Fixed costs">
            {d.fixedCosts.state === 'not_entered' ? <Row>Not entered.</Row> : d.fixedCosts.rows.map((r) => (
              <Row key={r.id}>{`${r.vendor}${r.description ? ` (${r.description})` : ''}: ${r.currency} ${r.amount} per ${r.cadence} from ${r.effective_from}${r.effective_to ? ` to ${r.effective_to}` : ''}`}</Row>
            ))}
            <FixedCostForm onDone={reload} />
          </Section>
          <Section title="Refunds and disputes">
            {d.proposals.length === 0 ? <Row>None recorded.</Row> : d.proposals.map((p) => <Proposal key={p.id} p={p} zone={zone} onDone={reload} />)}
          </Section>
        </>
      ) : null}
    </Box>
  );
}
