import * as React from 'react';
import { Title } from 'react-admin';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import MenuItem from '@mui/material/MenuItem';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { errorLine, groupState, answerText, loadCalibration, queueLine, saveLabel } from '../lib/calibration';
import { formatAt, updatedLabel } from '../lib/time';
import { useZone } from '../timezone';

// The Calibration tab (CVL-388 S12b): the weekly review of the Do-line calibration loop. Each group's floor
// (live: owners read the worded line; else the playbook line, and why), and the claims the two checkers
// could not settle, disputes first. A label here is used by the next weekly run; it changes nothing an
// owner sees until then.

function LabelPicker({ row, labels, onSave }) {
  return (
    <TextField select size="small" value="" onChange={(e) => onSave(row.id, e.target.value)}
      sx={{ minWidth: 140 }} slotProps={{ select: { displayEmpty: true }, htmlInput: { 'aria-label': `Label for: ${row.claim}` } }}>
      <MenuItem value="" disabled>Pick label</MenuItem>
      {labels.map((l) => <MenuItem key={l} value={l}>{l}</MenuItem>)}
    </TextField>
  );
}

export default function Calibration() {
  const { zone } = useZone();
  const [data, setData] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const [saveError, setSaveError] = React.useState(null);
  React.useEffect(() => {
    loadCalibration().then((d) => { setFailed(false); setData(d); }).catch(() => setFailed(true));
  }, []);
  const save = (id, label) => saveLabel(id, label)
    .then((d) => { setSaveError(null); setData(d); })
    .catch((e) => setSaveError(e.code ?? 'failed'));
  if (failed) return <Box sx={{ p: 2 }}><Title title="Calibration" /><Alert severity="error">The calibration review did not load. Nothing is shown.</Alert></Box>;
  if (!data) return <Box sx={{ p: 2 }}><Title title="Calibration" /></Box>;
  return (
    <Box sx={{ p: 2 }}>
      <Title title="Calibration" />
      <Typography variant="h6" component="h2" sx={{ mb: 1 }}>Groups: what owners read</Typography>
      {data.groups.length === 0 ? <Typography variant="body2" sx={{ mb: 2 }}>No group calibrated yet. Every owner reads the playbook line.</Typography> : (
        <Table size="small" sx={{ mb: 3 }}>
          <TableHead><TableRow>
            {['Claim kind', 'Language', 'Site type', 'Error rate', 'Confirmed by a person', 'Owners read', `Calibrated (${zone})`].map((h) => <TableCell key={h}>{h}</TableCell>)}
          </TableRow></TableHead>
          <TableBody>{data.groups.map((g) => {
            const s = groupState(g);
            return (
              <TableRow key={`${g.kind}|${g.language}|${g.siteType}`}>
                <TableCell>{g.kind}</TableCell>
                <TableCell>{g.language}</TableCell>
                <TableCell>{g.siteType}</TableCell>
                <TableCell>{errorLine(g)}</TableCell>
                <TableCell>{g.humanConfirmed}</TableCell>
                <TableCell><Chip size="small" label={s.label} color={s.color} /></TableCell>
                <TableCell title={`Check ${g.versions.check} · ${g.versions.wordModel} · ${g.versions.prompt} · ${g.versions.playbook} · ${g.versions.facts}`}>{formatAt(g.calibratedAt, zone)}</TableCell>
              </TableRow>
            );
          })}</TableBody>
        </Table>
      )}
      <Typography variant="h6" component="h2" sx={{ mb: 1 }}>Waiting for you — {queueLine(data.counts)}</Typography>
      {saveError ? <Alert severity="error" sx={{ mb: 2 }}>Not saved ({saveError}).</Alert> : null}
      {data.queue.length === 0 ? <Typography variant="body2">Nothing to label.</Typography> : (
        <Table size="small">
          <TableHead><TableRow>
            {['Workspace', 'Claim', 'Kind', 'Our check', 'Second checker', 'Code check', 'Why here', 'Your label'].map((h) => <TableCell key={h}>{h}</TableCell>)}
          </TableRow></TableHead>
          <TableBody>{data.queue.map((r) => (
            <TableRow key={r.id}>
              <TableCell>{r.workspaceName ?? '—'}</TableCell>
              <TableCell title={JSON.stringify(r.facts)}>{r.claim}</TableCell>
              <TableCell>{r.kind}</TableCell>
              <TableCell>{answerText(r)}</TableCell>
              <TableCell>{r.checkerLabel ?? '—'}</TableCell>
              <TableCell>{r.codeLabel ?? 'cannot read it'}</TableCell>
              <TableCell>
                <Chip size="small" label={r.disputed ? 'Checkers disagree' : 'Spot check'} color={r.disputed ? 'warning' : 'default'} />
                {/* CVL-945: an older version's row feeds no floor until its versions come back */}
                {r.oldVersion ? <Chip size="small" variant="outlined" label="Older version" title="Checked under versions no floor uses now" sx={{ ml: 0.5 }} /> : null}
              </TableCell>
              <TableCell><LabelPicker row={r} labels={data.labels} onSave={save} /></TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      )}
      <Typography variant="caption" color="text.secondary">{updatedLabel(data.at, zone)}</Typography>
    </Box>
  );
}
