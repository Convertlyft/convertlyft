import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { SEO_ROOM } from '../../../../../packages/db/src/owner-words';
import Link from '@mui/material/Link';
import Snackbar from '@mui/material/Snackbar';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import AddConnection from './connections/AddConnection';
import AssetPicker from './connections/AssetPicker';
import ConnectionsHeading, { ConnectionsLoading } from './connections/ConnectionsHeading';
import DisconnectDialog from './connections/DisconnectDialog';
import LinkedAccounts from './connections/LinkedAccounts';
import { connectCall } from '../internals/connect-call';
import { forgetProviderReads } from '../internals/useConnectRead';
import { useConnections } from '../internals/useConnections';
import { githubConnectCall, githubLane, serviceFailure } from '../internals/channels-logic';
import {
  PROVIDERS,
  addProviders,
  connectArrival,
  disconnectedLine,
  githubReturn,
  primaryConnect,
  readsLabel,
  refusalLine,
  timedOutLine,
  verdict as verdictOf,
} from '../internals/connectionsPage';

// CONNECTIONS (#/channels), redesigned from the 2026-09-30 app audit
// (06-follow-up/connections). ONE PAGE, ONE JOB: which outside accounts are
// linked to this site, what each reads and which pages use it, whether each is
// ready, not finished or broken — and finishing, fixing, adding or safely
// disconnecting one from its own row.
//
// The four stacked cards (GitHub first on every site, a green chip on links
// with nothing picked, "Last confirmed working" stamped by the page's own poll,
// a two-click disconnect that never disarmed, push and scan buttons that live on
// Install) are gone. The page's decisions and sentences are in
// internals/connectionsPage.js; its reads in internals/useConnections.js; the
// sections in components/connections/. This file wires them and owns the writes:
// Connect, Pick and Disconnect, each answering in the row that was pressed.
//
// The connect service authorizes on the `__Host-cvl_account` cookie (docs/DESIGN.md
// §7.2): a refusal is pressed, refused and SAID, never pre-disabled. Only "the
// service is down" disables the buttons, with the reason on hover.

export default function ChannelsGrid({ ws, wsName, params, onNavigate }) {
  const site = wsName || 'this site';
  const conn = useConnections(ws);
  const arrive = connectArrival(params);
  const [busy, setBusy] = React.useState({}); // provider -> 'connect' | 'reconnect'
  const [notes, setNotes] = React.useState({}); // provider -> { tone, text }
  const [dialog, setDialog] = React.useState(null); // the entry being disconnected
  const [disconnecting, setDisconnecting] = React.useState(false);
  const [picker, setPicker] = React.useState(null); // the entry being picked for
  const [snack, setSnack] = React.useState(null); // { text, link }
  const [retrying, setRetrying] = React.useState(false);
  const scrolled = React.useRef(false);

  React.useEffect(() => {
    setBusy({});
    setNotes({});
    setDialog(null);
    setPicker(null);
    scrolled.current = false;
  }, [ws]);

  const { rows } = conn;
  const add = addProviders(rows);
  const primary = primaryConnect(add, rows.length, arrive);
  const firstReauth = rows.find((r) => r.state === 'reauth')?.provider ?? null;
  const ghEntry = rows.find((r) => r.provider === 'github');
  const back = githubReturn(params, ghEntry?.state);
  const paused = conn.down;

  // Arriving with ?connect= (or back from GitHub): bring that row into view once.
  React.useEffect(() => {
    if (conn.loading || !arrive || scrolled.current) return;
    scrolled.current = true;
    document.getElementById(`connection-${arrive}`)?.scrollIntoView?.({ block: 'center' });
  }, [conn.loading, arrive]);

  const note = (provider, value) => setNotes((cur) => ({ ...cur, [provider]: value }));
  const failed = (provider, failure) => {
    if (failure === 'service_down') conn.markDown();
    else note(provider, refusalLine(failure, site));
  };

  // Connect and Reconnect: the provider's own sign-in in a new tab, then a bounded wait for the row.
  const connect = async (provider, from) => {
    note(provider, null);
    setBusy((b) => ({ ...b, [provider]: from === 'reauth' ? 'reconnect' : 'connect' }));
    const call = provider === 'github' ? githubConnectCall(githubLane(conn.githubRow)) : { path: `/connect/${provider}/link`, field: 'url' };
    const res = await connectCall(call.path, { method: 'POST', body: { ws } });
    setBusy((b) => ({ ...b, [provider]: undefined }));
    const failure = serviceFailure(res.status, res.body);
    if (failure) return failed(provider, failure);
    const url = res.body?.[call.field];
    if (typeof url === 'string' && /^https:\/\//.test(url)) window.open(url, '_blank', 'noopener');
    conn.startWaiting(provider, from);
    return undefined;
  };

  const confirmDisconnect = async () => {
    const entry = dialog;
    setDisconnecting(true);
    const res = await connectCall(`/connect/${entry.provider}/revoke`, { method: 'POST', body: { ws } });
    setDisconnecting(false);
    setDialog(null);
    const failure = serviceFailure(res.status, res.body);
    if (failure) return failed(entry.provider, failure);
    forgetProviderReads(entry.provider); // L11: no kept figures outlive the connection
    setSnack(disconnectedLine(entry.provider, res.body ?? {}, site));
    conn.read();
    return undefined;
  };

  const act = (key, target) => {
    const provider = typeof target === 'string' ? target : target.provider;
    if (key === 'connect') connect(provider, 'add');
    else if (key === 'reconnect') connect(provider, 'reauth');
    else if (key === 'pick') setPicker(target);
    else if (key === 'disconnect') setDialog(target);
    else if (key === 'stopwait') conn.stopWaiting();
  };

  // What a row says under itself: a refusal it just got, a wait that ran out, or GitHub's return.
  const rowNote = (provider) => {
    if (notes[provider]) return notes[provider];
    if (conn.timedOut === provider) {
      return { tone: null, text: timedOutLine(provider), action: { label: 'Check again', onClick: () => conn.read() } };
    }
    if (provider === 'github' && back?.where === 'row') return { tone: back.tone, text: back.text };
    return null;
  };
  const shared = (provider) => ({
    paused,
    busy: busy[provider],
    waiting: conn.waiting?.provider === provider,
    note: rowNote(provider),
    highlight: (conn.arrived ?? arrive) === provider,
    onAct: act,
  });
  const linkedProps = (entry) => ({
    ...shared(entry.provider),
    contained: entry.state !== 'ready' && (arrive ? arrive === entry.provider : entry.provider === firstReauth),
    ws,
  });
  const addProps = (provider) => ({ ...shared(provider), primary: primary === provider });

  const retry = async () => {
    setRetrying(true);
    conn.retry();
    await conn.read();
    setRetrying(false);
  };

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      {/* S4 (2026-10-15): arrived from SEO setup to connect Search Console — the way back, one press. */}
      {params?.return === 'seo-setup' ? (
        <Button size="small" variant="outlined" href={`#/seo?ws=${encodeURIComponent(ws)}&view=setup`} sx={{ mb: 2 }}>← {SEO_ROOM.backToSetup}</Button>
      ) : null}
      <ConnectionsHeading
        site={site}
        verdict={conn.loading || conn.unknown ? null : verdictOf(rows, site)}
        down={conn.down}
        topLine={back?.where === 'top' ? back.text : null}
        onRetry={retry}
        retrying={retrying}
      />
      {conn.loading && <ConnectionsLoading />}
      {!conn.loading && conn.unknown && (
        <Box sx={{ mt: 3 }}>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            We could not load your linked accounts just now, so this page cannot say what is linked. Nothing was changed.
          </Typography>
          <Button variant="outlined" size="small" onClick={retry} disabled={retrying} sx={{ mt: 1.5 }}>
            {retrying ? 'Checking…' : 'Try again'}
          </Button>
        </Box>
      )}
      {!conn.loading && !conn.unknown && (
        <>
          <LinkedAccounts rows={rows} rowProps={linkedProps} partial={conn.partial} onRetry={retry} />
          <AddConnection providers={add} rowProps={addProps} />
          <Typography variant="caption" sx={{ display: 'block', mt: 3, color: 'text.secondary' }}>
            Connecting a program or an assistant of your own is on the{' '}
            <Link component="button" type="button" variant="caption" onClick={() => onNavigate?.('developer')} sx={{ color: 'text.primary', verticalAlign: 'baseline' }}>
              Developer page
            </Link>
            .
          </Typography>
          <DisconnectDialog entry={dialog} site={site} busy={disconnecting} onCancel={() => setDialog(null)} onConfirm={confirmDisconnect} />
          <AssetPicker
            provider={picker?.provider ?? null}
            current={picker?.row?.asset_ref || null}
            ws={ws}
            site={site}
            onClose={() => setPicker(null)}
            onSaved={(body) => {
              const P = PROVIDERS[picker.provider];
              setPicker(null);
              setSnack({ text: `Saved. ${P.short} now uses ${readsLabel(body).text}.`, link: null });
              conn.read();
            }}
            onChanged={() => {
              setPicker(null);
              conn.read();
            }}
            onDown={() => {
              setPicker(null);
              conn.markDown();
            }}
          />
          <Snackbar
            open={Boolean(snack)}
            autoHideDuration={8000}
            onClose={(_, reason) => reason !== 'clickaway' && setSnack(null)}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
            message={snack?.text}
            action={
              snack?.link ? (
                <Button component="a" href={snack.link.href} target="_blank" rel="noopener noreferrer" size="small" sx={{ color: 'primary.light' }}>
                  {snack.link.label}
                </Button>
              ) : null
            }
          />
        </>
      )}
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

ChannelsGrid.propTypes = {
  onNavigate: PropTypes.func,
  params: PropTypes.object,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
