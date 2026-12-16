import * as React from 'react';
import PropTypes from 'prop-types';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import { connectCall } from '../../internals/connect-call';
import { SEVERITIES } from '../../internals/severity';
import { visibleInterval } from '../../internals/visible-interval';
import { TELEGRAM_RELINK_LINE } from '../settings/TelegramRow';

const POLL_MS = 3000;

const Linked = ({ text }) => (
  <Typography variant="body2" sx={{ display: 'flex', gap: 0.75, alignItems: 'center', color: SEVERITIES.win.ink }}>
    <CheckCircleRoundedIcon aria-hidden sx={{ fontSize: 18 }} />
    {text}
  </Typography>
);
Linked.propTypes = { text: PropTypes.string };

/**
 * TELEGRAM, CONNECTED IN PLACE (the routes already exist: POST and GET
 * /connect/telegram/link). A chat that is already linked is ready at once. Otherwise
 * the owner gets a one-time link, presses Start in Telegram, and this waits for the
 * chat by itself. Email updates (its Telegram row) is the place to disconnect it. A chat linked before
 * 0338 recorded who linked it is not ready: it asks for a reconnect, which re-links the same
 * chat in place (the webhook upserts), so findings keep arriving meanwhile.
 */
export function TelegramWhere({ ws, capability, onLinked }) {
  const relink = Boolean(capability?.linked && capability?.needs_relink);
  const [state, setState] = React.useState({ linked: Boolean(capability?.linked) && !relink, url: null, code: null, line: null });

  // Told once, when the chat becomes linked — not on every render of the panel.
  const told = React.useRef(onLinked);
  told.current = onLinked;
  React.useEffect(() => {
    if (state.linked) told.current();
  }, [state.linked]);

  // Wait for the chat once a link exists, and stop the moment it is linked.
  React.useEffect(() => {
    if (state.linked || (!state.url && !state.code)) return undefined;
    // C2: paused while hidden — and read the moment the owner comes back from Telegram.
    return visibleInterval(async () => {
      const res = await connectCall(`/connect/telegram/link?ws=${ws}`);
      if (res.status === 200 && res.body?.linked && !res.body?.needs_relink) setState((s) => ({ ...s, linked: true }));
    }, POLL_MS);
  }, [ws, state.linked, state.url, state.code]);

  const mint = async () => {
    const res = await connectCall('/connect/telegram/link', { method: 'POST', body: { ws } });
    if (res.status !== 200 || !res.body) {
      setState((s) => ({ ...s, line: res.status === 403 ? 'Linking Telegram needs the right to use AI on this workspace, because a linked chat talks to the agent. Ask the workspace owner for it.' : res.body?.reason ?? 'We could not make a link just now. Try again in a moment.' }));
      return;
    }
    setState((s) => ({ ...s, url: res.body.url ?? null, code: res.body.code ?? null, line: null }));
  };

  if (state.linked) return <Linked text="The chat is linked." />;
  return (
    <Box>
      {state.url ? (
        <Button variant="contained" size="small" href={state.url} target="_blank" rel="noreferrer">
          Open Telegram
        </Button>
      ) : !state.code ? (
        <>
          {relink && (
            <Typography variant="body2" sx={{ mb: 1 }}>
              {TELEGRAM_RELINK_LINE}
            </Typography>
          )}
          <Button variant="contained" size="small" onClick={mint}>
            {relink ? 'Reconnect' : 'Get a Telegram link'}
          </Button>
        </>
      ) : null}
      {(state.url || state.code) && (
        <Typography variant="body2" sx={{ mt: 1 }}>
          {state.url
            ? 'Press Start in the chat that opens. The link works once and expires in a few minutes.'
            : `Send the bot this message: /start ${state.code}. It works once and expires in a few minutes.`}
        </Typography>
      )}
      {(state.url || state.code) && (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
          Waiting for the chat. This moves on by itself once it is linked.
        </Typography>
      )}
      {state.line && (
        <Typography variant="caption" sx={{ color: SEVERITIES.broken.ink, display: 'block', mt: 0.5 }}>
          {state.line}
        </Typography>
      )}
    </Box>
  );
}

TelegramWhere.propTypes = {
  capability: PropTypes.object,
  onLinked: PropTypes.func.isRequired,
  ws: PropTypes.string,
};

/**
 * SLACK: pick one channel from the ones the server can list
 * (GET /connect/destinations/slack/channels). Type to find it. Whatever stops the
 * list is said in the server's own words.
 */
export function SlackWhere({ ws, wsName, value, onPick }) {
  const [state, setState] = React.useState({ phase: 'loading', channels: [], reason: null });
  React.useEffect(() => {
    let live = true;
    connectCall(`/connect/destinations/slack/channels?ws=${ws}`).then((res) => {
      if (!live) return;
      const channels = res.status === 200 ? res.body?.channels ?? [] : [];
      setState({ phase: 'ready', channels, reason: channels.length ? null : res.body?.reason ?? 'We could not list your channels just now.' });
    });
    return () => {
      live = false;
    };
  }, [ws]);

  if (state.phase === 'loading') return <Typography variant="body2" sx={{ color: 'text.secondary' }}>Reading your channels…</Typography>;
  if (state.reason) return <Typography variant="body2" sx={{ color: 'text.secondary' }}>{state.reason}</Typography>;
  return (
    <Box>
      <Linked text={`Slack is connected for ${wsName || 'this site'}.`} />
      <Autocomplete
        options={state.channels}
        value={value}
        onChange={(_, channel) => onPick(channel)}
        getOptionLabel={(c) => `#${c.name}`}
        isOptionEqualToValue={(a, b) => a.id === b.id}
        renderInput={(params) => <TextField {...params} size="small" label="Channel" placeholder="Type to find a channel" />}
        sx={{ mt: 1.5, maxWidth: 480 }}
      />
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
        Archived channels are left out. A private channel shows here only after you add Convertlyft to it in Slack.
      </Typography>
    </Box>
  );
}

SlackWhere.propTypes = {
  onPick: PropTypes.func.isRequired,
  value: PropTypes.object,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
