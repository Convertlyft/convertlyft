import * as React from 'react';
import { Title } from 'react-admin';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import { adminFetch } from '../lib/api';
import { controlErrorText, crawlRerunnable } from '../lib/controls';
import { formatAt } from '../lib/time';
import { useZone } from '../timezone';

// Tab 8, Jobs & crawls (admin module A7; decisions §1.1 tab 8, §1.2 re-run).
// The newest 100 of each: scheduled-job markers, paid runs per site and day,
// and crawls. A failed spider crawl can be re-run, free to the customer: the
// charge it makes when it finishes is refunded by a linked promo row
// ("Re-run by Convertlyft"). Operator runs and scheduled jobs run on Railway,
// Vercel cron and pg_cron and have no start path from here; the tab says so.

function Section({ title, note, head, rows }) {
  return (
    <Stack spacing={1}>
      <Typography variant="subtitle1">{title}</Typography>
      {note ? <Typography variant="body2" color="text.secondary">{note}</Typography> : null}
      <Table size="small">
        <TableHead><TableRow>{head.map((h) => <TableCell key={h}>{h}</TableCell>)}</TableRow></TableHead>
        <TableBody>{rows}</TableBody>
      </Table>
    </Stack>
  );
}

export default function Jobs() {
  const { zone } = useZone();
  const [data, setData] = React.useState(null);
  const [msg, setMsg] = React.useState(null);
  const load = React.useCallback(() => {
    adminFetch('/api/admin/jobs').then(setData).catch((e) => setMsg({ ok: false, text: controlErrorText(e.code) }));
  }, []);
  React.useEffect(load, [load]);
  const at = (v) => (v ? formatAt(v, zone) : '—');
  const rerun = async (id) => {
    try {
      await adminFetch('/api/admin/jobs', { method: 'POST', body: { action: 'rerun', run_id: id } });
      setMsg({ ok: true, text: 'Re-run started. It is refunded as "Re-run by Convertlyft" when it finishes.' });
      load();
    } catch (e) {
      setMsg({ ok: false, text: controlErrorText(e.code) });
    }
  };
  return (
    <Card sx={{ mt: 2 }}>
      <Title title="Jobs & crawls" />
      <CardContent>
        <Stack spacing={3}>
          {msg ? <Alert severity={msg.ok ? 'success' : 'error'} onClose={() => setMsg(null)}>{msg.text}</Alert> : null}
          {data && data.registry === null
            ? <Typography variant="body2" color="text.secondary">Job registry: not set up yet (it arrives with the Alerts slice).</Typography>
            : null}
          <Section
            title="Crawls (seo_audit_runs)"
            head={['Started', 'Workspace', 'Status', 'Provider', 'Re-run refund (credits)', '']}
            rows={(data?.crawls ?? []).map((c) => (
              <TableRow key={c.id}>
                <TableCell>{at(c.started_at)}</TableCell>
                <TableCell>{c.workspace ?? c.workspace_id}</TableCell>
                <TableCell>{c.status}</TableCell>
                <TableCell>{c.provider}</TableCell>
                <TableCell>{c.rerun_of_link ? (c.refunded_at ? String(c.refunded_credits) : 'when it finishes') : '—'}</TableCell>
                <TableCell>{crawlRerunnable(c) ? <Button size="small" onClick={() => rerun(c.id)}>Re-run (free)</Button> : null}</TableCell>
              </TableRow>
            ))}
          />
          <Section
            title="Paid runs (operator_runs)"
            note="Run by the Railway rank job, which takes a failed run back itself on its day; a past day is re-run from its command line, not from here."
            head={['Created', 'Workspace', 'Type', 'Day', 'Status', 'Attempt', 'Error']}
            rows={(data?.operatorRuns ?? []).map((r) => (
              <TableRow key={r.id}>
                <TableCell>{at(r.created_at)}</TableCell>
                <TableCell>{r.workspace ?? r.workspace_id}</TableCell>
                <TableCell>{r.run_type}</TableCell>
                <TableCell>{String(r.run_date).slice(0, 10)}</TableCell>
                <TableCell>{r.status}</TableCell>
                <TableCell>{r.attempt}</TableCell>
                <TableCell>{r.error ?? ''}</TableCell>
              </TableRow>
            ))}
          />
          <Section
            title="Scheduled jobs (job_runs)"
            note="Markers written by jobs on Railway, Vercel cron and pg_cron. Read only."
            head={['Ran', 'Job', 'Outcome', 'Detail']}
            rows={(data?.jobRuns ?? []).map((j) => (
              <TableRow key={j.id}>
                <TableCell>{at(j.ran_at)}</TableCell>
                <TableCell>{j.job}</TableCell>
                <TableCell>{j.outcome}</TableCell>
                <TableCell>{j.detail ?? ''}</TableCell>
              </TableRow>
            ))}
          />
        </Stack>
      </CardContent>
    </Card>
  );
}
