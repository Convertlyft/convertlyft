import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { APP_TABS, CHECK_EVERY_MS, checkState, claudeAddLink, connectLead, firstQuestion, setupPrompt } from '../../internals/connect-your-ai';
import { SETUP_WAYS } from '../../../../../../packages/db/src/owner-words';
import Copyable from '../Copyable';

// CONNECT YOUR AI (CVL-388 S29, owner-approved Q28). One tab per app with this site's own
// address, the minimal steps, a one-click button where the app has one, and for coding
// tools a prompt the tool can follow to add itself. "Check connection" re-reads
// GET /api/tokens/check every 5 seconds for up to 10 minutes while the page is open;
// connected is a real use of its connection (the token's last use), never assumed.

// TZ rule (CVL-388 TZ-1): times on screen are on the site's report clock, with no zone suffix.
const timeOf = (iso, zone) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...(zone ? { timeZone: zone } : {}) });

function CheckConnection({ ws, wsName, zone, onConnected }) {
  const [startedAt, setStartedAt] = React.useState(null);
  const [state, setState] = React.useState(null);

  React.useEffect(() => {
    setStartedAt(null);
    setState(null);
  }, [ws]);

  React.useEffect(() => {
    if (startedAt === null) return undefined;
    let stopped = false;
    const since = new Date(startedAt).toISOString();
    const tick = async () => {
      const res = await connectCall(`/api/tokens/check?ws=${ws}&since=${encodeURIComponent(since)}`);
      if (stopped) return;
      const next = checkState(res.status === 200 ? res.body : null, startedAt, Date.now());
      setState(next);
      if (next.kind === 'connected') onConnected?.();
      if (next.kind === 'connected' || next.kind === 'not_seen') stopped = true;
    };
    tick();
    const timer = setInterval(() => { if (!stopped) tick(); else clearInterval(timer); }, CHECK_EVERY_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, [startedAt, ws, onConnected]);

  const start = () => { setState({ kind: 'waiting' }); setStartedAt(Date.now()); };
  const kind = state?.kind;
  return (
    <Box sx={{ mt: 2 }} aria-live="polite">
      {kind === 'connected' ? (
        <Alert severity="success">
          {state.app} read {wsName} at {timeOf(state.at, zone)}. You are set. Try this first question:
          <Box sx={{ mt: 1 }}><Copyable text={firstQuestion(wsName)} wrap /></Box>
        </Alert>
      ) : kind === 'signed_in' ? (
        <Alert severity="info">{state.app} is allowed. Ask it a question about {wsName} to finish; we are watching for it.</Alert>
      ) : kind === 'waiting' ? (
        <Alert severity="info">Watching for your AI app. Add it with the steps above, then press Allow on the Convertlyft page.</Alert>
      ) : kind === 'not_seen' ? (
        <Alert severity="warning" action={<Button color="inherit" size="small" onClick={start}>Check again</Button>}>
          We have not seen your AI app read {wsName} in the last 10 minutes. See “If it does not connect” below.
        </Alert>
      ) : null}
      {kind === undefined ? (
        <Button variant="contained" onClick={start}>Check connection</Button>
      ) : null}
    </Box>
  );
}

CheckConnection.propTypes = { ws: PropTypes.string.isRequired, wsName: PropTypes.string, zone: PropTypes.string, onConnected: PropTypes.func };

export default function ConnectYourAi({ ws, wsName, zone, onConnected }) {
  const tabs = React.useMemo(() => APP_TABS(ws, wsName ?? ''), [ws, wsName]);
  const [tabId, setTabId] = React.useState(tabs[0].id);
  const tab = tabs.find((t) => t.id === tabId) ?? tabs[0];
  const copyLabel = tab.id === 'claude-code' ? 'The command' : tab.id === 'antigravity' ? 'The lines to add' : 'This site’s address';

  return (
    <Card variant="outlined" component="section" aria-labelledby="connect-your-ai-h" sx={{ p: { xs: 2, sm: 3 } }}>
      <Typography id="connect-your-ai-h" component="h3" variant="h6">Connect your AI</Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, mb: 1.5, maxWidth: 680 }}>
        {connectLead(wsName)}
      </Typography>
      <Tabs
        value={tab.id}
        onChange={(_, v) => setTabId(v)}
        variant="scrollable"
        scrollButtons="auto"
        allowScrollButtonsMobile
        aria-label="Choose your AI app"
        sx={{ borderBottom: 1, borderColor: 'divider', mb: 2 }}
      >
        {tabs.map((t) => <Tab key={t.id} value={t.id} label={t.label} id={`ai-tab-${t.id}`} aria-controls={`ai-panel-${t.id}`} />)}
      </Tabs>
      <Box key={tab.id} role="tabpanel" id={`ai-panel-${tab.id}`} aria-labelledby={`ai-tab-${tab.id}`}>
        <Box component="ol" sx={{ m: 0, pl: 2.5, mb: 1.5 }}>
          {tab.steps.map((s) => <Typography key={s} component="li" variant="body2" sx={{ mb: 0.5 }}>{s}</Typography>)}
        </Box>
        {tab.id === 'claude' ? (
          // Claude's own dialog with the name and this site's address filled in: the two steps above, done by one press.
          <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap', mb: 1.5 }}>
            <Button variant="outlined" size="small" color="inherit" component="a" href={claudeAddLink(ws, wsName ?? '')} target="_blank" rel="noopener noreferrer">
              {SETUP_WAYS.addToClaude}
            </Button>
          </Stack>
        ) : null}
        {tab.links ? (
          <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap', mb: 1.5 }}>
            {tab.links.map((l) => (
              <Button key={l.label} variant="outlined" size="small" color="inherit" component="a" href={l.href}>{l.label}</Button>
            ))}
          </Stack>
        ) : null}
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mb: 0.5 }}>{copyLabel}</Typography>
        <Copyable text={tab.copy} />
        {tab.note ? <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>{tab.note}</Typography> : null}
        {tab.prompt ? (
          <Box component="details" sx={{ mt: 1.5 }}>
            <Typography component="summary" variant="body2" sx={{ cursor: 'pointer', fontWeight: 600 }}>
              Or ask your AI to add it for you
            </Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', my: 1 }}>
              Paste this into the chat. It holds only this site’s address, no password or key, and asks the tool to show you each change first. You still sign in yourself.
            </Typography>
            <Copyable text={setupPrompt(ws, wsName ?? '')} wrap />
          </Box>
        ) : null}
      </Box>
      <CheckConnection ws={ws} wsName={wsName} zone={zone} onConnected={onConnected} />
      <Box component="details" sx={{ mt: 2 }}>
        <Typography component="summary" variant="body2" sx={{ cursor: 'pointer', fontWeight: 600 }}>If it does not connect</Typography>
        <Box component="ol" sx={{ m: 0, mt: 1, pl: 2.5 }}>
          <Typography component="li" variant="body2">The sign-in page did not open: in Claude Code type /mcp and choose Authenticate; in Cursor or VS Code press Connect next to it; in Claude or ChatGPT remove the connector and add it again.</Typography>
          <Typography component="li" variant="body2">Sign-in is stuck or says the address is wrong: clear the app’s saved sign-in, restart the app and try again.</Typography>
          <Typography component="li" variant="body2">You pressed Allow but nothing shows: restart the app, then press Check connection.</Typography>
        </Box>
      </Box>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 2 }}>
        The only Convertlyft address is mcp.convertlyft.example.
      </Typography>
    </Card>
  );
}

ConnectYourAi.propTypes = { ws: PropTypes.string.isRequired, wsName: PropTypes.string, zone: PropTypes.string, onConnected: PropTypes.func };
