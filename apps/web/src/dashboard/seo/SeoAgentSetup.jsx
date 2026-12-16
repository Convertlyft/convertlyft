import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { ActionButton, showRefusal } from './room/action';
import { SEO_ACTION as A, SEO_SETUP as T } from '../../../../../packages/db/src/owner-words';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { MCP_BASE, publishedManifest } from '../internals/api-access-logic';
import { seoTools } from './agent-setup';

/**
 * AGENT SETUP (SEO wave 3, unit D) — open-seo's "Agent setup", the way this
 * product already has it: tokens and the MCP address live on the Developer
 * page, for the whole site, and stay there. This screen makes no token. It
 * says where to make one, shows the MCP address the server publishes, and
 * lists the SEO tools an agent can call — read off the same manifest the
 * Developer page reads (`/api/public/capabilities`), so the two cannot differ.
 */

const MONO = { fontFamily: 'monospace', overflowWrap: 'anywhere' };

/** One line of text with a copy button beside it. */
function CopyLine({ text }) {
  // CVL-482 3.6 (owner Q8): Short — Copying…, then a tick; a browser that refuses says so in the room's banner.
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      showRefusal({ what: 'copy the address', reason: T.copyBlocked, next: T.copyBlockedNext });
      return false;
    }
  };
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
      <Typography variant="body2" sx={MONO}>{text}</Typography>
      <ActionButton kind="short" label="Copy" busyLabel={A.copying} doneLabel={A.copied} run={copy} />
    </Stack>
  );
}

CopyLine.propTypes = { text: PropTypes.string.isRequired };

/** The screen for one state of the manifest read. */
export function AgentSetupView({ manifest, failed, onDeveloper, onRetry }) {
  const tools = seoTools(manifest);
  const endpoint = manifest?.mcp?.endpoint ?? null;
  return (
    <Stack spacing={2}>
      <Card variant="outlined">
        <CardContent>
          <Typography variant="subtitle1" component="h2">Agent setup</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
            An AI assistant you already use, such as Claude or ChatGPT, can read this room’s SEO data through our MCP
            server. It needs a token, and tokens are made on the Developer page, where you can also revoke them. Nothing
            is set up on this screen.
          </Typography>
          {endpoint ? (
            <Box sx={{ mt: 1.5 }}>
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>MCP address</Typography>
              <CopyLine text={endpoint} />
            </Box>
          ) : null}
          <Button variant="outlined" sx={{ mt: 1.5 }} onClick={onDeveloper}>Open the Developer page</Button>
        </CardContent>
      </Card>
      <Card variant="outlined">
        <CardContent>
          <Typography variant="subtitle1" component="h2">SEO tools an agent can use</Typography>
          {failed ? (
            <>
              <Typography variant="body2" sx={{ mt: 0.5 }}>
                The list of tools could not be read just now. The Developer page shows the full list when it can be
                read.
              </Typography>
              <Button size="small" sx={{ mt: 1 }} onClick={onRetry}>Try again</Button>
            </>
          ) : !manifest ? (
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>Reading the list of tools.</Typography>
          ) : tools.length === 0 ? (
            <Typography variant="body2" sx={{ mt: 0.5 }}>
              The MCP server lists no SEO tools right now, so an agent cannot read this room through it.
            </Typography>
          ) : (
            <>
              <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
                As the MCP server lists them. Each one needs the token’s scope named beside it.
              </Typography>
              <Stack component="ul" spacing={1} sx={{ listStyle: 'none', p: 0, m: 0, mt: 1.5 }}>
                {tools.map((tool) => (
                  <Box component="li" key={tool.name}>
                    <Typography variant="body2">{tool.title}</Typography>
                    <Typography variant="caption" sx={{ color: 'text.secondary', ...MONO }}>
                      {tool.name}
                      {tool.scopes.length ? ` · needs ${tool.scopes.join(', ')}` : ' · needs no scope'}
                    </Typography>
                  </Box>
                ))}
              </Stack>
            </>
          )}
        </CardContent>
      </Card>
    </Stack>
  );
}

AgentSetupView.propTypes = {
  /** publishedManifest()'s answer, or null while it is read or after it failed. */
  manifest: PropTypes.object,
  failed: PropTypes.bool.isRequired,
  onDeveloper: PropTypes.func.isRequired,
  onRetry: PropTypes.func.isRequired,
};

/** The screen, reading the manifest the Developer page reads. */
export default function SeoAgentSetup({ onNavigate }) {
  const [manifest, setManifest] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    let live = true;
    setFailed(false);
    fetch(`${MCP_BASE}/api/public/capabilities`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body) => live && setManifest(publishedManifest(body)))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [attempt]);
  return (
    <AgentSetupView
      manifest={manifest}
      failed={failed}
      onDeveloper={() => onNavigate?.('developer')}
      onRetry={() => setAttempt((n) => n + 1)}
    />
  );
}

SeoAgentSetup.propTypes = { onNavigate: PropTypes.func };
