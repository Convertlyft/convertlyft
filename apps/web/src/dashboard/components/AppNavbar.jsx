import * as React from 'react';
import PropTypes from 'prop-types';
import { styled } from '@mui/material/styles';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import MuiToolbar from '@mui/material/Toolbar';
import { tabsClasses } from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { visuallyHidden } from '@mui/utils';
import MenuRoundedIcon from '@mui/icons-material/MenuRounded';
import DashboardRoundedIcon from '@mui/icons-material/DashboardRounded';
import SideMenuMobile from './SideMenuMobile';
import MenuButton from './MenuButton';
import { ConvertlyftIcon } from '../internals/components/CustomIcons';
import { pageName } from './NavbarBreadcrumbs';
import { useSeoReportsOn } from '../internals/seoReportsOn';
import ColorModeIconDropdown from '../../shared-theme/ColorModeIconDropdown';
import BellSlot from './notifications/BellSlot';
import PhoneBar from '../blocks/PhoneBar';
import { PHONE_ITEMS } from './MenuContent';
import { placeOf } from '../internals/places';

const Toolbar = styled(MuiToolbar)(({ theme }) => ({
  width: '100%',
  // The padding sits inside the 100%: as content-box it made the bar 24 px wider than the phone and cut the menu button off.
  boxSizing: 'border-box',
  padding: '12px',
  // CVL-580 Q35: 8px at the sides on a phone, so "Plans & billing" fits whole at 320 beside three 44px buttons.
  [theme.breakpoints.down('sm')]: { paddingLeft: 8, paddingRight: 8 },
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'start',
  justifyContent: 'center',
  gap: '12px',
  flexShrink: 0,
  [`& ${tabsClasses.list}`]: {
    gap: '8px',
    p: '8px',
    pb: 0,
  },
}));

export default function AppNavbar({
  page,
  onNavigate,
  params,
  ws,
  workspaces,
  onWsChange,
  cal,
  rangeKey,
  custom,
  onRangeChange,
  onCustomApply,
  compare,
  onCompareChange,
  showCompare,
  dateScoped,
  onSignOut,
}) {
  const [open, setOpen] = React.useState(false);
  const reportsOn = useSeoReportsOn(page === 'seo-reports' ? ws : null);

  // L10: one function across renders, so the phone sidebar's memoised items are not all redrawn.
  const toggleDrawer = React.useCallback((newOpen) => () => {
    setOpen(newOpen);
  }, []);

  const openMenu = React.useCallback(() => setOpen(true), []);

  return (
    <>
    <AppBar
      position="fixed"
      sx={{
        display: { xs: 'auto', md: 'none' },
        boxShadow: 0,
        bgcolor: 'background.paper',
        backgroundImage: 'none',
        borderBottom: '1px solid',
        borderColor: 'divider',
        top: 'var(--template-frame-height, 0px)',
      }}
    >
      <Toolbar variant="regular">
        <Stack
          direction="row"
          sx={{
            alignItems: 'center',
            flexGrow: 1,
            width: '100%',
            gap: { xs: 0.5, sm: 1 }, // CVL-580 Q35: 4px between the three 44px buttons on a phone, so the room name fits
          }}
        >
          {/* One line from 320 px up: the 18px/700 wordmark the site header and sign-in gate use
              (site.css .wordmark, GateFrame.jsx); the room name gives way first, with an ellipsis.
              Owner Q35 (CVL-580, 2026-10-29): on a phone (below 600px) the bar shows the C mark only, so the room name
              fits in full beside three 44px buttons; the wordmark stays for screen readers (the page's h1). */}
          <Stack
            direction="row"
            sx={{ alignItems: 'center', gap: { xs: 0.75, sm: 1 }, mr: 'auto', minWidth: 0, flex: '1 1 auto' }}
          >
            {/* text.primary like the wordmark beside it: the AppBar's own colour is white, which drew the C invisible on the light bar */}
            <ConvertlyftIcon sx={{ fontSize: 22, flex: 'none', color: 'text.primary' }} />
            <Typography
              component="h1"
              noWrap
              sx={(theme) => ({ color: 'text.primary', fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.3, flex: 'none', [theme.breakpoints.down('sm')]: visuallyHidden })}
            >
              convertlyft
            </Typography>
            <Typography
              component="span"
              noWrap
              sx={{ color: { xs: 'text.primary', sm: 'text.secondary' }, fontSize: { xs: 16, sm: 18 }, fontWeight: { xs: 600, sm: 400 }, lineHeight: 1.3, minWidth: 0 }}
            >
              <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>· </Box>
              {pageName(page, reportsOn)}
            </Typography>
          </Stack>
          <BellSlot placement="navbar" ws={ws} />
          <ColorModeIconDropdown />
          <MenuButton aria-label="menu" onClick={toggleDrawer(true)}>
            <MenuRoundedIcon />
          </MenuButton>
          <SideMenuMobile
            open={open}
            toggleDrawer={toggleDrawer}
            page={page}
            onNavigate={onNavigate}
            params={params}
            ws={ws}
            workspaces={workspaces}
            onWsChange={onWsChange}
            cal={cal}
            rangeKey={rangeKey}
            custom={custom}
            onRangeChange={onRangeChange}
            onCustomApply={onCustomApply}
            compare={compare}
            onCompareChange={onCompareChange}
            showCompare={showCompare}
            dateScoped={dateScoped}
            onSignOut={onSignOut}
          />
        </Stack>
      </Toolbar>
    </AppBar>
    {/* CVL-388 S7: phones get the 4 most-used places at the bottom; More opens the whole sidebar. */}
    <PhoneBar items={PHONE_ITEMS} active={placeOf(page)?.place} onNavigate={onNavigate} onMore={openMenu} />
    </>
  );
}

AppNavbar.propTypes = {
  onNavigate: PropTypes.func,
  params: PropTypes.object,
  page: PropTypes.string,
  ws: PropTypes.string,
  workspaces: PropTypes.array,
  onWsChange: PropTypes.func,
  cal: PropTypes.object,
  rangeKey: PropTypes.string,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  onRangeChange: PropTypes.func,
  onCustomApply: PropTypes.func,
  compare: PropTypes.bool,
  onCompareChange: PropTypes.func,
  showCompare: PropTypes.bool,
  dateScoped: PropTypes.bool,
  onSignOut: PropTypes.func,
};

export function CustomIcon() {
  return (
    <Box
      sx={{
        width: '1.5rem',
        height: '1.5rem',
        bgcolor: 'black',
        borderRadius: '999px',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        alignSelf: 'center',
        backgroundImage:
          'linear-gradient(135deg, hsl(210, 98%, 60%) 0%, hsl(210, 100%, 35%) 100%)',
        color: 'hsla(210, 100%, 95%, 0.9)',
        border: '1px solid',
        borderColor: 'hsl(210, 100%, 55%)',
        boxShadow: 'inset 0 2px 5px rgba(255, 255, 255, 0.3)',
      }}
    >
      <DashboardRoundedIcon color="inherit" sx={{ fontSize: '1rem' }} />
    </Box>
  );
}
