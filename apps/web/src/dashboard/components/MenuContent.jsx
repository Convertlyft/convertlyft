import { memo } from 'react';
import PropTypes from 'prop-types';
import Chip from '@mui/material/Chip';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import ListSubheader from '@mui/material/ListSubheader';
import Tooltip from '@mui/material/Tooltip';
import { NAV_HEADING_SX } from './navHeading';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import HomeRoundedIcon from '@mui/icons-material/HomeRounded';
import AnalyticsRoundedIcon from '@mui/icons-material/AnalyticsRounded';
import MonitorHeartRoundedIcon from '@mui/icons-material/MonitorHeartRounded';
import SettingsRoundedIcon from '@mui/icons-material/SettingsRounded';
import AppsRoundedIcon from '@mui/icons-material/AppsRounded';
import FilterAltRoundedIcon from '@mui/icons-material/FilterAltRounded';
import PlayCircleOutlineRoundedIcon from '@mui/icons-material/PlayCircleOutlineRounded';
import LightbulbRoundedIcon from '@mui/icons-material/LightbulbRounded';
import TrendingUpRoundedIcon from '@mui/icons-material/TrendingUpRounded';
import DescriptionRoundedIcon from '@mui/icons-material/DescriptionRounded';
import SummarizeRoundedIcon from '@mui/icons-material/SummarizeRounded';
import SpaceDashboardRoundedIcon from '@mui/icons-material/SpaceDashboardRounded';
import { useLiveJson } from '../internals/useLiveJson';
import { useSeoReportsOn } from '../internals/seoReportsOn';
import { useDeskOn } from '../internals/deskOn';
import { prefetchRoom } from './roomTable';
import { useTodoCount } from '../internals/todoCount';
import { LIVE_POLL_MS, compactNumber, fullNumber } from '../internals/liveFormat';
import { askEnabled } from '../internals/askSwitch';
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded';
import { askPaneStore, useAskPaneHere } from '../internals/askPaneStore';
import { paneVisible } from '../internals/askPane';
import RoomNav from '../seo/room/RoomNav';
import { useLongJobWatch } from '../seo/room/longJobs';
import { SEVERITIES, tinted } from '../internals/severity';
import { badgeText, needsYouLabel } from '../internals/errorsBadge';
import { badgeCountOf, badgeLabel } from '../internals/pageTypesBadge';
import { usePageTypeAnswers } from '../internals/pageTypesAnswers';
import { GROUPS as GROUP_NAMES, ROOMS, SEO_ACTION, SEO_ROOM, WORK } from '../../../../../packages/db/src/owner-words';
import { PHONE_PLACES, PLACES, placeOf } from '../internals/places';
import PlanChip from './upgrade/PlanChip';

// The sidebar (CVL-388 S7): the 8 places + Settings from internals/places.js, grouped as the
// owner picked (Look C): Home and What to do on top, then Visitors, Problems, Grow, and the two
// set-up places at the foot. A place stays selected on every page inside it (its tabs).
// Exported for Home's "Where to look" panel (internals/home-guide.js).
// Components, not elements: icon JSX between keys reads as owner copy to the glossary guard.
const ICONS = {
  home: HomeRoundedIcon, reviews: SummarizeRoundedIcon, insights: LightbulbRoundedIcon, desk: SpaceDashboardRoundedIcon, analytics: AnalyticsRoundedIcon,
  funnels: FilterAltRoundedIcon, sessions: PlayCircleOutlineRoundedIcon, health: MonitorHeartRoundedIcon,
  seo: TrendingUpRoundedIcon, 'seo-reports': DescriptionRoundedIcon, 'connected-apps': AppsRoundedIcon, settings: SettingsRoundedIcon,
};
const iconOf = (place) => { const Icon = ICONS[place]; return <Icon />; };
// Each badge rides on the place that holds its room: Home's people on the site now (Live is
// Home's tab until S10's chip), What to do's Fix count, Site health's "needs you" errors,
// Your pages' unsorted pages (on Settings since CVL-388 S15b), SEO's waiting dot.
const BADGES = { home: 'live', insights: 'insights', health: 'errors', settings: 'page-types', seo: 'seo' };
const itemOf = (p) => ({
  text: p.label, icon: iconOf(p.place), page: p.place, badge: BADGES[p.place], when: p.when ?? null,
  // `subNav`: the SEO room's areas nest under its item rather than in a second rail (S26).
  ...(p.place === 'seo' ? { subNav: RoomNav } : {}),
});
/** CVL-540: the SEO reports item only while seo_reports is on; every other item always. */
export const menuItemShown = (item, seoReportsOn) => item.page !== 'seo-reports' || seoReportsOn === true;
const byGroup = (g) => PLACES.filter((p) => (p.group ?? null) === g).map(itemOf);
export const GROUPS = [
  { title: null, items: byGroup(null) },
  { title: GROUP_NAMES.visitors, items: byGroup('visitors') },
  { title: GROUP_NAMES.problems, items: byGroup('problems') },
  { title: GROUP_NAMES.grow, items: byGroup('grow') },
];
const secondaryListItems = byGroup('setup');
// The phone's bottom bar (blocks/PhoneBar, drawn by AppNavbar): the same places, icons and words.
export const PHONE_ITEMS = PHONE_PLACES.map((id) => PLACES.find((p) => p.place === id)).map((p) => ({ page: p.place, label: p.label, icon: iconOf(p.place) }));

// The one list of pages there is: every place's tabs and pages, plus the rooms outside any place
// (Try a change; Ask while it is on). The Ctrl+K palette builds its Pages group from this
// (components/Search.jsx), so no room is unreachable while its place is being rebuilt.
export const NAV_PAGES = [
  // CVL-540: SEO reports is left out: it is a place only while seo_reports is on (the sidebar asks the server).
  // CVL-916: AI at work too: it is a place only on a site whose switch is on, and this list is not per site.
  ...PLACES.filter((p) => p.place !== 'seo-reports' && p.place !== 'desk').flatMap((p) => (p.tabs ? p.tabs.map(([page, label]) => ({ label, page })) : [{ label: p.label, page: p.place }])),
  ...(askEnabled() ? [{ label: WORK.ask, page: 'ask' }] : []),
  { label: ROOMS.live.menu, page: 'live' }, // S10: opened from Home's chip; still found by search
  { label: ROOMS.swaps.menu, page: 'swaps' },
];

// Read by a screen reader, not seen: the number alone means nothing out loud.
const VISUALLY_HIDDEN = {
  position: 'absolute', width: '1px', height: '1px', p: 0, m: '-1px',
  overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0,
};

export function ItemBadge({ kind, liveCount, fixCount, needsYou, pageTypesNeedYou, seoWaiting = false, seoReady = false }) {
  // S4 (owner ruling 2026-10-15 Q5): SEO waits for one answer (which country) — a quiet amber dot, no number.
  if (kind === 'seo' && Boolean(seoWaiting)) {
    return (
      <Box component="span" sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: SEVERITIES.warn.color, display: 'inline-block', flexShrink: 0 }}>
        <Box component="span" sx={VISUALLY_HIDDEN}>{SEO_ROOM.waitingForYou}</Box>
      </Box>
    );
  }
  // CVL-482 1.11 (owner Q8): a brief made with one press is ready and the owner was elsewhere — a quiet blue dot.
  if (kind === 'seo' && Boolean(seoReady)) {
    return (
      <Box component="span" data-seo-ready="" sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'primary.main', display: 'inline-block', flexShrink: 0 }}>
        {/* CVL-482 3.6: or a crawl (useLongJobWatch answers which). */}
        <Box component="span" sx={VISUALLY_HIDDEN}>{seoReady === 'crawl' ? SEO_ACTION.crawlReadyDot : SEO_ACTION.briefReadyDot}</Box>
      </Box>
    );
  }
  // `pageTypesNeedYou` from /page-types-badge (apps/web/page-types-sql.mjs): Needs-you pages a visitor
  // reached in the last 30 days, less the ones answered since (pageTypesAnswers.js). The same amber
  // chip as the Errors badge; its hidden label names the window, since the sidebar has no picker.
  if (kind === 'page-types' && pageTypesNeedYou > 0) {
    return (
      <Chip
        size="small"
        label={
          <>
            <span aria-hidden="true">{badgeText(pageTypesNeedYou)}</span>
            <Box component="span" sx={VISUALLY_HIDDEN}>{badgeLabel(pageTypesNeedYou)}</Box>
          </>
        }
        sx={{ height: 18, fontSize: 11, ...tinted(SEVERITIES.warn.color) }}
      />
    );
  }
  // `needsYou` from /errors-badge (apps/web/errors-sql.mjs ERRORS_BADGE_SQL) —
  // never a lane added to it here: the unknown lane asks, it does not count
  // (spec §4.3). Amber: "needs you" is a warning, not a breakage (voice law). It caps at
  // "99+"; the hidden label says the full number (Errors list redesign, brief.json change 3).
  if (kind === 'errors' && needsYou > 0) {
    return (
      <Chip
        size="small"
        label={
          <>
            <span aria-hidden="true">{badgeText(needsYou)}</span>
            <Box component="span" sx={VISUALLY_HIDDEN}>{needsYouLabel(needsYou)}</Box>
          </>
        }
        sx={{ height: 18, fontSize: 11, ...tinted(SEVERITIES.warn.color) }}
      />
    );
  }
  // Only the red count. An owner needs "how many things are broken", not a
  // total that a handful of Note lines can inflate into noise.
  if (kind === 'insights' && fixCount > 0) {
    return (
      <Chip
        size="small"
        label={fixCount}
        sx={{ height: 18, fontSize: 11, ...tinted(SEVERITIES.broken.color) }}
      />
    );
  }
  if (kind === 'live' && liveCount > 0) {
    return (
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
        <Box sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: SEVERITIES.win.color }} />
        {/* Compact above 999, as Live's own card is; the full number on hover. */}
        <Chip size="small" label={compactNumber(liveCount)} title={fullNumber(liveCount)} sx={{ height: 18, fontSize: 11 }} />
      </Stack>
    );
  }
  return null;
}


// C4: pointing at or tabbing to a room starts fetching its chunk, so the click finds it here.
const warm = (page) => () => { prefetchRoom(page).catch(() => {}); }; // a failed fetch is retried on the click
const roomIntent = (page) => (page ? { onMouseEnter: warm(page), onFocus: warm(page) } : {});

// L10: one sidebar item, memoised, given only its own badge's count. A room switch redraws the two
// items whose selection changed and a badge poll redraws its own item (the whole list used to redraw:
// about 19% of a warm switch's render time, profiled 2026-10-14). `onNavigate` is Dashboard's
// stable `navigate`; `params` reaches only the selected item that nests screens.
const BADGE_PROP = { live: 'liveCount', insights: 'fixCount', errors: 'needsYou', 'page-types': 'pageTypesNeedYou', seo: 'seoWaiting' };
// Owner, 17 Nov: on AI at work the menu folds to its icons (SideMenu.jsx). Folded, an item is its icon alone, named
// for a screen reader and on hover, its badge on the icon's corner; the SEO room's screens are not nested under it.
const MINI_ITEM_SX = { justifyContent: 'center', px: 0, minHeight: 36, position: 'relative', '& .MuiListItemIcon-root': { minWidth: 0 }, '& .MuiListItemIcon-root .MuiSvgIcon-root': { width: 20, height: 20 } }; // the theme's 1rem, a size up
const MINI_BADGE_SX = { position: 'absolute', top: 1, right: 1, display: 'flex', alignItems: 'center', gap: 0.25, transform: 'scale(.72)', transformOrigin: 'top right', pointerEvents: 'none' };
const MINI_GROUP_SX = { borderTop: '1px solid', borderColor: 'divider', mt: 0.5, pt: 0.5 };
/** An item's button, folded or whole. */
function itemButton({ text, icon, mini, badge, ...props }) {
  const button = (
    <ListItemButton {...props} {...(mini ? { 'aria-label': text, sx: MINI_ITEM_SX } : {})}>
      <ListItemIcon>{icon}</ListItemIcon>
      {mini ? (badge ? <Box component="span" sx={MINI_BADGE_SX}>{badge}</Box> : null) : <><ListItemText primary={text} />{badge}</>}
    </ListItemButton>
  );
  return mini ? <Tooltip title={text} placement="right">{button}</Tooltip> : button;
}
const NavItem = memo(function NavItem({ item, selected, onNavigate, count = 0, params = null, ready = false, mini = false }) {
  return (
    <ListItem disablePadding sx={{ display: 'block' }}>
      {itemButton({
        text: item.text, icon: item.icon, mini, selected,
        badge: item.badge ? <ItemBadge kind={item.badge} {...{ [BADGE_PROP[item.badge]]: count }} seoReady={ready} /> : null,
        onClick: item.page ? () => onNavigate(item.page) : undefined,
        ...roomIntent(item.page),
      })}
      {/* A room with screens of its own nests them here, under its
          own rail item (S26). The room supplies the component;
          this list renders whatever the item declares. */}
      {item.subNav && selected && !mini ? <item.subNav params={params} onNavigate={onNavigate} /> : null}
    </ListItem>
  );
});
NavItem.propTypes = { item: PropTypes.object.isRequired, selected: PropTypes.bool, onNavigate: PropTypes.func, count: PropTypes.number, params: PropTypes.object, ready: PropTypes.oneOfType([PropTypes.bool, PropTypes.string]), mini: PropTypes.bool };

export default function MenuContent({ page, onNavigate, ws, params, livePoll = true, onAsk = () => askPaneStore.set(true), mini = false }) {
  // CVL-770 (owner 3 Nov): Ask has a place in the menu wherever its pane is here (Ask on for this site); it opens the
  // pane, whatever room is open. "Open full view" in the pane shows only where The Chat answers. Not on the full Ask
  // page: the pane is never shown there, so pressing it would only leave the pane set to open itself in the next
  // room (R2-7, as AskOpenButton guards; Ask Lead's pre-review).
  const askHere = useAskPaneHere() && paneVisible(page);
  // The Live badge polls on Live's own cadence and counts with Live's own
  // definition (internals/liveStaleness.js: real visits in the last 5 minutes,
  // bots left out). Read once, it went on showing a person long after they
  // left and never showed the next one.
  // C2 (SPEED-SCALE-BUILD): not on the Live page, which polls the same read
  // itself, and not while this menu is hidden (the phone layout hides it).
  // C25: the count comes from /live's `now` (the same rule, counted on the server): one small
  // number per poll instead of the 60-row list. Home and the first-visit check read /live too, each
  // its own way; the server's 10-second cache answers all of them with one query.
  const pollLive = Boolean(ws) && livePoll && page !== 'live';
  const { data: liveData, error: liveError } = useLiveJson(pollLive ? `/live?ws=${ws}` : null, { every: LIVE_POLL_MS });
  // The place the page is in: a place stays selected on every one of its tabs.
  const here = placeOf(page)?.place ?? null;
  // No dates on purpose: Q9's "needs you" is the STORED status — new, escalating
  // or came back — which the lifecycle sweep ages (new becomes ongoing after 7
  // days), so it clears itself. Tying it to the room's date picker would let a
  // short range hide a came-back issue. Its own endpoint counts it off
  // issue_groups alone; the whole room is not run to draw one number.
  const { data: errorsData } = useLiveJson(ws ? `/errors-badge?ws=${ws}` : null);
  // A failed read is not a count: the badge goes dark, as Live says "Not updating".
  const liveCount = liveError ? 0 : Number(liveData?.now ?? 0);
  // CVL-388 S9: What to do's count is the to-do engine's open To do (internals/todoCount.js).
  const fixCount = useTodoCount(ws);
  const needsYou = Number.isInteger(errorsData?.needsYou) ? errorsData.needsYou : 0;
  // The Page types badge: its own read, with the room's fresh answers taken off at once.
  const { data: pageTypesData } = useLiveJson(ws ? `/page-types-badge?ws=${ws}` : null);
  const pageTypesNeedYou = badgeCountOf(pageTypesData, usePageTypeAnswers(ws));

  // S4: the SEO chain waiting on the owner's country answer.
  const { data: seoFlow } = useLiveJson(ws ? `/seo/flow?ws=${ws}` : null);
  const seoWaiting = (seoFlow?.steps ?? []).some((x) => x.status === 'waiting');
  // CVL-540: SEO reports is in the menu only while seo_reports is on, asked once per site per page load.
  const seoReportsOn = useSeoReportsOn(ws);
  const seoShown = (item) => menuItemShown(item, seoReportsOn);
  const counts = { live: liveCount, insights: fixCount, errors: needsYou, 'page-types': pageTypesNeedYou, seo: seoWaiting ? 1 : 0 };
  // CVL-482 1.11: a brief made with one press (3.6: or a crawl), watched from here (every page has this menu) until it is ready.
  // CVL-519: a place with `when` shows once its read answers (Site reviews: /connect/reviews is 404 while its switch is off).
  const { data: reviewsData } = useLiveJson(ws ? `/connect/reviews?ws=${ws}` : null);
  // CVL-916: AI at work shows once its switch read says on, asked once per site per page load (internals/deskOn.js).
  const deskOn = useDeskOn(ws);
  const shown = { reviews: Boolean(reviewsData), desk: deskOn === true };
  const seoReady = useLongJobWatch(ws, (j) => onNavigate?.('seo', j.kind === 'crawl' ? { view: 'audit' } : { view: 'opportunities', tab: 'brief', brief: j.keyword, ...(j.page ? { lock: j.page } : {}), ...(j.market ? { market: j.market } : {}) }));
  return (
    <Stack sx={{ flexGrow: 1, p: 1, justifyContent: 'space-between' }}>
      <Box>
        {GROUPS.map((group) => (
          <List
            key={group.title ?? 'top'}
            dense
            sx={mini && group.title ? MINI_GROUP_SX : undefined}
            subheader={
              group.title && !mini ? (
                <ListSubheader sx={NAV_HEADING_SX}>
                  {group.title}
                </ListSubheader>
              ) : null
            }
          >
            {group.items.filter((item) => seoShown(item) && (!item.when || shown[item.when])).map((item) => {
              const selected = item.page === here;
              return (
                <NavItem
                  key={item.text}
                  item={item}
                  selected={selected}
                  onNavigate={onNavigate}
                  count={counts[item.badge]}
                  ready={item.badge === 'seo' && seoReady}
                  params={item.subNav && selected ? params : null}
                  mini={mini}
                />
              );
            })}
            {group.title === null && askHere ? (
              <ListItem disablePadding sx={{ display: 'block' }}>
                {itemButton({ text: WORK.ask, icon: <AutoAwesomeRoundedIcon fontSize="small" />, mini, 'data-nav-ask': '', onClick: onAsk })}
              </ListItem>
            ) : null}
          </List>
        ))}
      </Box>
      <List dense sx={mini ? MINI_GROUP_SX : undefined}>
        {secondaryListItems.map((item) => (
          <NavItem key={item.text} item={item} selected={item.page === here} onNavigate={onNavigate} count={counts[item.badge]} mini={mini} />
        ))}
      </List>
      {/* CVL-388 S38: the plan's name and Upgrade, above the identity footer (and at the phone menu's foot). Not on the
          folded menu: it has no room for words. */}
      {mini ? null : <PlanChip ws={ws} />}
    </Stack>
  );
}

MenuContent.propTypes = {
  onNavigate: PropTypes.func,
  page: PropTypes.string,
  ws: PropTypes.string,
  // The route's own params, so the SEO item can nest the open area's screens.
  params: PropTypes.object,
  livePoll: PropTypes.bool,
  /** CVL-770: what the menu's Ask does (open the pane); the phone drawer also closes itself first. */
  onAsk: PropTypes.func,
  /** Owner, 17 Nov: folded to its icons (AI at work only; SideMenu.jsx). */
  mini: PropTypes.bool,
};
