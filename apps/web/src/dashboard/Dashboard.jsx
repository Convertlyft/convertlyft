import * as React from 'react';
import { alpha } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import useAskShell, { AskPane, AskRuntime, phonePad } from './internals/askShell';
import AppNavbar from './components/AppNavbar';
import Header from './components/Header';
import RoomSwitch from './components/RoomSwitch';
import PlaceTabs from './blocks/PlaceTabs';
import { placeOf, tabsFor } from './internals/places';
import RoomProgress from './components/RoomProgress';
import PromoNotice from './components/PromoNotice';
import QuotaBanner from './components/QuotaBanner';
import RefreshTrouble from './components/RefreshTrouble';
import ConnBanner from './components/ConnBanner';
import { useWebMCP } from './internals/webmcp/useWebMCP';
import SideMenu from './components/SideMenu';
import GateScreen, { gateOverridesSession, useParkedBriefInvite } from './components/GateScreen';
import { AppShellSkeleton } from './internals/components/Skeletons';
import AppTheme from '../shared-theme/AppTheme';
import {
  chartsCustomizations,
  dataGridCustomizations,
  treeViewCustomizations,
} from './theme/customizations';

import { emptyView } from './internals/data/calendar';
import { frameHealth, frameSite } from './internals/frame';
import { controlLabels } from './internals/homeMetrics';
import { useHomeSummary } from './internals/useHomeSummary';
import { useLiveJson } from './internals/useLiveJson';
import { visibleInterval } from './internals/visible-interval';
import { parseRoute, formatRoute, routeCtxFor, routeTo } from './internals/route';
import AccountBanner from '../shell/AccountBanner';
import { afterSignOut, consumeAuthRedirect, ensureSession, signOut } from './internals/auth';
import { landedSignedIn } from './internals/signed-in-landing';
import { named, rosterRecheck, shellReads, withSiteName } from './internals/first-load';
import { readBootHint, rememberBoot } from '../shell/boot-hint';
import { useSetupRedirect } from './internals/useSetupRedirect';
import { useSiteOnScreen } from './internals/useSiteType';
import { mayUse, seatOf } from './internals/seat';

const WriterBrief = React.lazy(() => import('./components/WriterBrief')); // from here, not GateScreen.jsx: it says why
const xThemeComponents = {
  ...chartsCustomizations,
  ...dataGridCustomizations,
  ...treeViewCustomizations,
};

// Route context before the roster lands: no default and no membership list, so
// parseRoute accepts a UUID-shaped ?ws on its shape alone. This used to be a
// module constant built from a hardcoded six-workspace array — which is what
// [removed when published: a note that named a real site or a private business detail]
const BOOT_ROUTE_CTX = { defaultWs: null, workspaceIds: [] };

// Pages where the date picker has no meaning.
// 'insights' joins these: the register is written once a week against the
// week the job ran, so a date picker over it would promise a filter that
// does not exist.
const DATELESS_PAGES = ['live', 'settings', 'channels', 'developer', 'connected-apps', 'seo', 'insights',
  // Definitions somebody wrote, not readings of a window. Billing is absent
  // on purpose: its granted/spent history IS read over the date range.
  'install', 'destinations', 'swaps', 'setup', 'notifications',
  // Page types (PT8) reads its own fixed 30 days, said on the page; a picker would promise a filter.
  'page-types',
  // A digest is written the morning after its day, so "Today" could never hold one; the page lists
  // the newest stored days and pages older ones itself (Digests redesign, app audit 2026-09-30).
  'digests',
  // The Look C sample page (CVL-388 S7): fixed data, no window.
  'look-c',
  'reviews', // CVL-519: each site review carries its own days; the page picks them itself.
  'desk']; // CVL-916: AI at work shows each read's own days (the SEO chain's, Google's last 28).
// Pages where "compare vs prior" is offered.
// Not Paths (redesign, app audit 2026-09-30): it never compared, so it offers no switch and shows no chip.
// Not Sessions (redesign, app audit 2026-09-30): a list of visits has nothing to compare, and the page never read it.
const COMPARE_PAGES = ['home', 'analytics', 'funnels', 'health'];

// Sign-in gate: prod builds only (VITE_AUTH_GATE=1). Off = local preview, open.
const AUTH_GATE = import.meta.env.VITE_AUTH_GATE === '1';
const GATE_OFF_AUTH = { status: 'ready', session: null, error: null, seen: null, verified: null };

const MS_DAY = 86_400_000;
const isoToIdx = (iso, startIso) => {
  const [y, m, d] = iso.split('-').map(Number);
  const [sy, sm, sd] = startIso.split('-').map(Number);
  return Math.round((new Date(y, m - 1, d) - new Date(sy, sm - 1, sd)) / MS_DAY);
};

export default function Dashboard(props) {
  const [route, setRoute] = React.useState(() => parseRoute(window.location.hash, BOOT_ROUTE_CTX));
  const routeRef = React.useRef(route);
  // C4: a room change is a transition, so the room on screen stays until the next room's chunk is here.
  const [roomPending, startRoomTransition] = React.useTransition();
  // Who is in — declared ahead of every read so none can leave before the
  // session check answers (internals/first-load.js). The gate's own story is
  // at its effect, below.
  const redirect = consumeAuthRedirect();
  const [auth, setAuth] = React.useState(() => ({
    ...(AUTH_GATE ? { status: 'loading', session: null, error: null, seen: null, verified: null } : GATE_OFF_AUTH),
    verify: redirect?.verify ?? null, scanAccount: redirect?.scanAccount ?? null, // CVL-567: the scan email's account link
  }));
  // Data traffic starts once someone is in — or immediately when the gate is off.
  const authed = !AUTH_GATE || Boolean(auth.session);
  useParkedBriefInvite(auth.session, route); // CVL-479: a writer back from Google or GitHub returns to their invite
  // A link to a site the cached roster lacks is asked about once by name (rosterRecheck below).
  const [wantWs, setWantWs] = React.useState(null);
  const wantRef = React.useRef(null);
  const reads = shellReads(authed, route.ws, wantWs);

  // The one call that needs no workspace — it is how the client finds out which
  // workspaces exist. Busiest first; a URL that names none lands on the site this
  // browser was last on, else [0]. Adding a customer is now a row in `workspaces`, not a rebuild.
  const { data: roster, error: rosterFailed } = useLiveJson(reads.roster);
  // The roster brings the site's first day, so its answer, ok or failed, is what
  // ends a room's wait for its window (calendar.js windowReady).
  const rosterStatus = rosterFailed ? 'failed' : roster ? 'ok' : 'loading';
  const workspaces = React.useMemo(() => (Array.isArray(roster) ? roster.map(named) : []), [roster]);
  // Read once per load, so the landing site does not move while someone switches sites.
  const [lastWs] = React.useState(() => readBootHint()?.ws ?? null);
  const routeCtx = React.useMemo(() => routeCtxFor(workspaces, lastWs), [workspaces, lastWs]);
  const routeCtxRef = React.useRef(routeCtx);
  routeCtxRef.current = routeCtx;
  // C7: the next load of this browser starts its reads alongside the session
  // check, for the workspace a bare /app lands on (shell/boot-hint.js): the one last on screen.
  React.useEffect(() => { if (AUTH_GATE && auth.session && routeCtx.workspaceIds.includes(route.ws)) rememberBoot(route.ws); }, [auth.session, route.ws, routeCtx]);

  // A ?ws that is not one of ours lands on the default, and that is never silent
  // [removed when published: a note that named a real site or a private business detail]
  // The notice names only the site shown, never the linked one, and the URL is
  // rewritten to the site shown so no later press reads as one on the linked site.
  const [wsRefusedOn, setWsRefusedOn] = React.useState(null);
  const settleRoute = React.useCallback((next) => {
    if (next.moved) window.history.replaceState(null, '', formatRoute(next, routeCtxRef.current)); // S9-3: #/tasks, #/alerts
    if (next.wsRefused) {
      // Not ours YET may be "created or joined a moment ago": read the roster once
      // more, naming the linked site, before refusing it (2026-10-15).
      const again = rosterRecheck(parseRoute(window.location.hash, BOOT_ROUTE_CTX).ws, wantRef.current);
      if (again) {
        wantRef.current = again;
        setWantWs(again);
        return;
      }
      setWsRefusedOn(next.ws);
      window.history.replaceState(null, '', formatRoute(next, routeCtxRef.current));
    }
    routeRef.current = next;
    startRoomTransition(() => setRoute(next));
  }, []);

  // Re-parse once the roster lands: a ?ws that shape alone let through, but that
  // is not one of ours, settles onto the real default here rather than being
  // served another workspace's numbers.
  React.useEffect(() => {
    if (!workspaces.length) return;
    settleRoute(parseRoute(window.location.hash, routeCtxRef.current));
  }, [routeCtx, workspaces.length, settleRoute]);
  const [live, setLive] = React.useState(null);
  const [liveStale, setLiveStale] = React.useState(false);
  const [lastLiveAt, setLastLiveAt] = React.useState(null);

  const { page, ws, rangeKey, params } = route;

  // One agent runtime for the whole shell (see internals/askShell.js).
  // The range the assistant is told about is computed below (it needs the
  // calendar); the shell takes it as state so the hook order stays fixed.
  const [askRange, setAskRange] = React.useState(null);
  const seat = seatOf(workspaces, ws); // CVL-388 S7: this site's seat decides the owner-only reads
  const mayBill = mayUse(seat, 'billing');
  const { askHost, askInsights, askInsightsError, feed, pins, projects } = useAskShell(page, reads.ws, params, askRange, undefined, seat ? mayUse(seat, 'ai_spend') : null);

  // URL is the single source of truth: every change goes through the hash.
  React.useEffect(() => {
    const onHash = () => settleRoute(parseRoute(window.location.hash, routeCtxRef.current));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [settleRoute]);

  // The sign-in gate is PROD-ONLY: it engages only when built with
  // VITE_AUTH_GATE=1. Local preview runs open — the OAuth redirect URIs are
  // registered per environment, and a locked-out local dashboard helps no one.
  // When enabled, the OAuth callback's hash is consumed ONCE, at module level
  // in internals/auth.js: StrictMode double-renders and double-effects the
  // mount, and a second read would see the already-cleaned hash and forget a
  // refusal. The effect then validates against the service. 'loading' renders
  // the app's normal spinner — never a flash of the gate or the dashboard.
  React.useEffect(() => {
    if (!AUTH_GATE) return undefined;
    let cancelled = false;
    if (redirect) {
      routeRef.current = parseRoute('#/home', routeCtxRef.current);
      setRoute(routeRef.current);
    }
    ensureSession().then((session) => {
      if (cancelled) return;
      landedSignedIn(session);
      setAuth({
        status: 'ready',
        session,
        error: session ? null : (redirect?.error ?? null),
        seen: session ? null : (redirect?.seen ?? null),
        verified: session ? null : (redirect?.verified ?? null),
        // Kept over a session too: the link names whose email it confirms.
        verify: redirect?.verify ?? null, scanAccount: redirect?.scanAccount ?? null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [redirect]);

  const onSignOut = React.useCallback(() => {
    // Lands on the gate at a clean /app, which says "You're signed out."
    // (an invite page reloads in place instead — internals/auth.js).
    signOut().finally(() => afterSignOut());
  }, []);

  const apply = React.useCallback((next) => {
    routeRef.current = next;
    const hash = formatRoute(next, routeCtxRef.current);
    if (window.location.hash === hash) {
      startRoomTransition(() => setRoute(next));
    } else {
      window.location.hash = hash;
    }
  }, []);

  // Funnels opens on 30 days (route.js); CVL-521 (c): a to-do's Show me with its own dates opens on them.
  const navigate = React.useCallback((nextPage, extra, range) => apply({ ...routeTo(routeRef.current, nextPage, extra),
    ...(range ? { rangeKey: 'custom', fromIso: range.from, toIso: range.to } : {}) }), [apply]);
  useSetupRedirect(reads.ws, page, navigate); // no site address yet → the wizard
  const setWs = React.useCallback((w) => apply({ ...routeRef.current, ws: w }), [apply]);
  const setRangeKey = React.useCallback(
    (key) => {
      const cur = routeRef.current;
      if (key === 'custom' && !(cur.fromIso && cur.toIso)) return; // custom needs dates first
      apply({ ...cur, rangeKey: key, ...(key === 'custom' ? {} : { fromIso: null, toIso: null }) });
    },
    [apply],
  );

  // The frame's facts — the site's name and first day — come from the roster
  // (internals/frame.js). /summary is Home's own read, asked for only while
  // Home is on screen; the calendars start at the roster's first day
  // (internals/useHomeSummary.js).
  const site = useSiteOnScreen(frameSite(workspaces, ws), authed ? ws : null);
  const { summary, summaryStatus, summaryRefusal, cal, retry: summaryRetry } = useHomeSummary({ ws, authed, route, page, firstDay: site.firstDay });
  React.useEffect(() => setLive(null), [ws]); // one site's live numbers never patch another's

  // Poll today's real numbers while the Live (Today) range is active.
  React.useEffect(() => {
    if (!authed || !ws || rangeKey !== 'today') return undefined;
    let cancelled = false;
    const pull = async () => {
      try {
        const res = await fetch(`/live?ws=${ws}`);
        if (!res.ok) throw new Error(String(res.status));
        const body = await res.json();
        if (body.error) throw new Error(String(body.error));
        if (!cancelled) {
          setLive(body);
          setLiveStale(false);
          setLastLiveAt(new Date());
        }
      } catch {
        if (!cancelled) setLiveStale(true); // keep last numbers, but say so
      }
    };
    pull();
    const stop = visibleInterval(pull, 15_000); // C2: paused while the tab is hidden
    return () => {
      cancelled = true;
      stop();
    };
  }, [rangeKey, ws, authed]);

  // Every workspace gets the same fallback. No tenant is special-cased, and no
  // workspace's baked numbers stand in for another's while /summary is in flight.
  const view = React.useMemo(() => withSiteName(summary, workspaces, ws), [summary, workspaces, ws]) ?? emptyView(ws, workspaces);

  // Custom range travels in the URL as ISO dates; grids consume index windows.
  const custom = React.useMemo(() => {
    if (rangeKey !== 'custom' || !route.fromIso || !route.toIso) return null;
    return { start: isoToIdx(route.fromIso, cal.startIso), end: isoToIdx(route.toIso, cal.startIso) };
  }, [rangeKey, route.fromIso, route.toIso, cal.startIso]);

  // Compare vs prior lives in the URL (?compare=1/0). Without an explicit
  // choice it defaults ON whenever the range has a full prior window — the
  // honest "prior period: 0" / "no prior data" labels cover the rest.
  const compareWindow = cal.windowOf(rangeKey, custom);
  // The window as two dates, for the assistant (askShell.js). Set in an
  // effect rather than computed inline so `useAskShell` above keeps its
  // position in the hook order while reading a value derived after it.
  const askFrom = cal.dateOfIndex(compareWindow.start);
  const askTo = cal.dateOfIndex(compareWindow.end);
  React.useEffect(() => {
    setAskRange((prev) =>
      prev && prev.key === rangeKey && prev.from === askFrom && prev.to === askTo ? prev : { key: rangeKey, from: askFrom, to: askTo },
    );
  }, [rangeKey, askFrom, askTo]);
  const compareDefault =
    compareWindow.start - (compareWindow.end - compareWindow.start + 1) >= 0;
  const compare = route.compare ?? compareDefault;
  const onCompareChange = React.useCallback(
    (next) => apply({ ...routeRef.current, compare: Boolean(next) }),
    [apply],
  );

  const onCustomApply = React.useCallback(
    ({ start, end }) =>
      apply({
        ...routeRef.current,
        rangeKey: 'custom',
        fromIso: cal.dateOfIndex(Math.max(0, start)),
        toIso: cal.dateOfIndex(Math.max(0, end)),
      }),
    [apply, cal],
  );

  // Off Home, a /summary that failed (or was never read) says nothing about the
  // page on screen: the frame's own read does (internals/frame.js).
  const { liveHealthy, connLost } = frameHealth({ page, summaryStatus, rosterFailed, liveStale, rangeKey });
  const asOf =
    (rangeKey === 'today' && lastLiveAt && lastLiveAt.toLocaleTimeString()) ||
    view.at ||
    'the last stored snapshot';

  const shared = { ws, wsName: view.name, seat, workspaces, cal, rosterStatus, rangeKey, custom, params, onNavigate: navigate, onRangeChange: setRangeKey, onWsChange: setWs };
  // One recording playing reads no window (Replays redesign, app audit 2026-09-30): dateless
  // while ?session= is open; the cold page's list still reads the range.
  const dateScoped = !DATELESS_PAGES.includes(page) && !(page === 'replays' && params?.session);
  // Home's period and compare controls say their dates: the ones /summary read,
  // or the calendar's until it answers (homeMetrics.js controlLabels).
  // L10: the same object while the dates are the same, so the memoised CompareControl is not redrawn.
  const labelFrom = view.window?.from ?? askFrom;
  const labelTo = view.window?.to ?? askTo;
  const homeLabels = React.useMemo(
    () => (page === 'home' ? controlLabels({ rangeKey, from: labelFrom, to: labelTo }) : null),
    [page, rangeKey, labelFrom, labelTo],
  );
  const homeControls = homeLabels && { cal, rangeKey, custom, compare, onRangeChange: setRangeKey, onCustomApply, onCompareChange, liveHealthy, labels: homeLabels, onNavigate: navigate };

  /*
   * WEBMCP — what an agent in THIS TAB can ask about the room on screen
   * (docs/DESIGN.md §10d). Read-only: `convertlyft-read-room`,
   * `-list-rooms`, `-queued-changes`, `-open-room`, `-set-range`.
   *
   * It costs a browser without WebMCP nothing — `registerTools` returns
   * `unavailable` and throws — so this is unconditional rather than gated on a
   * capability check the adapter already does properly.
   *
   * Nothing here can change data or spend credits: `consent.js` refuses to
   * BUILD a write or a spend, so there is no execute function through which one
   * could be reached.
   */
  const webmcp = useWebMCP({
    page,
    ws,
    wsName: view.name,
    rangeKey,
    cal,
    view,
    onNavigate: navigate,
    onRange: (from, to) => apply({ ...routeRef.current, rangeKey: 'custom', fromIso: from, toIso: to }),
  });
  React.useEffect(() => {
    // One line, once, so a developer opening the console can see which of the
    // three states this tab is in without installing an extension.
    if (webmcp !== 'unavailable') console.info(`[convertlyft] WebMCP ${webmcp}`);
  }, [webmcp]);

  // The gate (prod builds only — AUTH_GATE). Loading renders the app's normal
  // spinner; no session renders the sign-in card INSTEAD of the dashboard.
  if (AUTH_GATE && auth.status === 'loading') {
    return (
      <AppTheme {...props} themeComponents={xThemeComponents}>
        <CssBaseline enableColorScheme />
        <AppShellSkeleton />
      </AppTheme>
    );
  }
  // No session, or an invite or reset link (shown signed in OR out): the light-only screen in front of the dashboard — components/GateScreen.jsx says why.
  if ((AUTH_GATE && !auth.session) || gateOverridesSession(route, window.location.hash) || auth.verify || auth.scanAccount) {
    return <GateScreen {...props} themeComponents={xThemeComponents} route={route} auth={auth} onSignOut={onSignOut} writerBrief={WriterBrief} />;
  }

  return (
    <AppTheme {...props} themeComponents={xThemeComponents}>
      <CssBaseline enableColorScheme />
      <AskRuntime host={askHost}>{(ask) => (
      <Box sx={{ display: 'flex' }}>
        <SideMenu
          ws={ws}
          workspaces={workspaces}
          onWsChange={setWs}
          page={page}
          onNavigate={navigate} params={params}
          session={auth.session}
          onSignOut={onSignOut}
        />
        <AppNavbar
          page={page}
          onNavigate={navigate} params={params}
          ws={ws}
          workspaces={workspaces}
          onWsChange={setWs}
          cal={cal}
          rangeKey={rangeKey}
          custom={custom}
          onRangeChange={setRangeKey}
          onCustomApply={onCustomApply}
          compare={compare}
          onCompareChange={onCompareChange}
          showCompare={COMPARE_PAGES.includes(page)}
          dateScoped={dateScoped} onSignOut={auth.session ? onSignOut : undefined}
        />
        {/* Main content */}
        <Box
          component="main"
          sx={(theme) => ({
            flexGrow: 1,
            backgroundColor: theme.vars
              ? `rgba(${theme.vars.palette.background.defaultChannel} / 1)`
              : alpha(theme.palette.background.default, 1),
            overflow: 'auto',
          })}
        >
          <Stack
            aria-busy={roomPending}
            spacing={2}
            sx={{
              alignItems: 'center',
              mx: 3,
              pb: { xs: phonePad(ask), md: 5 }, // phones: clear of the bottom bar (blocks/PhoneBar) and the Ask chip
              mt: { xs: 8, md: 0 },
            }}
          >
            <Header
              rangeKey={rangeKey}
              custom={custom}
              compare={compare}
              onRangeChange={setRangeKey}
              onCustomApply={onCustomApply}
              onCompareChange={onCompareChange}
              showCompare={COMPARE_PAGES.includes(page)}
              page={page}
              cal={cal}
              onNavigate={navigate}
              dateScoped={dateScoped}
              liveHealthy={liveHealthy}
              ws={ws}
              askOn={Boolean(ask)}
              pages={view.pages}
              homeLabels={homeLabels}
            />
            {authed && ws && <AccountBanner ws={ws} />}
            {/* Home says it in its own freshness line and failed notice instead. */}
            {connLost && page !== 'home' && <ConnBanner asOf={asOf} />}
            {wsRefusedOn && wsRefusedOn === ws && (
              <ConnBanner>{`You don't have access to the site in that link. Showing ${view.name ?? 'one of your sites'} instead.`}</ConnBanner>
            )}
            <PromoNotice ws={ws} onNavigate={navigate} mayBill={mayBill} />
            {/* A meter at 80% or past its limit, a replay pause, a failed payment (spec §5.5, §5.7). */}
            <QuotaBanner ws={ws} page={page} authed={authed} onNavigate={navigate} mayBill={mayBill} />
            {tabsFor(page) && <PlaceTabs tabs={tabsFor(page)} page={page} onNavigate={navigate} label={placeOf(page).label} />}
            <RoomProgress pending={roomPending} />
            {/* C8: a refresh that failed behind numbers on screen says so, on every room. */}
            <RefreshTrouble hidden={connLost && page !== 'home'} />
            <RoomSwitch
              page={page}
              shared={shared}
              ws={ws}
              view={view}
              rangeKey={rangeKey}
              compare={compare}
              params={params}
              live={live}
              home={{ liveStale, onRetry: summaryRetry, controls: homeControls, refusal: summaryRefusal }}
              summaryStatus={summaryStatus}
              ask={ask}
              askInsights={askInsights}
              askInsightsError={askInsightsError}
              feed={feed}
              pins={pins} projects={projects}
              navigate={navigate}
            />
          </Stack>
        </Box>
        {/* CVL-661 Ask S10: the pane on every page, hidden on #/ask (the full view). None with Ask off. */}
        {ask && <AskPane
          ask={ask} ws={reads.ws} page={page} range={askRange} dateScoped={dateScoped} insights={askInsights}
          onNavigate={navigate}
          disabledReason={ask.serviceDown ? 'The connect service is not answering right now.' : 'Ask answers for the workspace owner only right now.'}
        />}
      </Box>
      )}</AskRuntime>
    </AppTheme>
  );
}
