import * as React from 'react';
import { AppBar, Layout as RaLayout, TitlePortal } from 'react-admin';
import Alert from '@mui/material/Alert';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { loadAlerts, staleBanner } from './lib/alerts';
import { clockLabel, zoneOptions } from './lib/time';
import { useZone } from './timezone';

// The admin shell: react-admin's layout with a UTC clock and the timezone
// filter in the app bar. The clock always shows UTC; the filter changes how
// every timestamp on the screens below is shown.

function UtcClock() {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums', mr: 2 }} aria-label="Current time, UTC">
      {clockLabel(now, 'UTC')}
    </Typography>
  );
}

function ZoneFilter() {
  const { zone, setZone } = useZone();
  const options = React.useMemo(() => zoneOptions(), []);
  return (
    <Autocomplete
      size="small"
      disableClearable
      options={options}
      value={zone}
      onChange={(_e, value) => setZone(value)}
      sx={{ width: 220, mr: 1, '& .MuiInputBase-root': { bgcolor: 'background.paper' } }}
      renderInput={(params) => <TextField {...params} label="Show times in" />}
    />
  );
}

function AdminAppBar() {
  return (
    <AppBar>
      <TitlePortal />
      <Box sx={{ display: 'flex', alignItems: 'center' }}>
        <UtcClock />
        <ZoneFilter />
      </Box>
    </AppBar>
  );
}

// CVL-388 S0: a red line over every page while a job has no good run inside its window.
function JobBanner() {
  const [text, setText] = React.useState(null);
  React.useEffect(() => {
    let live = true;
    const read = () => loadAlerts().then((b) => live && setText(staleBanner(b?.registry))).catch(() => {});
    read();
    const t = setInterval(read, 5 * 60 * 1000);
    return () => { live = false; clearInterval(t); };
  }, []);
  return text ? <Alert severity="error" variant="filled" sx={{ mb: 1, borderRadius: 0 }}>{text}</Alert> : null;
}

export default function Layout({ children }) {
  return <RaLayout appBar={AdminAppBar}><JobBanner />{children}</RaLayout>;
}
