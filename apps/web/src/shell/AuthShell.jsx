import * as React from 'react';
import CssBaseline from '@mui/material/CssBaseline';
import AppTheme from '../shared-theme/AppTheme';
import GateScreen from '../dashboard/components/GateScreen';
import { AppShellSkeleton } from '../dashboard/internals/components/Skeletons';
import { afterSignOut, consumeAuthRedirect, ensureSession, signOut } from '../dashboard/internals/auth';
import { parseRoute } from '../dashboard/internals/route';
import { startEarly } from './start-early';
import { readBootHint } from './boot-hint';

// C3 (docs/design/SPEED-SCALE-BUILD.md): A SIGNED-OUT VISITOR DOWNLOADS ONLY
// THE SIGN-IN SCREEN. The dashboard — every room, the charts, Ask — is one
// dynamic import away, fetched only once the session check says someone is in.
// [removed when published: a note that named a real site or a private business detail]
// 2026-10-11), almost all of it for screens a signed-out person cannot open.
//
// The dashboard keeps its own gate (invite and reset links shown over a
// session, a refusal after sign-in): this shell only decides which bundle to
// fetch. The session check is memoized, so the dashboard's own check re-reads
// this answer without a second request.
const Dashboard = React.lazy(() => import('../dashboard/Dashboard'));

const AUTH_GATE = import.meta.env.VITE_AUTH_GATE === '1';
const BOOT_ROUTE_CTX = { defaultWs: null, workspaceIds: [] };

/** 'loading' until the session check answers, then 'in' or 'out'. Gate off = 'in'. */
export function shellState(gateArmed, session) {
  if (!gateArmed) return 'in';
  if (session === undefined) return 'loading';
  return session ? 'in' : 'out';
}

/**
 * The session-check skeleton is light when this browser was not signed in last
 * time (no C7 boot hint): the light gate follows it (owner, 2026-10-14: "the
 * whole journey is white"), so a dark device sees no dark flash first.
 */
export const skeletonIsLight = (hint) => hint === null;

function Skeleton({ light = false }) {
  return (
    <AppTheme forceLight={light}>
      <CssBaseline enableColorScheme />
      <AppShellSkeleton />
    </AppTheme>
  );
}

export default function AuthShell() {
  // Read once per page load, at module memory (internals/auth.js); the
  // dashboard reading it again gets the same answer.
  const redirect = consumeAuthRedirect();
  const [session, setSession] = React.useState(undefined);
  const [hash, setHash] = React.useState(() => window.location.hash);

  React.useEffect(() => {
    if (!AUTH_GATE) return undefined;
    let live = true;
    ensureSession().then(startEarly()).then((s) => live && setSession(s)); // C7: start-early.js
    return () => {
      live = false;
    };
  }, []);

  // The gate's own pages (#/signup, #/forgot, an invite) are hash routes.
  React.useEffect(() => {
    const onHash = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const state = shellState(AUTH_GATE, session);
  if (state === 'loading') return <Skeleton light={skeletonIsLight(readBootHint())} />;
  if (state === 'out') {
    const auth = {
      status: 'ready',
      session: null,
      error: redirect?.error ?? null,
      seen: redirect?.seen ?? null,
      verified: redirect?.verified ?? null,
      verify: redirect?.verify ?? null,
      scanAccount: redirect?.scanAccount ?? null, // CVL-567: the free scan email's link to a free account
    };
    const onSignOut = () => signOut().then(() => afterSignOut());
    return <GateScreen route={parseRoute(hash, BOOT_ROUTE_CTX)} auth={auth} onSignOut={onSignOut} />;
  }
  return (
    <React.Suspense fallback={<Skeleton />}>
      <Dashboard />
    </React.Suspense>
  );
}
