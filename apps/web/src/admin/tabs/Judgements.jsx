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
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { BRIEF_KIND_WORDS, confidenceText, countsLine, loadJudgements, saveTruth, verdict } from '../lib/judgements';
import { formatAt, updatedLabel } from '../lib/time';
import { useZone } from '../timezone';

// The Judgements tab (bug-hardening R5): the estimated error owners, and the owner's true owner
// for each. Setting truth grades the estimate only; the customer's issue owner is not changed.
// CVL-626 B3: Briefs — the estimated answers about SEO content briefs, graded the same way; the brief is not changed.

function TruthPicker({ row, labels, onSave, placeholder = 'Pick owner' }) {
  return (
    <TextField select size="small" value={row.truth ?? ''} onChange={(e) => onSave(row.id, e.target.value)}
      sx={{ minWidth: 120 }} slotProps={{ select: { displayEmpty: true } }}>
      <MenuItem value="" disabled>{placeholder}</MenuItem>
      {labels.map((l) => <MenuItem key={l} value={l}>{l}</MenuItem>)}
    </TextField>
  );
}

/** CVL-626 B3: the estimated answers about briefs; the true answer is one of that question's two. */
function BriefRows({ data, zone, onSave }) {
  return (
    <>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Grading an answer changes no brief. Nothing acts on these estimates until a kind is proven at 95%. Showing up to {data.rows.length} of {data.counts.total}.
      </Typography>
      <Table size="small">
        <TableHead><TableRow>
          {[`Asked (${zone})`, 'Workspace', 'Search', 'About', 'Sentence or page', 'Estimate', 'Confidence', 'True answer', 'Result'].map((h) => <TableCell key={h}>{h}</TableCell>)}
        </TableRow></TableHead>
        <TableBody>{data.rows.map((r) => {
          const v = verdict(r);
          return (
            <TableRow key={r.id}>
              <TableCell>{r.askedAt ? formatAt(r.askedAt, zone) : '—'}</TableCell>
              <TableCell>{r.workspaceName ?? r.workspaceId}</TableCell>
              <TableCell>{r.keyword}</TableCell>
              <TableCell>{BRIEF_KIND_WORDS[r.kind] ?? r.kind}</TableCell>
              <TableCell sx={{ maxWidth: 360, wordBreak: 'break-word' }}>{r.item}</TableCell>
              <TableCell>{r.predicted}</TableCell>
              <TableCell>{confidenceText(r.confidence)}</TableCell>
              <TableCell><TruthPicker row={r} labels={data.labels[r.kind] ?? []} onSave={onSave} placeholder="Pick answer" /></TableCell>
              <TableCell><Chip size="small" label={v.label} color={v.color} /></TableCell>
            </TableRow>
          );
        })}</TableBody>
      </Table>
    </>
  );
}

export default function Judgements() {
  const { zone } = useZone();
  const [view, setView] = React.useState('unjudged');
  const [scope, setScope] = React.useState('errors');
  const [data, setData] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const [saveError, setSaveError] = React.useState(null);
  React.useEffect(() => {
    setData(null);
    loadJudgements(view, { scope }).then((d) => { setFailed(false); setData(d); }).catch(() => setFailed(true));
  }, [view, scope]);
  const save = (id, truth) => saveTruth(id, truth, { view, scope })
    .then((d) => { setSaveError(null); setData(d); })
    .catch((e) => setSaveError(e.code ?? 'failed'));
  if (failed) return <Box sx={{ p: 2 }}><Title title="Judgements" /><Alert severity="error">Judgements did not load. Nothing is shown.</Alert></Box>;
  if (!data) return <Box sx={{ p: 2 }}><Title title="Judgements" /></Box>;
  return (
    <Box sx={{ p: 2 }}>
      <Title title="Judgements" />
      <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap', mb: 2 }}>
        <ToggleButtonGroup size="small" exclusive value={scope} onChange={(_, v) => v && setScope(v)}>
          <ToggleButton value="errors">Error owners</ToggleButton>
          <ToggleButton value="briefs">Briefs</ToggleButton>
        </ToggleButtonGroup>
        <Typography variant="h6" component="h2">{scope === 'briefs' ? 'Estimated brief answers' : 'Estimated error owners'} — {countsLine(data.counts)}</Typography>
        <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, v) => v && setView(v)}>
          <ToggleButton value="unjudged">Not judged first</ToggleButton>
          <ToggleButton value="all">All, newest first</ToggleButton>
        </ToggleButtonGroup>
      </Box>
      {saveError ? <Alert severity="error" sx={{ mb: 2 }}>Not saved ({saveError}).</Alert> : null}
      {scope === 'briefs' ? <BriefRows data={data} zone={zone} onSave={save} /> : <>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Setting the true owner grades the estimate only. The customer's issue keeps its owner. Showing up to {data.rows.length} of {data.counts.total}.
      </Typography>
      <Table size="small">
        <TableHead><TableRow>
          {[`Estimated (${zone})`, 'Workspace', 'Issue', 'Estimate', 'Confidence', 'Why', 'True owner', 'Result'].map((h) => <TableCell key={h}>{h}</TableCell>)}
        </TableRow></TableHead>
        <TableBody>{data.rows.map((r) => {
          const v = verdict(r);
          return (
            <TableRow key={r.id}>
              <TableCell>{r.predictedAt ? formatAt(r.predictedAt, zone) : '—'}</TableCell>
              <TableCell>{r.workspaceName ?? r.workspaceId}</TableCell>
              <TableCell title={r.fingerprint}>{r.title ?? r.fingerprint}</TableCell>
              {/* CVL-846 S42: graded blind; the server sends the estimate only once the truth is set. */}
              <TableCell>{r.predicted ?? 'Hidden until graded'}</TableCell>
              <TableCell>{confidenceText(r.confidence)}</TableCell>
              <TableCell>{r.reason ?? '—'}</TableCell>
              <TableCell><TruthPicker row={r} labels={data.labels} onSave={save} /></TableCell>
              <TableCell><Chip size="small" label={v.label} color={v.color} /></TableCell>
            </TableRow>
          );
        })}</TableBody>
      </Table>
      </>}
      <Typography variant="caption" color="text.secondary">{updatedLabel(data.at, zone)}</Typography>
    </Box>
  );
}
