import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import useMediaQuery from '@mui/material/useMediaQuery';
import Copyright from '../../internals/components/Copyright';
import { ROOM_ROOT_SX, RoomSkeleton, useUndoToast } from './kit';
import FirstRunStrip from './FirstRunStrip';
import { PLACES, PLACE_ROWS, VIEW_LABELS, navItemOf, placeOf, roomRoute, roomViewOf, sectionTabsOf } from './nav';
import PlaceTabs from '../../blocks/PlaceTabs';
import { SEO_ROOM as W } from '../../../../../../packages/db/src/owner-words';
import { useRoomRead } from './api';
import { lastSeen, publishRoom } from './store';
import Dashboard from './screens/Dashboard';
import Keywords from './screens/Keywords';
import KeywordDetail from './screens/KeywordDetail';
import Competitors from './screens/Competitors';
import Opportunities from './screens/Opportunities';
import RankTracking from './screens/RankTracking';
import SiteAudit from './screens/SiteAudit';
import Indexing from './screens/Indexing';
import Drafts from './screens/Drafts';
import Research from './screens/Research';
import Settings from './screens/Settings';
import Wizard from './screens/Wizard';
import { ScanClaim } from './screens/audit/CrawlKeep';
import MarketBar from './MarketBar';
import { RefusalBanner, RoomTapRule, SeoLayers } from './action';
import { useSeoRoomUse } from './useEvent';
import { setupProgress } from './setup-state';

const SCREENS = {
  dashboard: Dashboard, keywords: Keywords, keyword: KeywordDetail, competitors: Competitors, opportunities: Opportunities,
  rank: RankTracking, audit: SiteAudit, indexing: Indexing, drafts: Drafts, research: Research, domain: Research, backlinks: Research, ai: Research,
  settings: Settings, setup: Wizard,
};

/**
 * SEO ROOM REBUILD (PRD 2026-10-07) — the room. One root at the header's width;
 * the screen is chosen by `view` (legacy `area`/`tab` keys land on their new
 * homes, nav.js); every screen gets the same props:
 *   { ws, params, view, tab, room, tick, refresh, go(view, extra), setParams(extra), toast(message, undo) }
 * Filters, sort, page and the open item live in the URL (setParams), so a
 * screen is shareable and Back-safe.
 */
export default function SeoRoom({ ws, params = {}, onNavigate, onWsChange = null, siteComing = false, seat = null, inPane = false }) {
  const [tick, setTick] = React.useState(0);
  const refresh = React.useCallback(() => setTick((t) => t + 1), []);
  // CVL-482 3.4 review 4: the badge counts the room's market (the list's), so the read names it.
  const roomRead = useRoomRead('room', ws, { since: lastSeen(), market: params.market }, tick);
  const room = roomRead.data;
  // CVL-872 (BL's nit): Buy more pages is the Owner's (the checkout's own gate: the Owner itself, not the Billing right),
  // so any other seat's screens read the room as one where no pack is sold: no button, and no line that names one.
  const screenRoom = React.useMemo(() => (room?.pack && seat?.role !== 'owner' ? { ...room, pack: null } : room), [room, seat?.role]);
  // CVL-500 B: the room routes on the set-up's real work (setup-state.js), not wizard.done alone; the rail's
  // "Set up SEO n/5" counts the steps really done.
  const progress = setupProgress(room);
  React.useEffect(() => {
    if (room) publishRoom({ badges: room.badges, wizard: { step: progress.count, done: progress.done }, allowances: room.allowances ?? null });
  }, [room]); // eslint-disable-line react-hooks/exhaustive-deps -- progress is room's
  const { view, tab } = roomViewOf(params, { wizardDone: progress.done });
  const go = React.useCallback((next, extra = {}) => onNavigate?.('seo', roomRoute(params, next, extra)), [onNavigate, params]);
  const setParams = React.useCallback(
    (extra) => {
      const next = { ...params, view, ...extra };
      delete next.area;
      for (const k of Object.keys(next)) if (next[k] == null || next[k] === '') delete next[k];
      onNavigate?.('seo', next);
    },
    [onNavigate, params, view],
  );
  const [toastNode, toast] = useUndoToast();
  // CVL-482 1.11: one event counts phone against computer use of the room (no personal data).
  useSeoRoomUse(useMediaQuery((t) => t.breakpoints.down('sm')));
  const Screen = SCREENS[view] ?? Dashboard;
  // CVL-482 3.1 (owner Q7, #1257's app-11/12): the four tabs on top; a tab's own row under them; Research and Site
  // audit keep theirs below that.
  const place = placeOf(view);
  const lit = view === 'keyword' ? 'keywords' : navItemOf(view);
  const placeRow = PLACE_ROWS[place] ?? [];
  const tabs = sectionTabsOf(view);
  // The rail's badge rides on the tabs now. CVL-482 3.4 (owner Q10): ONE badge, Content briefs' "your turn" (at most 5).
  const badged = (label, n) => (n > 0 ? <Box component="span">{label} <Box component="span" aria-label={`${n} your turn`} sx={{ fontSize: 12, px: 0.75, borderRadius: 1, bgcolor: 'action.selected' }}>{n}</Box></Box> : label);
  const BADGE = { opportunities: 'opportunities' };
  // Keyed by the row's tabs: a row that changes is drawn afresh, so the underline never stays on the old one. On a
  // phone a row wraps rather than hiding a tab off the side, each tab 44 px tall (owner Q8).
  const rowTab = (row, value, label) => (
    <Tabs data-room-row="" key={row.map((t) => t.view).join(',')} value={value} onChange={(_, v) => go(v)} aria-label={label}
      sx={{ minHeight: 36, mb: 2, borderBottom: 1, borderColor: 'divider', '& .MuiTabs-list': { flexWrap: { xs: 'wrap', sm: 'nowrap' } }, '& .MuiTabs-indicator': { display: { xs: 'none', sm: 'block' } }, '& .Mui-selected': { boxShadow: { xs: 'inset 0 -2px 0 currentColor', sm: 'none' } } }}>
      {row.map((t) => <Tab key={t.view} value={t.view} label={BADGE[t.view] ? badged(t.label, room?.badges?.[BADGE[t.view]] ?? 0) : t.label} sx={{ minHeight: { xs: 44, sm: 36 }, minWidth: { xs: 0, sm: 90 }, px: { xs: 1.25, sm: 2 }, py: 0.5, textTransform: 'none' }} />)}
    </Tabs>
  );
  return (
    <SeoLayers>
    <Box sx={ROOM_ROOT_SX} data-seo-room="">
      <RoomTapRule />
      <Box component="section" aria-label={`SEO › ${VIEW_LABELS[view] ?? 'Dashboard'}`}>
        {room ? <MarketBar view={view} room={room} params={params} setParams={setParams} /> : null}
        {/* CVL-482 1.11 (owner Q8): a refused press says the real reason and one next step here, above the screen. */}
        {/* review #7: in a pane the desk shows the refusal, once */}
        {inPane ? null : <RefusalBanner />}
        {/* Owner ruling 2026-10-15 Q6: Indexing sits under Site audit, Domain / Backlinks / AI under Research, and
            SEO settings open from Overview's "Country & devices" button, not the menu. */}
        {/* Every screen, the wizard too (the rail no longer lists them); on the wizard no tab is lit. */}
        {/* CVL-942: inside an AI at work pane the pane's title names the screen; the menus and the footer stay out */}
        {inPane ? null : <>
        <Box sx={{ mb: 2 }} key={`places:${view === 'setup' ? 'setup' : place}`}>
          <PlaceTabs wrap tabs={PLACES.map(([p, l]) => [p, BADGE[p] ? badged(l, room?.badges?.[BADGE[p]] ?? 0) : l])} page={view === 'setup' ? false : place} onNavigate={(p) => go(p)} label="SEO" />
        </Box>
        {placeRow.length ? rowTab(placeRow, placeRow.some((t) => t.view === lit) ? lit : placeRow[0].view, VIEW_LABELS[place]) : null}
        {tabs.length ? rowTab(tabs, view, VIEW_LABELS[tabs[0].view]) : null}
        </>}
        {view === 'dashboard' && room && progress.done ? (
          <Stack direction="row" sx={{ justifyContent: 'flex-end', mb: 1 }}>
            {/* CVL-482 3.6 (inventory: label mismatch): it opens Settings at Site & market, the country and devices. */}
            <Button size="small" variant="outlined" onClick={() => go('settings', { tab: 'site' })}>{W.countryDevices}</Button>
          </Stack>
        ) : null}
        {view === 'setup' ? null : <FirstRunStrip ws={ws} onDone={refresh} />}
        {/* CVL-733: drawn hidden before its site is known (RoomSwitch), the screen would only be redrawn once the room
            read starts, so it is not drawn at all. */}
        {!room && (roomRead.loading || siteComing) ? <RoomSkeleton /> : (
          <Screen ws={ws} params={params} view={view} tab={tab} room={screenRoom ?? {}} tick={tick} refresh={refresh} go={go} setParams={setParams} toast={toast} />
        )}
      </Box>
      <ScanClaim ws={ws} onWsChange={onWsChange} onClaimed={refresh} toast={toast} />
      {toastNode}
      {inPane ? null : <Copyright sx={{ my: 4 }} />}
    </Box>
    </SeoLayers>
  );
}

SeoRoom.propTypes = { ws: PropTypes.string.isRequired, params: PropTypes.object, onNavigate: PropTypes.func, onWsChange: PropTypes.func, siteComing: PropTypes.bool, seat: PropTypes.shape({ role: PropTypes.string }), inPane: PropTypes.bool };
