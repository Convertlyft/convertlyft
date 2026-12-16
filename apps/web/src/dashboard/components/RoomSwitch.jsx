import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import MainGrid from './MainGrid';
import SurfaceSkeleton from '../internals/components/Skeletons';
import { retryFailedRooms } from '../internals/lazyRoom';
import { askPaneStore } from '../internals/askPaneStore';
import { mayUse } from '../internals/seat';
import WhatCountsHost from './what-counts/WhatCountsHost';
// C4: every room but Home is its own chunk (roomTable.js).
import {
  DETAIL_COLUMN_FROM,
  AnalyticsGrid,
  AnalyticsPage,
  AskGrid,
  BillingGrid,
  ChannelsGrid,
  ConnectedAppsGrid,
  DestinationsGrid,
  DeveloperGrid,
  DigestsGrid,
  ErrorsGrid,
  FrictionGrid,
  FunnelsGrid,
  HeatmapGrid,
  WhatToDo,
  InstallGrid,
  IssueDetail,
  LiveGrid,
  DeskPage,
  LookCSample,
  NotificationsPage,
  ReviewsPage,
  PageDetail,
  PageTypesGrid,
  ReplaysGrid,
  SeoRoom,
  SeoReportsGrid,
  SessionsGrid,
  SettingsGrid,
  SetupWizard,
  SwapsGrid,
} from './roomTable';

/**
 * WHICH ROOM IS ON SCREEN. Lifted out of `Dashboard.jsx` when the four rooms
 * carried over from `apps/web-w7` pushed that file past the 500-line limit
 * `apps/web/tests/polish-guard.test.ts` enforces — the shell and the routing
 * table are two jobs, and this is the one that grows every time a room is added.
 *
 * THE DEFAULT IS `AnalyticsGrid`, and it is a real default rather than a
 * fallthrough: it renders `variant={page}` and serves the several analytics
 * surfaces that differ only by which slice they read. That is also why a new
 * room MUST be listed here — an unlisted page silently renders analytics
 * instead of a 404, which is how a broken nav link hides.
 */
// C4: a room opened cold (a deep link, or before its chunk arrived) shows the
// page skeleton in its own place. A room switch is a transition in the shell
// (Dashboard.jsx startRoomTransition), so a switch keeps the previous room on
// screen instead of reaching this fallback.
export default function RoomSwitch(props) {
  // S9-4: a new room opens at its top — after the commit, so a closing phone sheet's scroll restore cannot undo
  // it. A to-do reopened by Back (?focus=) is left to What to do, which scrolls to its row.
  const detailColumn = useMediaQuery(useTheme().breakpoints.up(DETAIL_COLUMN_FROM), { noSsr: true });
  React.useLayoutEffect(() => {
    if (!props.params?.focus) [document.querySelector('main'), window].forEach((el) => el?.scrollTo?.(0, 0));
  }, [props.page]); // eslint-disable-line react-hooks/exhaustive-deps
  // CVL-733: a link with no ?ws has no site until the workspace list lands and the route settles after it
  // (Dashboard.jsx settleRoute, a transition). A room shown before that read for no site (ws=null), then was torn down
  // and drawn again for the site, so what was typed or pressed in it meanwhile was lost, or sent for no site (a trial
  // asked with ws null). Until the route names the site the room is drawn HIDDEN behind the skeleton: its chunk and
  // first render overlap the list's wait, but none of its effects (its reads) run, so it shows once, for the site.
  // Home paints with no wait (C4); a list that failed, or holds no site, shows the room as before. A room may read
  // `siteComing` to draw only its skeleton meanwhile, when its screen would be redrawn for the site anyway (SeoRoom).
  const { rosterStatus, workspaces } = props.shared ?? {};
  const waitsForSite = !props.ws && props.page !== 'home' && (rosterStatus === 'loading' || (rosterStatus === 'ok' && workspaces?.length > 0));
  const skeleton = <Box data-room-loading="" sx={{ width: '100%' }}><SurfaceSkeleton /></Box>;
  // CVL-764: the Suspense sits INSIDE the Activity. A room left while hidden and still loading has its boundary
  // deleted; when the chunk lands React pings the nearest boundary, and on a deleted Activity it reads
  // stateNode._retryCache with stateNode null (React 19.2.8–19.3.1 pageerror). A Suspense there guards that read.
  return (
    <>
      <RoomBoundary key={props.page}>
        {waitsForSite ? skeleton : null}
        <React.Activity mode={waitsForSite ? 'hidden' : 'visible'}>
          <React.Suspense fallback={skeleton}>
            <Room {...props} shared={waitsForSite ? { ...props.shared, siteComing: true } : props.shared} />
          </React.Suspense>
        </React.Activity>
      </RoomBoundary>
      {/* CVL-388 S15b: one Page detail, from any room — the route's ?page= opens it over the room; closing drops it.
          Traffic › Pages on a wide screen draws it as its own column instead (app-04), so no drawer there. */}
      {props.params?.page && !(detailColumn && props.page === 'analytics' && props.params.tab === 'pages') ? (
        <RoomBoundary key={`page:${props.params.page}`}>
          <React.Suspense fallback={null}>
            <PageDetail {...props.shared} path={props.params.page} onNavigate={props.navigate}
              onOpen={(p) => props.navigate(props.page, { ...props.params, page: p })}
              onClose={() => props.navigate(props.page, { ...props.params, page: undefined })} />
          </React.Suspense>
        </RoomBoundary>
      ) : null}
      {/* CVL-921 S10: "What counts as your result?", over any room too: opened from Home's note, Setup and Settings (whatCountsOpen.js). */}
      {props.ws ? <WhatCountsHost ws={props.ws} /> : null}
    </>
  );
}

// A room whose chunk did not arrive (offline, or the C3 guard already spent its
// one reload) says so in the room's own place; the sidebar and header stay, and
// Retry fetches the chunk again (lazyRoom.js never caches a failure). Keyed by
// page, so opening another room starts clean.
class RoomBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Box data-room-failed="" sx={{ width: '100%', my: 4 }}>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          Couldn&rsquo;t load this page.
        </Typography>
        <Button size="small" variant="outlined" onClick={() => { retryFailedRooms(); this.setState({ failed: false }); }} sx={{ mt: 1.5 }}>
          Retry
        </Button>
      </Box>
    );
  }
}

RoomBoundary.propTypes = { children: PropTypes.node };

/**
 * CVL-942: one page of the menu inside an "AI at work" pane. The same room as on its own page, from this table, with
 * the pane's own address: `navigate` decides whether a move stays in the pane (desk/DeskPage.jsx). No compare chip.
 */
// pu-4: page panes fill in one at a time, each in its own transition and commit, so no one freeze holds them all.
const turns = [];
let turn = null;
function nextTurn() {
  turn = turns.shift() ?? null;
  if (turn) React.startTransition(turn.go);
}
function paneTurn(go) {
  const me = { go };
  turns.push(me);
  if (!turn) nextTurn();
  // unmounted before its turn: out of the queue; during it: the next one goes
  return () => { const i = turns.indexOf(me); if (i >= 0) turns.splice(i, 1); if (turn === me) { turn = null; queueMicrotask(nextTurn); } };
}
function paneDone() { turn = null; queueMicrotask(nextTurn); }

export function RoomInPane({ page, shared, params, navigate }) {
  // pu-4 (persona round 2, 17 Nov): five page panes drawn at once held a worksheet switch for 1.6 s in one long task.
  // Each pane now draws its page as a transition: the switch paints at once, and React fills the pages in between
  // frames, so the screen does not freeze.
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => paneTurn(() => setReady(true)), []);
  React.useEffect(() => { if (ready) paneDone(); }, [ready]);
  if (!ready) return <Box data-room-loading="" sx={{ width: '100%' }}><SurfaceSkeleton /></Box>;
  return (
    <RoomBoundary key={page}>
      <React.Suspense fallback={<Box data-room-loading="" sx={{ width: '100%' }}><SurfaceSkeleton /></Box>}>
        <Room page={page} shared={{ ...shared, params, onNavigate: navigate, inPane: true }} ws={shared.ws} params={params} compare={false} navigate={navigate} />
      </React.Suspense>
    </RoomBoundary>
  );
}
RoomInPane.propTypes = { page: PropTypes.string.isRequired, shared: PropTypes.object.isRequired, params: PropTypes.object, navigate: PropTypes.func.isRequired };

function Room({
  page, shared, ws, view, rangeKey, compare, params, live, home,
  summaryStatus, ask, askInsights, askInsightsError, feed, pins, projects, navigate,
}) {
  switch (page) {
    case 'ask':
      return (
        <AskGrid
          ws={ws}
          onNavigate={navigate}
          ask={ask}
          data={askInsights}
          pins={pins}
          error={askInsightsError}
          siteName={view?.name ?? shared?.wsName ?? ''}
          feed={feed}
          projects={projects}
        />
      );
    // Plans & billing (pricing spec §5.1, owner 2026-10-11): the room the
    // owner's 2026-09-29 pause took off the product, rebuilt as the in-app
    // pricing workflow. Reached from the sidebar and from Settings.
    case 'billing':
      return <BillingGrid {...shared} />;
    case 'home':
      return (
        <MainGrid
          key={ws}
          ws={ws}
          view={view}
          summaryState={summaryStatus}
          rangeKey={rangeKey}
          compare={compare}
          live={rangeKey === 'today' ? live : null}
          liveStale={rangeKey === 'today' && Boolean(home?.liveStale)}
          onRetry={home?.onRetry}
          refusal={home?.refusal ?? null}
          controls={home?.controls ?? null}
          mayTasks={mayUse(shared?.seat ?? null, 'tasks')}
          // CVL-921 S9: the report zone is the owner's or an admin's to change (K3).
          mayZone={['owner', 'admin'].includes(shared?.seat?.role)}
          feed={feed}
          // No runtime (Ask switched off): no onAsk, so Home shows no composer
          // and no button that starts a turn.
          onAsk={ask ? (text) => {
            // The runtime is the shell's, not the page's, so the question is
            // already being answered by the time the Ask page paints.
            //
            // AND IT CARRIES `home` AS ITS DOOR (D13a). The turn lands in Ask,
            // so the page's own label would have called it `nav`; Home is a
            // different way in, and the whole point of counting doors is to
            // know which ones get used.
            // CVL-768: The Chat answers only where it is on. A site switched on per site (ours) has it off by design
            // (its routes answer 503), and a question sent there was lost on Home with nothing to show. There the pane
            // takes it and starts the turn through its own runner, /connect/ask/start, the per-site path that works.
            if (!ask.chatOn) { askPaneStore.ask(text); return; }
            navigate('ask');
            ask?.send(text, null, null, null, 'home');
          } : undefined}
        />
      );
    case 'insights':
      /* "What to do" lives HERE and nowhere else. It used to render above every
         page as that page's slice of the weekly ranked list; the owner asked
         three times for one consolidated list in one place, so the card is the
         page and the surface pickers on it are how you get back to one page's
         worth. */
      // CVL-388 S9: the to-do engine's list (WhatToDo.jsx); marks need the seat's `tasks` right.
      return (
        <WhatToDo
          ws={ws}
          onNavigate={navigate}
          params={params}
          canMark={mayUse(shared?.seat ?? null, 'tasks')}
          // The roster's visit count, so an empty list can tell "nothing
          // arrived" from "nothing was found". Unknown stays null.
          sessions={shared?.workspaces?.find((w) => w.id === ws)?.sessions ?? null}
          // Whose list it is, for "Do it with your AI". A to-do opened from elsewhere is ?focus=<id>.
          wsName={shared?.workspaces?.find((w) => w.id === ws)?.name ?? shared?.wsName ?? ''}
        />
      );
    // Analytics, redesigned (app audit 2026-09-30): its own page now. Friction
    // and Site health stay AnalyticsGrid variants, below.
    case 'analytics':
      return <AnalyticsPage {...shared} compare={compare} />;
    case 'settings':
      return <SettingsGrid {...shared} />;
    case 'funnels':
      return <FunnelsGrid {...shared} compare={compare} />;
    case 'sessions':
      return <SessionsGrid {...shared} compare={compare} />;
    // What each page is for (Page types epic, PT8): its own fixed 30 days, so no range.
    case 'page-types':
      return <PageTypesGrid {...shared} />;
    case 'live':
      return <LiveGrid {...shared} />;
    case 'errors':
      // One error's page when the route carries `issue` (Errors room Task 19), the list otherwise. Keyed
      // by the issue, so opening another one starts clean and sends whatever the last one held.
      return params?.issue ? <IssueDetail key={params.issue} {...shared} params={params} /> : <ErrorsGrid {...shared} />;
    // Friction, redesigned (app audit 2026-09-30): its own read, GET /friction.
    case 'friction':
      return <FrictionGrid {...shared} />;
    case 'heatmaps':
      return <HeatmapGrid {...shared} />;
    case 'replays':
      return <ReplaysGrid {...shared} />;
    case 'digests':
      return <DigestsGrid {...shared} />;
    case 'channels':
      return <ChannelsGrid {...shared} />;
    case 'developer':
      return <DeveloperGrid {...shared} />;
    case 'connected-apps':
      return <ConnectedAppsGrid {...shared} />;
    case 'seo':
      return <SeoRoom {...shared} />;
    case 'seo-reports': // CVL-540, shown in the menu while seo_reports is on; off, the default room as on master
      return <SeoReportsGrid {...shared} off={<AnalyticsGrid {...shared} compare={compare} variant={page} focusPath={null} />} />;
    // The four rooms carried over from apps/web-w7 (CVL, 2026-08-29).
    case 'install':
      return <InstallGrid {...shared} />;
    // Not in the sidebar: a workspace with no site address opens here, and the
    // Install room links back to it (MVP-LAUNCH S5).
    case 'setup':
      return <SetupWizard {...shared} />;
    case 'destinations':
      return <DestinationsGrid {...shared} />;
    // #7: the bell's history (app touch-ups 2026-10-11).
    case 'notifications':
      return <NotificationsPage {...shared} />;
    // CVL-519: the Site reviews page, a line under Home (G2).
    case 'reviews':
      return <ReviewsPage {...shared} />;
    // CVL-916: AI at work, the room where a job is worked through in front of the owner.
    case 'desk':
      return <DeskPage key={ws} {...shared} />;
    case 'swaps':
      return <SwapsGrid {...shared} />;
    // CVL-388 S7: the Look C sample page, fixed data, for the owner's one taste check.
    case 'look-c':
      return <LookCSample />;
    default:
      return <AnalyticsGrid {...shared} compare={compare} variant={page} focusPath={page === 'health' ? params?.path ?? null : null} />;
  }
}

Room.propTypes = {
  ask: PropTypes.object,
  askInsights: PropTypes.any,
  askInsightsError: PropTypes.any,
  feed: PropTypes.object,
  projects: PropTypes.object,
  compare: PropTypes.bool,
  // Home only: whether the Today poll is failing, the summary retry, and the
  // period controls Home repeats on top of the page at phone width.
  home: PropTypes.shape({ liveStale: PropTypes.bool, onRetry: PropTypes.func, controls: PropTypes.object, refusal: PropTypes.object }),
  live: PropTypes.any,
  navigate: PropTypes.func,
  page: PropTypes.string,
  params: PropTypes.object,
  rangeKey: PropTypes.string,
  shared: PropTypes.object,
  summaryStatus: PropTypes.string,
  view: PropTypes.object,
  ws: PropTypes.string,
};
