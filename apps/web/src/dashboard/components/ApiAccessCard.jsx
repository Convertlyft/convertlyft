import * as React from 'react';
import PropTypes from 'prop-types';
import Stack from '@mui/material/Stack';
import { connectCall } from '../internals/connect-call';
import { MCP_BASE, publishedManifest } from '../internals/api-access-logic';
import { referenceState } from '../internals/api-reference';
import { createFailure, needsToken, personalTokens, revokeOutcome, tokenListRead } from '../internals/developer-tokens';
import ApiReferencePanel from './ApiReferencePanel';
import TokensCard from './developer/TokensCard';
import UsingTokenCard from './developer/UsingTokenCard';
import TryPromptsCard from './developer/TryPromptsCard';

// The API and MCP console: create a credential, see and revoke the ones that
// exist, and read what each can reach.
//
// IT HAS EXACTLY ONE HOME, and that is the point of the file. It used to be
// mounted from BOTH ChannelsGrid and SettingsGrid, so the same developer
// console rendered on two pages of the same app and an owner had no way to
// tell which copy was the real one. It is now mounted once, by DeveloperGrid,
// off its own route (OBS-43, 2026-08-25).
//
// THREE STACKED SECTIONS, NO TABS (Developer redesign, app audit 2026-09-30):
// Tokens, Using a token, What each scope reaches. The second tab used to hide
// the MCP address and the first call behind React state nobody could link to.
//
// EVERY REQUEST THE PAGE MAKES IS IN THIS FILE, and every list it shows comes
// from /api/public/capabilities or GET /api/tokens. The cards below render;
// they do not fetch. A hardcoded list anywhere would be the second copy that
// disagrees with the server within a week.

/** A refused create is information; a service that did not answer is broken. */
const failureOf = (status, body) => ({
  message: createFailure(status, body),
  severity: status === 0 || status >= 500 ? 'error' : 'info',
});

// C26: the published manifest (the same for everyone) and each site's last token list, kept for this page's life
// (a sign-out reloads it), so a revisit of Developer paints them at once and reads again behind them.
let lastManifest = null;
// A read that failed is kept too: a revisit paints "unavailable" at once instead of a skeleton, then reads again.
let lastManifestFailed = false;
const lastTokens = new Map();

export default function ApiAccessCard({ ws, wsName }) {
  const [manifest, setManifest] = React.useState(() => lastManifest);
  const [manifestFailed, setManifestFailed] = React.useState(() => !lastManifest && lastManifestFailed);
  const [attempt, setAttempt] = React.useState(0);
  // null while the list is being read; then exactly what the read proved.
  const [read, setRead] = React.useState(() => lastTokens.get(ws) ?? null);
  // Tokens made and revoked in this visit: the first are pinned to the top of
  // the list, the second read "Revoked just now".
  const [made, setMade] = React.useState([]);
  const [revokedNow, setRevokedNow] = React.useState([]);
  const [notice, setNotice] = React.useState(null);
  const wsRef = React.useRef(ws);
  wsRef.current = ws;

  // `attempt` is what Try again bumps. The retry lives here rather than in a
  // card because this is where the fetch is, and a button that tells somebody
  // to reload the page instead throws away everything else on it.
  React.useEffect(() => {
    let live = true;
    // Try again shows the wait; a mount keeps what was last known on screen while it reads again.
    if (attempt) setManifestFailed(false);
    fetch(`${MCP_BASE}/api/public/capabilities`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      // Lifted into the shape the derivations read — production publishes the
      // archived document, not the mcp-server's. See publishedManifest().
      .then((body) => {
        lastManifest = publishedManifest(body);
        lastManifestFailed = false;
        if (live) {
          setManifest(lastManifest);
          setManifestFailed(false);
        }
      })
      .catch(() => {
        lastManifestFailed = true;
        if (live) setManifestFailed(true);
      });
    return () => {
      live = false;
    };
  }, [attempt]);
  const retryManifest = () => setAttempt((n) => n + 1);

  // A non-list answer is a FAILED read, never "no tokens" — see tokenListRead.
  // A write updates the kept list too, so the next visit paints what this one ended with. A write that
  // [removed when published: a note that named a real site or a private business detail]
  const keepRead = (update) => {
    if (wsRef.current !== ws) {
      const kept = lastTokens.get(ws);
      if (kept) lastTokens.set(ws, update(kept));
      return;
    }
    setRead((prev) => {
      const next = update(prev);
      if (next?.state === 'ready') lastTokens.set(ws, next);
      return next;
    });
  };

  const loadTokens = React.useCallback(async () => {
    if (!ws) return;
    const res = await connectCall(`/api/tokens?ws=${ws}`);
    const next = personalTokens(tokenListRead(res));
    if (res.status === 200) lastTokens.set(ws, next);
    if (wsRef.current === ws) setRead(next);
  }, [ws]);

  React.useEffect(() => {
    setRead(lastTokens.get(ws) ?? null);
    setMade([]);
    setRevokedNow([]);
    setNotice(null);
    loadTokens();
  }, [loadTokens]);

  const retryTokens = () => {
    setRead(null);
    loadTokens();
  };

  const create = async ({ name, scopes, days }) => {
    // `?ws=` on the URL as well as in the body: production's route picks the
    // workspace from the query (this app never sets a `cvl_session` cookie),
    // the local connect-server from either. The expiry the person chose is
    // sent; the server takes 1 to 366 days.
    const res = await connectCall(`/api/tokens?ws=${ws}`, {
      method: 'POST',
      body: { ws, name, scopes, expires_in_days: days },
    });
    if (res.status === 201 && res.body?.token) {
      const row = res.body.row;
      if (row?.id) {
        setMade((prev) => [...prev, row.id]);
        keepRead((prev) =>
          prev?.state === 'ready' ? { ...prev, tokens: [row, ...prev.tokens.filter((t) => t.id !== row.id)] } : prev,
        );
      }
      setNotice(null);
      return { ok: true, token: res.body.token, row };
    }
    return { ok: false, failure: failureOf(res.status, res.body) };
  };

  const revoke = async (id) => {
    // The spelling production serves (`DELETE /api/tokens/[id]`); the local
    // connect-server answers it too. `POST /api/tokens/revoke` was a 405 on
    // convertlyft.example — the production build has no such route.
    const res = await connectCall(`/api/tokens/${id}?ws=${ws}`, { method: 'DELETE' });
    const outcome = revokeOutcome(res.status);
    if (outcome.kind === 'revoked') {
      const at = new Date().toISOString();
      setRevokedNow((prev) => [...prev, id]);
      keepRead((prev) =>
        prev?.state === 'ready'
          ? { ...prev, tokens: prev.tokens.map((t) => (t.id === id ? { ...t, revoked_at: t.revoked_at ?? at } : t)) }
          : prev,
      );
      setNotice(null);
    }
    if (outcome.kind === 'gone') {
      // Already revoked, or not this workspace's: the list re-reads, and says so.
      setNotice(outcome.message);
      loadTokens();
    }
    return outcome;
  };

  const noToken = needsToken(read, made.length, Date.now());
  return (
    <Stack spacing={2}>
      <TokensCard
        manifest={manifest}
        manifestState={referenceState(manifest, manifestFailed)}
        onRetryManifest={retryManifest}
        read={read}
        onRetryTokens={retryTokens}
        wsName={wsName}
        pinned={made}
        revokedNow={revokedNow}
        notice={notice}
        onCreate={create}
        onRevoke={revoke}
      />
      <TryPromptsCard wsName={wsName} noToken={noToken} />
      <UsingTokenCard manifest={manifest} failed={manifestFailed} onRetry={retryManifest} />
      <ApiReferencePanel manifest={manifest} failed={manifestFailed} onRetry={retryManifest} />
    </Stack>
  );
}

ApiAccessCard.propTypes = { ws: PropTypes.string, wsName: PropTypes.string };
