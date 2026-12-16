import * as React from 'react';
import PropTypes from 'prop-types';
import { styled, useTheme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import Avatar from '@mui/material/Avatar';
import MuiDrawer, { drawerClasses } from '@mui/material/Drawer';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import LogoutRoundedIcon from '@mui/icons-material/LogoutRounded';
import ChevronLeftRoundedIcon from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import { SHELL } from '../../../../../packages/db/src/owner-words';
import SelectContent from './SelectContent';
import MenuContent from './MenuContent';
import { ConvertlyftIcon } from '../internals/components/CustomIcons';
import { useSessionIdentity, initialsOf } from '../internals/useSessionIdentity';
import OptionsMenu from './OptionsMenu';
import AffiliatesLink from './AffiliatesLink';
import KeyboardLayer from './KeyboardLayer';

const drawerWidth = 240;
// Owner, 17 Nov: "option to collapse left pane to be available when working on AI Work space". On AI at work (only)
// the menu folds to a strip of its icons, kept in this browser; storage that refuses keeps it for the visit.
const MINI_WIDTH = 64;
const FOLD_KEY = 'cvl.menu.folded';
const FOLDS_ON = 'desk';
const savedFold = () => { try { return window.localStorage.getItem(FOLD_KEY) === '1'; } catch { return false; } };

const Drawer = styled(MuiDrawer)({
  width: drawerWidth,
  flexShrink: 0,
  boxSizing: 'border-box',
  mt: 10,
  [`& .${drawerClasses.paper}`]: {
    width: drawerWidth,
    boxSizing: 'border-box',
  },
});

export default function SideMenu({ ws, workspaces, onWsChange, page, onNavigate, session, onSignOut, params }) {
  // L1: the room-speed beacon starts with the signed-in dashboard (SideMenu is on every room).
  // L1: the beacon is fetched after the first paint, outside the dashboard's entry chunk.
  React.useEffect(() => {
    import('../internals/rum').then((m) => m.startRum(), () => {});
  }, []);
  // L8: the toast stack (UndoToasts.jsx) is fetched right after the first paint, so none of it rides in
  // the dashboard's entry chunk (its budget is close to full); it is there long before the first edit.
  // ponytail: a failed fetch means no toasts until the next load; edits still save and put back.
  const [toastStack, setToastStack] = React.useState(null); // the module, once fetched
  React.useEffect(() => {
    import('./UndoToasts').then(setToastStack, () => {});
  }, []);
  const identity = useSessionIdentity();
  // C2: the drawer is display:none below md, so its Live badge must not poll there.
  const wide = useMediaQuery(useTheme().breakpoints.up('md'), { noSsr: true });
  // ONE IDENTITY, ONE LINE. A GoTrue email sign-in returns no display name, so
  // useSessionIdentity falls back to the address's local part — and the card
  // then printed the same address twice, once trimmed and once whole. When the
  // name is only that local part there is one line, and it is the address.
  const nameIsEmail = Boolean(identity.email) && identity.email?.split('@')[0] === identity.name;
  const [folded, setFolded] = React.useState(savedFold);
  const canFold = page === FOLDS_ON;
  const mini = canFold && folded;
  const fold = () => {
    const next = !folded;
    setFolded(next);
    try { window.localStorage.setItem(FOLD_KEY, next ? '1' : '0'); } catch { /* kept for the visit */ }
  };
  const width = mini ? MINI_WIDTH : drawerWidth;
  const slide = (theme) => theme.transitions.create('width', { duration: theme.transitions.duration.shorter });
  return (
    <Drawer
      variant="permanent"
      data-menu-folded={mini ? '' : undefined}
      sx={{
        display: { xs: 'none', md: 'block' },
        width,
        transition: slide,
        [`& .${drawerClasses.paper}`]: {
          backgroundColor: 'background.paper',
          width,
          overflowX: 'hidden',
          transition: slide,
        },
        '@media (prefers-reduced-motion: reduce)': { transition: 'none', [`& .${drawerClasses.paper}`]: { transition: 'none' } },
      }}
    >
      <Stack
        direction="row"
        spacing={1}
        sx={{
          alignItems: 'center',
          justifyContent: mini ? 'center' : 'flex-start',
          mt: 'calc(var(--template-frame-height, 0px) + 4px)',
          p: 1.5,
          pb: 0.5,
          minHeight: 44,
        }}
      >
        {mini ? null : (
          <>
            <ConvertlyftIcon sx={{ fontSize: 22 }} />
            {/* Wordmark is all-lowercase by brand law. */}
            <Typography variant="h6" sx={{ fontWeight: 600, letterSpacing: '-0.02em' }}>
              convertlyft
            </Typography>
          </>
        )}
        {canFold ? (
          <IconButton
            size="small" onClick={fold} aria-expanded={!mini}
            aria-label={mini ? SHELL.menuOpen : SHELL.menuCollapse} title={mini ? SHELL.menuOpen : SHELL.menuCollapse}
            sx={{ ml: mini ? 0 : 'auto !important', border: 0, color: 'text.secondary' }}
          >
            {mini ? <ChevronRightRoundedIcon fontSize="small" /> : <ChevronLeftRoundedIcon fontSize="small" />}
          </IconButton>
        ) : null}
      </Stack>
      {mini ? null : (
        <Box
          sx={{
            display: 'flex',
            p: 1.5,
          }}
        >
          <SelectContent ws={ws} workspaces={workspaces} onWsChange={onWsChange} />
        </Box>
      )}
      <Divider />
      <Box
        sx={{
          overflow: 'auto',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <MenuContent page={page} onNavigate={onNavigate} ws={ws} params={params} livePoll={wide} mini={mini} />
        {/* L9: g-jumps, j/k in lists and the ? sheet, once for the signed-in dashboard. */}
        <KeyboardLayer onNavigate={onNavigate} />
        {/* L8: the toasts optimistic edits raise (drawn into the body: visible on phones too). */}
        {toastStack ? <toastStack.default ws={ws} /> : null}
      </Box>
      {mini ? null : <AffiliatesLink />}
      <Stack
        direction="row"
        sx={{
          p: 2,
          px: mini ? 1.5 : 2,
          gap: 1,
          alignItems: 'center',
          justifyContent: mini ? 'center' : 'flex-start',
          borderTop: '1px solid',
          borderColor: 'divider',
          // Folded, the card is its avatar alone (the name, the address and the action open with the menu).
          ...(mini ? { '& > :not(.MuiAvatar-root)': { display: 'none' } } : {}),
        }}
      >
        {/* One identity card either way: the validated session's name/email,
            or the local fallback ("owner / not signed in") when nobody is
            signed in. The session prop only decides the action beside it. */}
        <Avatar
          sx={{ width: 36, height: 36, fontSize: 14, bgcolor: 'action.selected', color: 'text.primary' }}
        >
          {initialsOf(identity.name)}
        </Avatar>
        {/* A flexible child, not an auto margin: the rail is a fixed 240px, so
            the identity has to yield to the action beside it and ellipsize
            rather than push it past the border. A flex child may only be
            narrower than its own text once its minimum is released.
            AND A HARD CEILING WITH IT: minWidth:0 permits the box to shrink,
            it does not stop it growing, and an auto basis sizes from the
            content — so a long email still overflowed the row before flex had
            any shortfall to distribute. 84px is the avatar, the two gaps and
            the action's own slot. */}
        <Box sx={{ flex: '1 1 auto', minWidth: 0, maxWidth: 'calc(100% - 84px)' }}>
          {/* CVL-580: the rail is 240px, so a long address still ends in "…"; the whole of it is on hover. */}
          <Typography variant="body2" sx={{ fontWeight: 500, lineHeight: '16px' }} noWrap title={nameIsEmail ? identity.email : identity.name}>
            {nameIsEmail ? identity.email : identity.name}
          </Typography>
          {nameIsEmail ? null : (
            <Typography variant="caption" sx={{ color: 'text.secondary' }} noWrap title={identity.email}>
              {identity.email}
            </Typography>
          )}
        </Box>
        {/* The action's slot, reserved at a fixed width so the room it needs
            exists whether it is the sign-out button or the options menu. */}
        <Box sx={{ width: 36, flexShrink: 0, display: 'flex', justifyContent: 'flex-end' }}>
          {session ? (
            <IconButton aria-label="Sign out" onClick={onSignOut} size="small" sx={{ flexShrink: 0 }}>
              <LogoutRoundedIcon fontSize="small" />
            </IconButton>
          ) : (
            <OptionsMenu onNavigate={onNavigate} />
          )}
        </Box>
      </Stack>
    </Drawer>
  );
}

SideMenu.propTypes = {
  onNavigate: PropTypes.func,
  params: PropTypes.object,
  onSignOut: PropTypes.func,
  onWsChange: PropTypes.func,
  page: PropTypes.string,
  session: PropTypes.object,
  workspaces: PropTypes.array,
  ws: PropTypes.string,
};
