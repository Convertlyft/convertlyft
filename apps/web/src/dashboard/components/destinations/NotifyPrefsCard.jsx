import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Checkbox from '@mui/material/Checkbox';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { PREF_ROWS, channelState } from '../../internals/notifications-logic';

/**
 * #7 — "What to send where" (app touch-ups 2026-10-11; tracker flows #7, the Intercom grid). The
 * person's own switches for this site: which finished jobs reach them by email or Telegram, beside
 * the bell. NOT A SECOND SYSTEM: email and Telegram mean this site's places above, through the same
 * transports and the same log ("What was sent"). In-app is always on. A channel with no place, or a
 * place switched off, shows a disabled box — the footer says what to do instead.
 */
const CHANNELS = [
  { key: 'email', label: 'Email' },
  { key: 'telegram', label: 'Telegram' },
];
// Owner 2026-10-14, "the tick boxes are not aligned": every tick column is the same fixed width,
// centred under its centred heading, and every box the same 44px target, so ticks line up.
const CHANNEL_COL = '76px';
const BOX_SX = { minWidth: 44, minHeight: 44 };
// "Add an email place first →" -> "add an email place first", for a disabled box's label.
const reasonPhrase = (why) => why.replace(/\s*→$/, '').replace(/\.$/, '').replace(/^./, (ch) => ch.toLowerCase());

export function NotifyPrefsView({ prefs, data, state, onToggle, onConnect, onRetry }) {
  const status = Object.fromEntries(CHANNELS.map((c) => [c.key, channelState(data, c.key)]));
  return (
    <Card variant="outlined" sx={{ p: 2 }} component="section" aria-labelledby="notify-prefs-title">
      <Typography id="notify-prefs-title" component="h2" variant="subtitle1" sx={{ fontWeight: 600 }}>What to send where</Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
        Your own switches for this site. When a long job you started finishes — or stops — it shows in the bell; tick a box to have it sent to this site&apos;s email or Telegram place too. Jobs nobody pressed for (a schedule) reach you only where you tick them.
      </Typography>
      {state === 'loading' ? <Skeleton variant="rounded" height={180} /> : null}
      {state === 'error' ? (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography variant="body2">Couldn&apos;t load your switches.</Typography>
          <Button size="small" onClick={onRetry}>Retry</Button>
        </Stack>
      ) : null}
      {state === 'ready' && prefs ? (
        <Box
          component="table"
          sx={{
            width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse',
            '& td, & th': { py: 0.5, px: 1, borderBottom: '1px solid', borderColor: 'divider', textAlign: 'left', fontSize: 14 },
            '& [data-col="channel"]': { textAlign: 'center', px: 0.5 },
          }}
        >
          <colgroup>
            <col />
            {['in_app', ...CHANNELS.map((c) => c.key)].map((k) => <col key={k} style={{ width: CHANNEL_COL }} />)}
          </colgroup>
          <thead>
            <tr>
              <Box component="th" scope="col" sx={{ fontWeight: 600 }}>When</Box>
              <Box component="th" scope="col" data-col="channel" sx={{ fontWeight: 600 }}>In the app</Box>
              {CHANNELS.map((c) => <Box component="th" scope="col" data-col="channel" key={c.key} sx={{ fontWeight: 600 }}>{c.label}</Box>)}
            </tr>
          </thead>
          <tbody>
            {PREF_ROWS.map((row) => (
              <tr key={row.event}>
                <Box component="th" scope="row" sx={{ fontWeight: 400 }}>{row.label}</Box>
                <td data-col="channel"><Checkbox checked disabled size="small" sx={BOX_SX} slotProps={{ input: { 'aria-label': `${row.label} in the app: always shown in the app` } }} /></td>
                {CHANNELS.map((c) => (
                  <td key={c.key} data-col="channel">
                    {status[c.key].ready ? (
                      <Checkbox
                        size="small"
                        checked={Boolean(prefs[row.event]?.[c.key])}
                        onChange={(e) => onToggle(row.event, c.key, e.target.checked)}
                        slotProps={{ input: { 'aria-label': `${row.label} by ${c.label}` } }}
                        sx={BOX_SX}
                      />
                    ) : (
                      // No place (or switched off): a disabled, unticked box keeps the grid regular and
                      // says why; the footer below still carries the link that fixes it.
                      <Checkbox
                        size="small"
                        checked={false}
                        disabled
                        slotProps={{ input: { 'aria-label': `${row.label} by ${c.label}: ${reasonPhrase(status[c.key].why)}` } }}
                        sx={{ ...BOX_SX, bgcolor: 'action.disabledBackground' }}
                      />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </Box>
      ) : null}
      {state === 'ready' ? (
        <Stack spacing={0.5} sx={{ mt: 1 }}>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>In the app: Always shown in the app.</Typography>
          {CHANNELS.filter((c) => !status[c.key].ready).map((c) => (
            /^(Connect|Add)/.test(status[c.key].why)
              ? <Link key={c.key} component="button" type="button" variant="caption" onClick={() => onConnect(c.key)} sx={{ alignSelf: 'flex-start' }}>{status[c.key].why}</Link>
              : <Typography key={c.key} variant="caption" sx={{ color: 'text.secondary' }}>{c.label}: {status[c.key].why}</Typography>
          ))}
        </Stack>
      ) : null}
    </Card>
  );
}

NotifyPrefsView.propTypes = {
  prefs: PropTypes.object,
  data: PropTypes.object,
  state: PropTypes.oneOf(['loading', 'ready', 'error']).isRequired,
  onToggle: PropTypes.func.isRequired,
  onConnect: PropTypes.func.isRequired,
  onRetry: PropTypes.func,
};

// C26: each site's last preferences, kept for this page's life, so a revisit paints them at once.
const lastPrefs = new Map();

export default function NotifyPrefsCard({ ws, data, onConnect }) {
  // Held with the site they belong to: a site switch never paints (or keeps) another site's preferences.
  const [held, setHeld] = React.useState(() => ({ ws, prefs: lastPrefs.get(ws) ?? null }));
  const prefs = held.ws === ws ? held.prefs : (lastPrefs.get(ws) ?? null);
  const setPrefs = React.useCallback((next) => setHeld((h) => {
    const value = typeof next === 'function' ? next(h.ws === ws ? h.prefs : (lastPrefs.get(ws) ?? null)) : next;
    if (value) lastPrefs.set(ws, value);
    return { ws, prefs: value };
  }), [ws]);
  const [state, setState] = React.useState(() => (lastPrefs.has(ws) ? 'ready' : 'loading'));
  const load = React.useCallback(async () => {
    if (!lastPrefs.has(ws)) setState('loading');
    const res = await connectCall(`/connect/notifications/prefs?ws=${ws}`);
    if (res.status === 200 && res.body?.prefs) { setPrefs(res.body.prefs); setState('ready'); } else setState('error');
  }, [ws]);
  React.useEffect(() => { load(); }, [load]);

  const toggle = async (event, channel, enabled) => {
    setPrefs((p) => ({ ...p, [event]: { ...p[event], [channel]: enabled } }));
    const res = await connectCall('/connect/notifications/prefs', { method: 'POST', body: { ws, event, channel, enabled } });
    if (res.status === 200 && res.body?.prefs) setPrefs(res.body.prefs);
    else setPrefs((p) => ({ ...p, [event]: { ...p[event], [channel]: !enabled } }));
  };
  // Never "ready" without preferences (a site switch, before its read lands).
  const shown = prefs || state === 'error' ? state : 'loading';
  return <NotifyPrefsView prefs={prefs} data={data} state={shown} onToggle={toggle} onConnect={onConnect} onRetry={load} />;
}

NotifyPrefsCard.propTypes = { ws: PropTypes.string.isRequired, data: PropTypes.object, onConnect: PropTypes.func.isRequired };
