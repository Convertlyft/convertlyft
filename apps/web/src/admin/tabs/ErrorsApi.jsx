import * as React from 'react';
import { Title } from 'react-admin';
import Box from '@mui/material/Box';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Paper from '@mui/material/Paper';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { auditSourceText, callSplit, errorKind, statusTone } from '../lib/ops';
import { formatAt } from '../lib/time';
import {
  LoadFailed, Section, SimpleTable, SourceNote, Tile, Tiles, ToneChip, UpdatedNote, WindowPicker, useDays, useTabData,
} from '../ops-parts';
import { useZone } from '../timezone';

// Tab 7, Errors & API (decisions §1.1, §9, §7 api_audit; UX ref §10: Vercel
// logs — left filter rail, level counts, monospace rows). Read only.

function Rail({ errors, kind, setKind, service, setService, text, setText, days, setDays }) {
  const pick = (cur, set, v) => set(cur === v ? '' : v);
  return (
    <Paper variant="outlined" sx={{ p: 1.5, width: { xs: '100%', md: 260 }, flexShrink: 0, alignSelf: 'flex-start' }}>
      <WindowPicker days={days} onChange={setDays} />
      <TextField size="small" label="Search message, type, frame" value={text} onChange={(e) => setText(e.target.value)} sx={{ mt: 1.5, width: '100%' }} />
      <Typography variant="overline" component="p" sx={{ mt: 1.5 }}>Level (fingerprints · occurrences)</Typography>
      <List dense disablePadding>
        {(errors?.levels ?? []).map((l) => {
          const k = errorKind(l.kind);
          return (
            <ListItemButton key={l.kind} selected={kind === l.kind} onClick={() => pick(kind, setKind, l.kind)}>
              <ListItemText primary={<ToneChip label={k.label} tone={k.tone} />} />
              <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>{`${l.fingerprints} · ${l.occurrences}`}</Typography>
            </ListItemButton>
          );
        })}
      </List>
      <Typography variant="overline" component="p" sx={{ mt: 1 }}>Service (fingerprints)</Typography>
      <List dense disablePadding>
        {(errors?.services ?? []).map((s) => (
          <ListItemButton key={s.service} selected={service === s.service} onClick={() => pick(service, setService, s.service)}>
            <ListItemText primary={s.service} slotProps={{ primary: { sx: { fontFamily: 'monospace', fontSize: 12 } } }} />
            <Typography variant="body2">{s.fingerprints}</Typography>
          </ListItemButton>
        ))}
      </List>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        Counts cover the whole window; the level and service you pick filter the rows.
      </Typography>
    </Paper>
  );
}

export default function ErrorsApi() {
  const { zone } = useZone();
  const [days, setDays] = useDays();
  const [kind, setKind] = React.useState('');
  const [service, setService] = React.useState('');
  const [text, setText] = React.useState('');
  const [debounced, setDebounced] = React.useState('');
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(text), 300);
    return () => clearTimeout(t);
  }, [text]);
  const { data, failed } = useTabData('/api/admin/errors', days, { kind, service, q: debounced });
  const errors = data?.errors;
  const api = data?.api;
  return (
    <Box sx={{ p: 2, maxWidth: 'calc(100vw - 16px)', boxSizing: 'border-box' }}>
      <Title title="Errors & API" />
      {failed ? <LoadFailed what="Errors & API" /> : null}
      <UpdatedNote at={data?.window?.to} />
      <Box sx={{ display: 'flex', gap: 2, flexDirection: { xs: 'column', md: 'row' }, mt: 1 }}>
        <Rail {...{ errors, kind, setKind, service, setService, text, setText, days, setDays }} />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h6" component="h2">Platform errors</Typography>
          <SourceNote window={data?.window} source="platform_errors (one row per fingerprint, last seen in the window)" />
          {errors?.firstRecorded ? (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
              {`Recorded since ${formatAt(errors.firstRecorded, zone)}. "Count" is every occurrence since first seen, not only this window.`}
            </Typography>
          ) : null}
          <SimpleTable
            rowKey={(r) => r.fingerprint}
            empty="No platform error was last seen in this window."
            columns={[
              { key: 'last_seen', label: `Last seen (${zone})`, mono: true, render: (r) => formatAt(r.last_seen, zone) },
              { key: 'kind', label: 'Level', render: (r) => { const k = errorKind(r.kind); return <ToneChip label={k.label} tone={k.tone} />; } },
              { key: 'service', label: 'Service', mono: true },
              { key: 'message', label: 'Error', mono: true, render: (r) => `${r.type}: ${r.message}${r.top_frame ? `  (${r.top_frame})` : ''}` },
              { key: 'first_seen', label: `First seen (${zone})`, mono: true, render: (r) => formatAt(r.first_seen, zone) },
              { key: 'count', label: 'Count', align: 'right', mono: true },
            ]}
            rows={errors?.rows}
          />

          <Section title="API calls">
            <SourceNote window={data?.window} source={auditSourceText(api?.sources)} />
            <Box sx={{ mt: 1 }}>
              <Tiles>
                <Tile label="Calls" value={api?.totals.calls} />
                <Tile label="Refused (4xx)" value={api?.totals.s4xx} />
                <Tile label="Failed (5xx)" value={api?.totals.s5xx} />
              </Tiles>
            </Box>
            <Typography variant="subtitle2" sx={{ mt: 2 }}>By UTC day</Typography>
            <SimpleTable
              rowKey={(r) => r.day}
              columns={[
                { key: 'day', label: 'UTC day', mono: true },
                { key: 'calls', label: 'Calls', align: 'right' },
                { key: 's4xx', label: '4xx', align: 'right' },
                { key: 's5xx', label: '5xx', align: 'right' },
                { key: 'source', label: 'Source', render: (r) => (r.source === 'rollup' ? api.sources.rollup : api.sources.raw) },
              ]}
              rows={api?.byDay}
            />
            <Typography variant="subtitle2" sx={{ mt: 2 }}>Top operations</Typography>
            <SimpleTable
              rowKey={(r) => `${r.surface} ${r.operation}`}
              columns={[
                { key: 'surface', label: 'Surface' },
                { key: 'operation', label: 'Operation', mono: true },
                { key: 'split', label: 'Calls', render: callSplit },
              ]}
              rows={api?.topOperations}
            />
            <Typography variant="subtitle2" sx={{ mt: 2 }}>Latest refused and failed calls (each call, newest 50)</Typography>
            <SimpleTable
              empty="No call answered 4xx or 5xx in this window."
              columns={[
                { key: 'at', label: `When (${zone})`, mono: true, render: (r) => formatAt(r.at, zone) },
                { key: 'status', label: 'Status', render: (r) => <ToneChip label={String(r.status)} tone={statusTone(r.status)} /> },
                { key: 'surface', label: 'Surface' },
                { key: 'operation', label: 'Operation', mono: true },
                { key: 'duration_ms', label: 'ms', align: 'right', mono: true },
                { key: 'credential', label: 'Credential', mono: true },
                { key: 'client_id', label: 'Client', mono: true },
                { key: 'workspace_id', label: 'Workspace', mono: true },
              ]}
              rows={api?.recentFailures}
            />
          </Section>
        </Box>
      </Box>
    </Box>
  );
}
