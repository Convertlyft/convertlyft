import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { askEnabled } from '../../internals/askSwitch';
import { longDate } from '../../internals/settingsPage';
import { SettingsRow, SettingsSection } from './SettingsRow';

// Settings › Alerts → Telegram (CVL-388 S23, the owner's home for alert settings; it was Settings → This site → Telegram chat). The Telegram CARD is gone (redesign, app
// audit 2026-09-30): on every workspace it said "The Telegram bot is not set up
// on this deployment yet" and offered nothing. The row is drawn only where the
// bot IS set up — so it says "Connected {day}" with Disconnect, or offers
// Connect while Destinations still sends people here to link a chat.
//
// The link is a one-time code minted HERE, behind the workspace role check —
// clicking it in Telegram binds that chat to this workspace. The trust decision
// happens on this signed-in page, never inside Telegram alone.

/** The row's sentence. With Ask switched off (askSwitch.js) the chat takes no questions. */
export function telegramHelp() {
  return askEnabled()
    ? 'Urgent alerts for this site go to this chat too, at most twice a day. You can also talk to this site’s agent from it: the same answers, citations and daily ceiling as the chat here.'
    : 'Urgent alerts for this site go to this chat too, at most twice a day. To-dos you send to Telegram from Send data arrive here as well.';
}

/** A chat linked before 0338 recorded who linked it. Shared with Send data (ChatWhere.jsx). */
export const TELEGRAM_RELINK_LINE = 'Reconnect this chat. It was linked before we recorded who linked it.';

/**
 * The linked half of the row. A legacy link still receives, so "Connected" was true and
 * hid the one step it needs: reconnecting the same chat records its linker in place
 * (the webhook upserts), with no disconnect and no gap in alerts.
 */
export function TelegramLinked({ linkedAt, needsRelink, onReconnect, onDisconnect }) {
  if (needsRelink) {
    return (
      <Stack sx={{ gap: 1, alignItems: 'flex-start' }}>
        <Typography variant="body2">{TELEGRAM_RELINK_LINE}</Typography>
        <Button size="small" variant="outlined" onClick={onReconnect}>
          Reconnect
        </Button>
      </Stack>
    );
  }
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
      <Typography variant="body2">{linkedAt ? `Connected ${longDate(linkedAt)}` : 'Connected'}</Typography>
      <Button size="small" color="error" onClick={onDisconnect}>
        Disconnect
      </Button>
    </Stack>
  );
}

TelegramLinked.propTypes = {
  linkedAt: PropTypes.string,
  needsRelink: PropTypes.bool,
  onDisconnect: PropTypes.func.isRequired,
  onReconnect: PropTypes.func.isRequired,
};

export default function TelegramRow({ ws }) {
  const [state, setState] = React.useState({ configured: false, linked: false, needsRelink: false, linkedAt: null, url: null, line: null });

  React.useEffect(() => {
    let live = true;
    connectCall(`/connect/telegram/link?ws=${ws}`).then((res) => {
      if (!live || res.status !== 200 || !res.body) return;
      setState((s) => ({
        ...s,
        configured: Boolean(res.body.configured),
        linked: Boolean(res.body.linked),
        needsRelink: Boolean(res.body.needs_relink),
        linkedAt: res.body.linked_at ?? null,
      }));
    });
    return () => {
      live = false;
    };
  }, [ws]);

  const mint = async () => {
    const res = await connectCall('/connect/telegram/link', { method: 'POST', body: { ws } });
    if (res.status !== 200 || !res.body) {
      setState((s) => ({ ...s, line: res.status === 403 ? 'Linking Telegram needs the right to use AI on this workspace, because a linked chat talks to the agent. Ask the workspace owner for it.' : res.body?.reason ?? "That didn't go through. Try again in a moment." }));
      return;
    }
    setState((s) => ({
      ...s,
      url: res.body.url,
      line: res.body.url
        ? 'Open the link in Telegram and press Start. It works once and expires in a few minutes.'
        : `Send the bot this message: /start ${res.body.code} — the link expires in a few minutes.`,
    }));
  };

  const disconnect = async () => {
    const res = await connectCall('/connect/telegram/link', { method: 'POST', body: { ws, action: 'disconnect' } });
    if (res.status !== 200) {
      setState((s) => ({ ...s, line: res.body?.reason ?? "That didn't go through. The chat is still connected. Try again in a moment." }));
      return;
    }
    setState((s) => ({ ...s, linked: false, needsRelink: false, linkedAt: null, url: null, line: 'Disconnected.' }));
  };

  // Nothing to say where the bot is not set up: no row at all.
  if (!state.configured) return null;

  return (
    <SettingsSection id="alerts-telegram" title="Urgent alerts on Telegram">
    <SettingsRow id="settings-telegram" label="Telegram chat" help={telegramHelp()}>
      {state.linked && !(state.needsRelink && state.url) ? (
        <TelegramLinked linkedAt={state.linkedAt} needsRelink={state.needsRelink} onReconnect={mint} onDisconnect={disconnect} />
      ) : (
        <Stack sx={{ gap: 1, alignItems: 'flex-start' }}>
          <Button size="small" variant="outlined" onClick={mint}>
            Connect Telegram
          </Button>
          {state.url ? (
            <Link href={state.url} target="_blank" rel="noreferrer" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
              {state.url}
            </Link>
          ) : null}
        </Stack>
      )}
      {state.line ? (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
          {state.line}
        </Typography>
      ) : null}
    </SettingsRow>
    </SettingsSection>
  );
}

TelegramRow.propTypes = { ws: PropTypes.string };
