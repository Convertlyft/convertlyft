import PropTypes from 'prop-types';
import { styled } from '@mui/material/styles';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import Breadcrumbs, { breadcrumbsClasses } from '@mui/material/Breadcrumbs';
import NavigateNextRoundedIcon from '@mui/icons-material/NavigateNextRounded';
import { ROOMS, WORK } from '../../../../../packages/db/src/owner-words';
import { useSeoReportsOn } from '../internals/seoReportsOn';

const StyledBreadcrumbs = styled(Breadcrumbs)(({ theme }) => ({
  margin: theme.spacing(1, 0),
  [`& .${breadcrumbsClasses.separator}`]: {
    color: (theme.vars || theme).palette.action.disabled,
    margin: 1,
  },
  [`& .${breadcrumbsClasses.ol}`]: {
    alignItems: 'center',
  },
}));

// EVERY PAGE THE SIDEBAR CAN REACH NEEDS A ROW HERE. A page that is missing
// falls back to 'Home' below, so the breadcrumb names a different page than the
// one on screen — which is what the Developer page read as until 2026-08-25.
// `MenuContent` builds its sidebar from TWO lists and `developer` was only in
// the second, so the guard in apps/web/tests/developer-surface.test.ts walks
// the flattened `NAV_PAGES` rather than the groups.
export const PAGE_NAMES = {
  home: ROOMS.home.menu,
  ask: WORK.ask,
  insights: ROOMS.insights.menu,
  analytics: ROOMS.analytics.menu,
  friction: ROOMS.friction.menu,
  health: ROOMS.health.menu,
  tasks: ROOMS.tasks.menu,
  settings: ROOMS.settings.menu,
  funnels: ROOMS.funnels.menu,
  paths: ROOMS.paths.menu,
  'page-types': ROOMS.pageTypes.menu,
  sessions: ROOMS.sessions.menu,
  replays: ROOMS.sessions.menu, // one recording, opened from Recordings
  heatmaps: ROOMS.heatmaps.menu,
  errors: ROOMS.errors.menu,
  live: ROOMS.live.menu,
  digests: ROOMS.digests.menu,
  alerts: ROOMS.alerts.menu,
  channels: ROOMS.connections.menu,
  seo: ROOMS.seo.menu,
  developer: 'Developer',
  'connected-apps': ROOMS.connectedApps.menu,
  'look-c': 'Look C sample', // CVL-388 S7: the owner's taste-check page, not in the sidebar
  swaps: ROOMS.swaps.menu,
  destinations: ROOMS.destinations.menu,
  notifications: 'Notifications',
  reviews: ROOMS.reviews.menu, // CVL-519
  desk: ROOMS.desk.menu, // CVL-916
  install: 'Install',
  setup: 'Set up',
  billing: 'Plans & billing',
};

/**
 * The page's name for the trail and the phone bar. SEO reports is named only while its flag is on (CVL-580: the
 * trail read "Home › Home" there); off, #/seo-reports shows the default room, so it keeps that room's name (CVL-540).
 */
export function pageName(page, seoReportsOn) {
  if (page === 'seo-reports' && seoReportsOn) return ROOMS.seoReports.menu;
  return PAGE_NAMES[page] ?? ROOMS.home.menu;
}

export default function NavbarBreadcrumbs({ page, onNavigate, ws = null }) {
  const reportsOn = useSeoReportsOn(page === 'seo-reports' ? ws : null);
  return (
    <StyledBreadcrumbs
      aria-label="breadcrumb"
      separator={<NavigateNextRoundedIcon fontSize="small" />}
    >
      {/* #977 PRE-PASS: on Home itself the trail is just "Home", never "Home › Home". */}
      {page === 'home' ? null : (
        <Link
          component="button"
          variant="body1"
          underline="hover"
          color="inherit"
          onClick={() => onNavigate?.('home')}
        >
          {ROOMS.home.menu}
        </Link>
      )}
      <Typography variant="body1" sx={{ color: 'text.primary', fontWeight: 600 }}>
        {pageName(page, reportsOn)}
      </Typography>
    </StyledBreadcrumbs>
  );
}

NavbarBreadcrumbs.propTypes = {
  page: PropTypes.string,
  onNavigate: PropTypes.func,
  ws: PropTypes.string,
};
