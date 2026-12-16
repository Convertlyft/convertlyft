import * as React from 'react';
import { Title } from 'react-admin';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { countsLine, deliveryLabel, headline, jobStateChip, loadAlerts, saveThreshold, thresholdText, windowLabel } from '../lib/alerts';
import { formatAt, updatedLabel } from '../lib/time';
import { useZone } from '../timezone';

// Tab 12, Alerts (admin module A8; decisions doc §1.1, §8): the rules and what
// triggers them, the owner's thresholds, open incidents, recent fires, and the
// job registry with each job's last run. The ops bot's chat is set in the
// deployment's env and is not shown or editable here (R21).

function Section({ title, children }) {
  return (
    <Card variant="outlined" sx={{ mb: 2 }}>
      <CardContent>
        <Typography variant="h6" component="h2" sx={{ mb: 1 }}>{title}</Typography>
        {children}
      </CardContent>
    </Card>
  );
}

function Rows({ head, rows }) {
  return (
    <Table size="small">
      <TableHead><TableRow>{head.map((h) => <TableCell key={h}>{h}</TableCell>)}</TableRow></TableHead>
      <TableBody>{rows}</TableBody>
    </Table>
  );
}

function Threshold({ t, onSaved }) {
  const [value, setValue] = React.useState(t.value ?? '');
  const [error, setError] = React.useState(null);
  const save = (v) => saveThreshold(t.key, v).then((data) => { setError(null); onSaved(data); }).catch((e) => setError(e.code ?? 'failed'));
  return (
    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
      <Typography sx={{ minWidth: 260 }}>{t.label}: <strong>{thresholdText(t)}</strong></Typography>
      <TextField size="small" label={t.unit} value={value} onChange={(e) => setValue(e.target.value)} slotProps={{ htmlInput: { inputMode: 'decimal' } }} />
      <Button variant="outlined" size="small" onClick={() => save(value)} disabled={value === ''}>Save</Button>
      <Button color="inherit" size="small" onClick={() => { setValue(''); save(null); }} disabled={t.value === null}>Clear</Button>
      {error ? <Alert severity="error">{error === 'bad_value' ? 'Enter a positive amount with at most 2 decimals.' : 'Not saved.'}</Alert> : null}
    </Box>
  );
}

// CVL-379: P1 act now, P2 today, P3 this week (RULE_PRIORITY in packages/db/src/ops-alerts.ts).
const PRIORITY_COLOR = { P1: 'error', P2: 'warning', P3: 'default' };

export default function Alerts() {
  const { zone } = useZone();
  const [data, setData] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    loadAlerts().then(setData).catch(() => setFailed(true));
  }, []);
  if (failed) return <Box sx={{ p: 2 }}><Title title="Alerts" /><Alert severity="error">Alerts did not load. Nothing is shown.</Alert></Box>;
  if (!data) return <Box sx={{ p: 2 }}><Title title="Alerts" /></Box>;
  const at = (v) => (v ? formatAt(v, zone) : '—');
  return (
    <Box sx={{ p: 2 }}>
      <Title title="Alerts" />
      {data.opsBot.connected
        ? <Alert severity="success" sx={{ mb: 2 }}>Ops bot connected. Its chat is set in the deployment, not here.</Alert>
        : <Alert severity="warning" sx={{ mb: 2 }}>Ops bot not connected. Alerts are recorded below but not sent. It connects when OPS_TELEGRAM_BOT_TOKEN and OPS_TELEGRAM_CHAT_ID are set in Vercel production.</Alert>}
      {data.cvaHook?.connected
        ? <Alert severity="success" sx={{ mb: 2 }}>Each page also opens a task on the Kaneo CVA board (CVL Alerts), and its Telegram message links to it.</Alert>
        : <Alert severity="info" sx={{ mb: 2 }}>CVA tasks are off: pages go to Telegram only. They turn on when CVL_ALERTS_HOOK_URL and CVL_ALERTS_HOOK_SECRET are set in Vercel production.</Alert>}

      <Section title="Thresholds">
        {data.thresholds.map((t) => <Threshold key={t.key} t={t} onSaved={setData} />)}
      </Section>

      <Section title={`Open incidents (${data.incidents.length})`}>
        <Rows head={[`Opened (${zone})`, 'Rule', 'Key', 'Escalated']} rows={data.incidents.map((i) => (
          <TableRow key={i.id}><TableCell>{at(i.opened_at)}</TableCell><TableCell>{i.rule}</TableCell>
            <TableCell sx={{ fontFamily: 'monospace' }}>{i.dedup_key}</TableCell><TableCell>{at(i.escalated_at)}</TableCell></TableRow>
        ))} />
      </Section>

      <Section title="Recent fires">
        <Rows head={[`When (${zone})`, 'Rule', 'Kind', 'Delivery', 'Message']} rows={data.fires.map((f) => (
          <TableRow key={f.id}><TableCell>{at(f.at)}</TableCell><TableCell>{f.rule}</TableCell><TableCell>{f.kind}</TableCell>
            <TableCell>{deliveryLabel(f.delivery)}</TableCell><TableCell title={f.message}>{headline(f.message)}</TableCell></TableRow>
        ))} />
      </Section>

      <Section title={`Job registry — ${countsLine(data.counts)}`}>
        <Rows head={['Job', 'Host', 'Schedule (UTC)', 'Alert after', `Last run (${zone})`, 'Last ok', 'State']} rows={data.registry.map((r) => {
          const chip = jobStateChip(r.state);
          return (
            <TableRow key={r.job}><TableCell>{r.job}</TableCell><TableCell>{r.host}</TableCell>
              <TableCell sx={{ fontFamily: 'monospace' }}>{r.cadence}</TableCell><TableCell>{windowLabel(r.windowMinutes)}</TableCell>
              <TableCell>{at(r.lastRunAt)}</TableCell><TableCell>{at(r.lastOkAt)}</TableCell>
              <TableCell><Chip size="small" label={chip.label} color={chip.color} /></TableCell></TableRow>
          );
        })} />
      </Section>

      <Section title="Rules">
        <Rows head={['Rule', 'Priority', 'Kind', 'When it fires']} rows={data.rules.map((r) => (
          <TableRow key={r.id}><TableCell>{r.name}</TableCell><TableCell><Chip size="small" label={r.priority} color={PRIORITY_COLOR[r.priority] ?? 'default'} /></TableCell>
            <TableCell>{r.kind}</TableCell><TableCell>{r.trigger}</TableCell></TableRow>
        ))} />
        {data.hooks.refundDispute === 'live' ? null : (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            Refund and dispute alerts start once the money proposals table (admin slice A5) is live.
          </Typography>
        )}
      </Section>

      <Typography variant="caption" color="text.secondary">{updatedLabel(data.at, zone)}</Typography>
    </Box>
  );
}
