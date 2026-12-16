import { useCallback } from 'react';
import Avatar from '@mui/material/Avatar';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import Drawer, { drawerClasses } from '@mui/material/Drawer';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import LogoutRoundedIcon from '@mui/icons-material/LogoutRounded';
import MenuContent from './MenuContent';
import SelectContent from './SelectContent';
import CustomDatePicker from './CustomDatePicker';
import { useSessionIdentity, initialsOf } from '../internals/useSessionIdentity';
import AffiliatesLink from './AffiliatesLink';
import { askPaneStore } from '../internals/askPaneStore';

function SideMenuMobile({
  open,
  toggleDrawer,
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
  showCompare = false,
  dateScoped = true,
  onSignOut,
}) {
  const identity = useSessionIdentity();
  // L10: one function across renders, so the memoised sidebar items are not all redrawn on a phone.
  const navigateAndClose = useCallback((p, extra) => {
    onNavigate(p, extra);
    toggleDrawer(false)();
  }, [onNavigate, toggleDrawer]);
  return (
    <Drawer
      anchor="right"
      open={open}
      onClose={toggleDrawer(false)}
      slotProps={{ paper: { 'aria-label': 'Menu' } }}
      sx={{
        zIndex: (theme) => theme.zIndex.drawer + 1,
        [`& .${drawerClasses.paper}`]: {
          backgroundImage: 'none',
          backgroundColor: 'background.paper',
        },
      }}
    >
      <Stack
        sx={{
          maxWidth: '70dvw',
          height: '100%',
        }}
      >
        <Stack direction="row" sx={{ p: 2, pb: 0, gap: 1 }}>
          <Stack
            direction="row"
            sx={{ gap: 1, alignItems: 'center', flexGrow: 1, p: 1 }}
          >
            {/* Same identity card as the desktop sidebar: session name/email,
                or the local fallback when nobody is signed in. */}
            <Avatar
              sx={{ width: 28, height: 28, fontSize: 11, bgcolor: 'action.selected', color: 'text.primary' }}
            >
              {initialsOf(identity.name)}
            </Avatar>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 500, lineHeight: '16px' }} noWrap>
                {identity.name}
              </Typography>
              <Typography variant="caption" sx={{ color: 'text.secondary' }} noWrap>
                {identity.email}
              </Typography>
            </Box>
          </Stack>
        </Stack>
        {/* Workspace + range controls: on phones the desktop header is hidden,
            so this drawer is the only place to switch them. */}
        <Stack spacing={1.5} sx={{ px: 2, py: 1.5 }}>
          {workspaces && (
            <SelectContent ws={ws} workspaces={workspaces} onWsChange={onWsChange} />
          )}
          {cal && (
            <Box>
              <CustomDatePicker
                cal={cal}
                rangeKey={rangeKey}
                custom={custom}
                onRangeChange={onRangeChange}
                onCustomApply={onCustomApply}
                compare={compare}
                onCompareChange={onCompareChange ?? (() => {})}
                showCompare={showCompare}
                dateScoped={dateScoped}
                onNavigate={(p, extra) => {
                  onNavigate(p, extra);
                  toggleDrawer(false)();
                }}
              />
            </Box>
          )}
        </Stack>
        <Divider />
        <Stack sx={{ flexGrow: 1 }}>
          <MenuContent
            page={page}
            ws={ws}
            params={params}
            onNavigate={navigateAndClose}
            onAsk={() => { toggleDrawer(false)(); askPaneStore.set(true); }}
          />
          <Divider />
          <AffiliatesLink />
        </Stack>
        {/* CVL-931: the desktop sidebar's Sign out; a phone had no way out. */}
        {onSignOut && (
          <>
            <Divider />
            <Button onClick={onSignOut} startIcon={<LogoutRoundedIcon fontSize="small" />} sx={{ justifyContent: 'flex-start', minHeight: 44, m: 1, color: 'text.secondary' }}>
              Sign out
            </Button>
          </>
        )}
      </Stack>
    </Drawer>
  );
}

SideMenuMobile.propTypes = {
  onNavigate: PropTypes.func,
  params: PropTypes.object,
  open: PropTypes.bool,
  page: PropTypes.string,
  toggleDrawer: PropTypes.func.isRequired,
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

export default SideMenuMobile;
