import * as React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { adminFetch } from '../lib/api';
import { usd } from '../lib/ops';
import { dayTotals, feedbackLine, laneSummary, ms, pct, reconcileNote, stepLine, turnId } from '../lib/ask-runner';
import { Section, SimpleTable, SourceNote, Tile, Tiles, ToneChip } from '../ops-parts';

// CVL-652 (Ask S8): the turn runner on the Ask tab. Overview, Routing, the recent turns (never the question) and One
// answer (one turn's full research trail, admin only per G6/G7, no member identity). Every figure comes from 0551's
// readers: cost and tokens from vendor_calls only, the steps' own cost beside OpenRouter's as the daily check (R3-31).

const SOURCE = 'ask_steps and vendor_calls (0551 readers; cost from vendor_calls only)';

export default function AskRunner({ runner }) {
  const lanes = laneSummary(runner?.byDay);
  const days = dayTotals(runner?.byDay);
  const check = reconcileNote(runner?.reconcile);
  const routing = runner?.routing;
  const [open, setOpen] = React.useState('');
  const total = lanes.reduce((n, l) => n + l.turns, 0);
  const cost = lanes.reduce((n, l) => n + l.costUsd, 0);
  const done = lanes.reduce((n, l) => n + l.done, 0);
  return (
    <>
      <Section title="Turn runner: overview">
        <SourceNote window={runner?.window} source={SOURCE} />
        {runner?.capped ? <Typography variant="caption" color="text.secondary">The runner block reads the last 90 days at most.</Typography> : null}
        <Box sx={{ mt: 1 }}>
          <Tiles>
            <Tile label="Runner turns" value={runner ? total : undefined} />
            <Tile label="Cost" value={runner ? usd(cost) : undefined} />
            <Tile label="Cost per answer" value={runner ? (done > 0 ? usd(cost / done) : 'none yet') : undefined} />
          </Tiles>
        </Box>
        <Typography variant="subtitle2" sx={{ mt: 2 }}>By lane</Typography>
        <SimpleTable
          rowKey={(r) => r.lane}
          empty="No runner turn in this window."
          columns={[
            { key: 'lane', label: 'Lane', mono: true },
            { key: 'turns', label: 'Turns', align: 'right' },
            { key: 'cost', label: 'Cost', align: 'right', render: (r) => usd(r.costUsd) },
            { key: 'per', label: 'Per answer', align: 'right', render: (r) => (r.costPerAnswerUsd === null ? 'none yet' : usd(r.costPerAnswerUsd)) },
            { key: 'empty', label: 'Ended empty', align: 'right', render: (r) => pct(r.emptyRate) },
            { key: 'failed', label: 'Failed', align: 'right', render: (r) => pct(r.failedRate) },
            { key: 'up', label: 'Stepped up', align: 'right', render: (r) => pct(r.steppedUpRate) },
            { key: 'tokens', label: 'Tokens in / out (cached)', align: 'right', render: (r) => `${r.tokens.input} / ${r.tokens.output} (${r.tokens.cachedInput})` },
            { key: 'unpriced', label: 'Calls with no cost reported', align: 'right' },
          ]}
          rows={lanes}
        />
        <Typography variant="subtitle2" sx={{ mt: 2 }}>By UTC day and lane</Typography>
        <SimpleTable
          rowKey={(r) => `${r.day} ${r.lane}`}
          empty="No runner turn in this window."
          columns={[
            { key: 'day', label: 'UTC day', mono: true },
            { key: 'lane', label: 'Lane', mono: true },
            { key: 'turns', label: 'Turns', align: 'right' },
            { key: 'p50', label: 'Typical time', align: 'right', render: (r) => ms(r.p50Ms) },
            { key: 'p95', label: 'Slowest 5%', align: 'right', render: (r) => ms(r.p95Ms) },
            { key: 'cost', label: 'Cost', align: 'right', render: (r) => usd(r.cost.vendorUsd + r.cost.estimatedUsd) },
          ]}
          rows={runner?.byDay}
        />
        <Typography variant="subtitle2" sx={{ mt: 2 }}>Daily check: OpenRouter in vendor_calls against the steps’ own cost</Typography>
        <Box sx={{ my: 1 }}><ToneChip label={check.tone === 'error' ? 'Differs' : check.tone === 'success' ? 'Matches' : 'Nothing to check'} tone={check.tone} /> <Typography variant="caption">{check.text}</Typography></Box>
        <SimpleTable
          rowKey={(r) => r.day}
          columns={[
            { key: 'day', label: 'UTC day', mono: true },
            { key: 'or', label: 'OpenRouter (vendor_calls)', align: 'right', render: (r) => usd(r.openrouterUsd) },
            { key: 'trail', label: 'Recorded by the steps', align: 'right', render: (r) => usd(r.trailUsd) },
            { key: 'turns', label: 'Turns that day', align: 'right', render: (r) => days.find((d) => d.day === r.day)?.turns ?? 0 },
          ]}
          rows={runner?.reconcile?.byDay}
        />
      </Section>

      <Section title="Turn runner: routing">
        <SourceNote window={runner?.window} source={SOURCE} />
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, mt: 1 }}>
          <Box>
            <Typography variant="subtitle2">Lane used, against the router’s pick</Typography>
            <SimpleTable rowKey={(r) => `${r.lane} ${r.picked} ${r.live}`} empty="No runner turn in this window."
              columns={[{ key: 'lane', label: 'Lane used', mono: true }, { key: 'picked', label: 'Router picked', mono: true, render: (r) => r.picked ?? 'no router' },
                { key: 'live', label: 'Mode', render: (r) => (r.picked ? (r.live ? 'live' : 'shadow') : 'off') }, { key: 'turns', label: 'Turns', align: 'right' }]}
              rows={routing?.lanes} />
          </Box>
          <Box>
            <Typography variant="subtitle2">How it was picked</Typography>
            <SimpleTable rowKey={(r) => `${r.by} ${r.why}`} empty="No runner turn in this window."
              columns={[{ key: 'by', label: 'By', mono: true }, { key: 'why', label: 'Why (a fallback)', render: (r) => r.why ?? '' }, { key: 'turns', label: 'Turns', align: 'right' }]}
              rows={routing?.router} />
            <Typography variant="caption" color="text.secondary">
              Router: {routing?.picks?.calls ?? 0} calls, {routing?.picks?.unpriced ?? 0} with no cost reported; confidence typical {routing?.picks?.confidence_p50 ?? 'none yet'}, lowest {routing?.picks?.confidence_min ?? 'none yet'}.
            </Typography>
          </Box>
          <Box>
            <Typography variant="subtitle2">Step-ups</Typography>
            <SimpleTable rowKey={(r) => `${r.from} ${r.to}`} empty="No step went a lane up."
              columns={[{ key: 'from', label: 'From', mono: true }, { key: 'to', label: 'To', mono: true }, { key: 'steps', label: 'Steps', align: 'right' }]}
              rows={routing?.step_ups} />
          </Box>
          <Box>
            <Typography variant="subtitle2">Backup-model runs (G5: the kill test’s backup run)</Typography>
            <SimpleTable rowKey={(r) => `${r.lane} ${r.model}`} empty="No step ran on a backup model."
              columns={[{ key: 'lane', label: 'Lane', mono: true }, { key: 'model', label: 'Model', mono: true }, { key: 'steps', label: 'Steps', align: 'right' }]}
              rows={routing?.backups} />
          </Box>
          <Box>
            <Typography variant="subtitle2">Skills loaded</Typography>
            <SimpleTable rowKey={(r) => `${r.skill} ${r.by}`} empty="No skill loaded."
              columns={[{ key: 'skill', label: 'Skill', mono: true }, { key: 'by', label: 'Chosen by', mono: true }, { key: 'turns', label: 'Turns', align: 'right' }]}
              rows={routing?.skills} />
          </Box>
        </Box>
      </Section>

      <Section title="Turn runner: recent turns and one answer">
        <SourceNote window={runner?.window} source={`${SOURCE}; Helpful / Not helpful from each member's own press (0571); never the question`} />
        <SimpleTable
          rowKey={(r) => r.id}
          empty="No runner turn in this window."
          columns={[
            { key: 'id', label: 'Turn', mono: true },
            { key: 'at', label: 'Started (UTC)', mono: true, render: (r) => (r.at ? r.at.slice(0, 19).replace('T', ' ') : '') },
            { key: 'lane', label: 'Lane', mono: true },
            { key: 'state', label: 'State', render: (r) => (r.error ? `${r.state} (${r.error})` : r.state) },
            { key: 'steps', label: 'Steps', align: 'right' },
            { key: 'cost', label: 'Cost', align: 'right', render: (r) => (r.costUsd === null ? 'none recorded' : usd(r.costUsd)) },
            { key: 'feedback', label: 'Helpful / Not helpful', align: 'right', render: (r) => feedbackLine(r) },
            { key: 'open', label: '', render: (r) => <Button size="small" onClick={() => setOpen(r.id)}>Open</Button> },
          ]}
          rows={runner?.turns}
        />
        <OneAnswer value={open} onChange={setOpen} />
      </Section>
    </>
  );
}

/** One turn's full research trail, read on demand from GET /api/admin/ask-turn (the one admin guard). */
export function OneAnswer({ value, onChange, fetchImpl }) {
  const [state, setState] = React.useState({ trail: null, error: null, loading: false });
  const id = turnId(value);
  React.useEffect(() => {
    if (!id) return undefined;
    let live = true;
    setState({ trail: null, error: null, loading: true });
    adminFetch(`/api/admin/ask-turn?turn=${id}`, fetchImpl ? { fetchImpl } : undefined)
      .then((trail) => live && setState({ trail, error: null, loading: false }))
      .catch((e) => live && setState({ trail: null, error: e?.status === 404 ? 'No runner turn with that id.' : 'The trail could not be read.', loading: false }));
    return () => { live = false; };
  }, [id, fetchImpl]);
  const steps = (state.trail?.steps ?? []).map(stepLine);
  return (
    <Box sx={{ mt: 2 }}>
      <Typography variant="subtitle2">One answer</Typography>
      <TextField size="small" label="Turn id" value={value} onChange={(e) => onChange(e.target.value)} sx={{ minWidth: 360, my: 1 }}
        error={value !== '' && !id} helperText={value !== '' && !id ? 'A turn id is a uuid.' : ' '} />
      {state.loading ? <Typography variant="caption">Reading the trail…</Typography> : null}
      {state.error ? <Typography variant="caption" color="error">{state.error}</Typography> : null}
      {state.trail ? (
        <>
          <Typography variant="caption" color="text.secondary">
            Workspace {state.trail.turn.workspace_id} · {state.trail.turn.run_state}{state.trail.turn.run_error ? ` (${state.trail.turn.run_error})` : ''} · {steps.length} steps · {state.trail.calls.length} metered calls
          </Typography>
          <SimpleTable
            rowKey={(r) => r.stepNo}
            empty="This turn ran no step yet."
            columns={[
              { key: 'stepNo', label: 'Step', align: 'right' },
              { key: 'kind', label: 'Kind', mono: true },
              { key: 'outcome', label: 'Outcome', mono: true },
              { key: 'lane', label: 'Lane', mono: true, render: (r) => r.lane ?? '' },
              { key: 'model', label: 'Model', mono: true, render: (r) => (r.model ? `${r.model}${r.backup ? ' (backup)' : ''}` : '') },
              { key: 'label', label: 'Owner saw', render: (r) => r.label ?? '' },
              { key: 'tokens', label: 'Tokens', render: (r) => r.tokens ?? '' },
              { key: 'cost', label: 'Cost (trail)', align: 'right', render: (r) => (r.costUsd === null ? '' : usd(r.costUsd)) },
              { key: 'ms', label: 'Time', align: 'right', render: (r) => ms(r.ms) },
            ]}
            rows={steps}
          />
          <Typography variant="subtitle2" sx={{ mt: 2 }}>Metered calls (vendor_calls)</Typography>
          <SimpleTable
            rowKey={(r) => `${r.created_at} ${r.vendor} ${r.model_requested}`}
            empty="No call was metered for this turn."
            columns={[
              { key: 'vendor', label: 'Vendor', mono: true },
              { key: 'model', label: 'Model', mono: true, render: (r) => r.model ?? r.model_requested ?? '' },
              { key: 'status', label: 'Status', mono: true },
              { key: 'tokens', label: 'Tokens in / out', align: 'right', render: (r) => `${r.input_tokens ?? '?'} / ${r.output_tokens ?? '?'}` },
              { key: 'cost', label: 'Cost', align: 'right', render: (r) => (r.cost_usd === null ? 'not reported' : `${usd(r.cost_usd)}${r.cost_source === 'estimated' ? ' (estimated)' : ''}`) },
            ]}
            rows={state.trail.calls}
          />
          <Typography variant="subtitle2" sx={{ mt: 2 }}>The research trail, as stored</Typography>
          <Box component="pre" sx={{ fontSize: 12, overflowX: 'auto', maxHeight: 480, bgcolor: 'action.hover', p: 1 }}>{JSON.stringify(state.trail.steps, null, 2)}</Box>
        </>
      ) : null}
    </Box>
  );
}
