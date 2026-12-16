import * as React from 'react';
import PropTypes from 'prop-types';
import Grid from '@mui/material/Grid';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { useLiveJson } from '../../internals/useLiveJson';
import { HEAT_CHANNELS, aroundMarker } from '../../internals/heat-click';
import ClickMap from './ClickMap';

/**
 * F7 (SPEED-SCALE-BUILD): two click maps side by side, each with its own device, dates and segment
 * (new or returning visitors, country, channel: CVL-642), or the two weeks before and after one of the site's change
 * markers. Both sides read the click rollup; nothing here is computed in the browser.
 */
function Side({ ws, path, label, value, onChange }) {
  const set = (patch) => onChange({ ...value, ...patch });
  return (
    <Stack spacing={1}>
      <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>{label}</Typography>
      <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1, alignItems: 'center' }}>
        <ToggleButtonGroup size="small" exclusive value={value.device} onChange={(_, v) => v && set({ device: v })} aria-label={`${label}: device`}>
          <ToggleButton value="mobile">Phone</ToggleButton>
          <ToggleButton value="desktop">Computer</ToggleButton>
        </ToggleButtonGroup>
        <TextField size="small" type="date" label="From" value={value.from} onChange={(e) => e.target.value && set({ from: e.target.value })} slotProps={{ inputLabel: { shrink: true } }} />
        <TextField size="small" type="date" label="To" value={value.to} onChange={(e) => e.target.value && set({ to: e.target.value })} slotProps={{ inputLabel: { shrink: true } }} />
        <TextField size="small" select label="Visitors" value={value.visitor ?? ''} onChange={(e) => set({ visitor: e.target.value || null })} sx={{ minWidth: 130 }}>
          <MenuItem value="">Everyone</MenuItem>
          <MenuItem value="new">New</MenuItem>
          <MenuItem value="returning">Returning</MenuItem>
        </TextField>
        <TextField size="small" label="Country" placeholder="AE" value={value.country ?? ''} sx={{ width: 96 }}
          onChange={(e) => { const v = e.target.value.toUpperCase().slice(0, 2); set({ country: /^[A-Z]{2}$/.test(v) ? v : null }); }} />
        <TextField size="small" select label="Channel" value={value.channel ?? ''} onChange={(e) => set({ channel: e.target.value || null })} sx={{ minWidth: 170 }}>
          <MenuItem value="">All channels</MenuItem>
          {HEAT_CHANNELS.map((c) => <MenuItem key={c.value} value={c.value}>{c.label}</MenuItem>)}
        </TextField>
      </Stack>
      <ClickMap ws={ws} path={path} device={value.device} from={value.from} to={value.to} compact
        segment={{ visitor: value.visitor ?? undefined, country: value.country ?? undefined, channel: value.channel ?? undefined }} />
    </Stack>
  );
}
Side.propTypes = { ws: PropTypes.string, path: PropTypes.string, label: PropTypes.string, value: PropTypes.object, onChange: PropTypes.func };

export default function HeatCompare({ ws, path, device, from, to }) {
  const { data } = useLiveJson(`/heat-markers?ws=${ws}`);
  const markers = data?.markers ?? [];
  const [left, setLeft] = React.useState({ device, from, to });
  const [right, setRight] = React.useState({ device: device === 'mobile' ? 'desktop' : 'mobile', from, to });
  const [marker, setMarker] = React.useState('');
  // Before and after a change: the same device on both sides, two weeks either side of its day.
  const pickMarker = (at) => {
    setMarker(at);
    if (!at) return;
    const around = aroundMarker(at);
    setLeft((l) => ({ ...l, ...around.before }));
    setRight((r) => ({ ...r, device: left.device, ...around.after }));
  };
  return (
    <Stack spacing={1.5} sx={{ mt: 2 }} component="section" aria-label="Compare side by side">
      {markers.length > 0 ? (
        <TextField size="small" select label="Before and after a change" value={marker} onChange={(e) => pickMarker(e.target.value)} sx={{ maxWidth: 420 }}>
          <MenuItem value="">Pick a change</MenuItem>
          {markers.map((m) => <MenuItem key={`${m.at}|${m.note}`} value={m.at}>{`${m.at} · ${m.note || (m.source === 'release' ? 'a release' : 'a change you marked')}`}</MenuItem>)}
        </TextField>
      ) : null}
      <Grid container spacing={2} columns={12}>
        <Grid size={{ xs: 12, md: 6 }}><Side ws={ws} path={path} label={marker ? 'Before' : 'Left'} value={left} onChange={setLeft} /></Grid>
        <Grid size={{ xs: 12, md: 6 }}><Side ws={ws} path={path} label={marker ? 'After' : 'Right'} value={right} onChange={setRight} /></Grid>
      </Grid>
    </Stack>
  );
}
HeatCompare.propTypes = { ws: PropTypes.string, path: PropTypes.string, device: PropTypes.string, from: PropTypes.string, to: PropTypes.string };
