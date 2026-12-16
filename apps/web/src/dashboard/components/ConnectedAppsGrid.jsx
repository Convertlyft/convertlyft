import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import { activityRead } from '../internals/ai-app-activity';
import { connectCall } from '../internals/connect-call';
import { revokeOutcome, tokenListRead } from '../internals/developer-tokens';
import { reportZone } from '../internals/reportZone';
import { mayUse, seatOf } from '../internals/seat';
import { ROOMS } from '../../../../../packages/db/src/owner-words';
import { AiAppCards, DisconnectDialog } from './connect/AiAppCards';
import { ChromeExtensionCard } from './connect/ChromeExtensionCard';
import ConnectYourAi from './connect/ConnectYourAi';
import SiteRows from './connect/SiteRows';
import { WhatTheyDid } from './connect/WhatTheyDid';

// AI APPS (CVL-388 S29, owner-approved Q28 and "Group cards, no auto-revoke" 2026-10-18).
//
// Top to bottom: your sites and which AI apps each has; Connect your AI for this site
// (tabs, its own address, Check connection); then this site's AI apps, one card per
// app with one Disconnect; then What they did (CVL-910), the newest things those apps asked
// Convertlyft for on this site. The consent screen's "AI apps" link lands here
// (/app/#/connected-apps).
//
// Reads GET /api/tokens and revokes through DELETE /api/tokens/<id>, the same two calls
// the Developer page makes; Check connection reads GET /api/tokens/check (the tokens' last use);
// What they did reads GET /api/tokens/activity.

export default function ConnectedAppsGrid({ ws, wsName, workspaces, onWsChange }) {
  const [read, setRead] = React.useState(null);
  const [did, setDid] = React.useState(null);
  const [disconnecting, setDisconnecting] = React.useState(null);
  const [notice, setNotice] = React.useState(null);
  const [reload, setReload] = React.useState(0);
  const wsRef = React.useRef(ws);
  wsRef.current = ws;

  const load = React.useCallback(async () => {
    if (!ws) return;
    const res = await connectCall(`/api/tokens?ws=${ws}`);
    if (wsRef.current === ws) setRead(tokenListRead(res));
  }, [ws]);

  const loadDid = React.useCallback(async () => {
    if (!ws) return;
    const res = await connectCall(`/api/tokens/activity?ws=${ws}`);
    if (wsRef.current === ws) setDid(activityRead(res));
  }, [ws]);

  React.useEffect(() => {
    setRead(null);
    setDid(null);
    setNotice(null);
    load();
    loadDid();
  }, [load, loadDid]);

  const refresh = React.useCallback(() => { load(); loadDid(); setReload((n) => n + 1); }, [load, loadDid]);

  const disconnect = async (app) => {
    for (const id of app.ids) {
      const outcome = revokeOutcome((await connectCall(`/api/tokens/${id}?ws=${ws}`, { method: 'DELETE' })).status);
      if (outcome.kind !== 'revoked' && outcome.kind !== 'gone') {
        refresh();
        return { ok: false, message: outcome.message.replace(/the token is still live/i, `${app.app} may still be connected`) };
      }
    }
    setDisconnecting(null);
    setNotice(`${app.app} is disconnected from ${wsName}. It is refused from its next question.`);
    refresh();
    return { ok: true };
  };

  if (!ws) return null;
  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6" sx={{ mb: 1.5, overflowWrap: 'anywhere' }}>
        {ROOMS.connectedApps.heading} — {wsName}
      </Typography>
      <SiteRows ws={ws} workspaces={workspaces} onWsChange={onWsChange} reload={reload} />
      <ConnectYourAi ws={ws} wsName={wsName} zone={(workspaces ?? []).find((w) => w.id === ws)?.reportZone ?? reportZone()} onConnected={refresh} />
      <ChromeExtensionCard ws={ws} mayMakeToken={mayUse(seatOf(workspaces, ws), 'api_access')} />
      <Typography component="h3" variant="h6" sx={{ mt: 4, mb: 0.5 }}>AI apps connected to {wsName}</Typography>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mb: 2 }}>
        Each one reads this site only. Disconnect any you do not recognise.
      </Typography>
      {notice && <Alert severity="info" sx={{ mb: 2 }} onClose={() => setNotice(null)}>{notice}</Alert>}
      <AiAppCards read={read} wsName={wsName} onDisconnect={setDisconnecting} onRetry={() => { setRead(null); load(); }} />
      <WhatTheyDid read={did} onRetry={() => { setDid(null); loadDid(); }} />
      <DisconnectDialog app={disconnecting} wsName={wsName} onClose={() => setDisconnecting(null)} onConfirm={disconnect} />
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

ConnectedAppsGrid.propTypes = {
  ws: PropTypes.string,
  wsName: PropTypes.string,
  workspaces: PropTypes.array,
  onWsChange: PropTypes.func,
};
