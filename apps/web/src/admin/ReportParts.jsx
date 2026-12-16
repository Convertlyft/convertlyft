import * as React from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import FormControlLabel from '@mui/material/FormControlLabel';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { adminFetch } from './lib/api';
import { figure, toneColor } from './lib/reporting';

// Small pieces the A5 tabs share: a figure card that always prints its window and
// source, the include/exclude-internal switch, and a GET hook that reports failure
// instead of drawing zeros.

export function useAdminGet(path) {
  const [state, setState] = React.useState({ data: null, failed: false, loading: true });
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    adminFetch(path)
      .then((data) => live && setState({ data, failed: false, loading: false }))
      .catch(() => live && setState({ data: null, failed: true, loading: false }));
    return () => { live = false; };
  }, [path, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}

export function LoadFailed({ what }) {
  return <Alert severity="error" sx={{ mb: 2 }}>{`${what} did not load. No figure is shown.`}</Alert>;
}

/** A figure card: label, value, and "window · source" underneath, always. */
export function FigureCard({ label, fig, format, tone = 'neutral', line }) {
  const f = figure(fig, format);
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="body2" color="text.secondary">{label}</Typography>
        <Typography variant="h5" component="p" sx={{ fontVariantNumeric: 'tabular-nums', color: toneColor(tone) }}>{f.text}</Typography>
        {line ? <Typography variant="body2" sx={{ color: toneColor(tone) }}>{line}</Typography> : null}
        <Typography variant="caption" color="text.secondary">{f.caption}</Typography>
      </CardContent>
    </Card>
  );
}

export function Grid({ children, min = 220 }) {
  return <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, mb: 3 }}>{children}</Box>;
}

export function Section({ title, children }) {
  return (
    <Box sx={{ mb: 3 }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1 }}>{title}</Typography>
      {children}
    </Box>
  );
}

/** Q2: raw totals by default; the switch leaves internal accounts out. */
export function InternalSwitch({ value, onChange }) {
  return (
    <FormControlLabel
      control={<Switch checked={value === 'exclude'} onChange={(e) => onChange(e.target.checked ? 'exclude' : 'include')} />}
      label={value === 'exclude' ? 'Internal accounts left out' : 'All accounts (internal included)'}
    />
  );
}
