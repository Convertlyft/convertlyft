import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Popover from '@mui/material/Popover';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import SettingsOutlined from '@mui/icons-material/SettingsOutlined';
import { connectCall } from '../../internals/connect-call';
import { LOAD_FAILED, LoadBoundary, lazyRoom } from '../../internals/lazyRoom';
import BellButton from './BellButton';

// CVL-693: the list is its own chunk, fetched once the bell has drawn instead of before the shell can
// (scripts/ci/bundle-budget.mjs). It is here long before anyone opens the bell, so the popover opens as it did.
const NotificationList = lazyRoom(() => import('./NotificationList'));
// #1872 review: if it does not arrive, the popover says so with Retry; the header, and the dashboard behind it, stay.
const listFailed = (retry) => (
  <Box sx={{ px: 2, py: 1.5 }}>
    <Typography variant="body2" sx={{ color: 'text.secondary' }}>{LOAD_FAILED.notifications}</Typography>
    <Button size="small" variant="outlined" onClick={retry} sx={{ mt: 1.5 }}>{LOAD_FAILED.retry}</Button>
  </Box>
);

/**
 * #7 — the bell (app touch-ups 2026-10-11; tracker flows #7). The person's own items across every site
 * they are on, from /connect/notifications. ~400px popover (a full-screen sheet on a phone): All /
 * Unread / Failed, Mark all read, Today / Earlier, View all (#/notifications) and the gear to "What to
 * send where" in Destinations. MUI's Popover traps focus and closes on Esc.
 *
 * The count is re-read once a minute while the tab is visible; nothing else polls.
 */
const POLL_MS = 60_000;

// C26: the person's last first page per filter, kept for this page's life (a sign-out reloads it), so a revisit
// of Notifications paints it at once and reads again behind it. Notifications are the person's, not a site's.
const lastPage = new Map();

export function useNotifications(filter, { limit = 20, active = true } = {}) {
  const key = `${filter}|${limit}`;
  const kept = lastPage.get(key);
  const [state, setState] = React.useState(() => (kept ? 'ready' : 'loading'));
  const [page, setPage] = React.useState(() => kept?.page ?? { items: [], next: null });
  const [unread, setUnread] = React.useState(() => kept?.unread ?? 0);
  React.useEffect(() => {
    if (state === 'ready') lastPage.set(key, { page, unread });
  }, [key, state, page, unread]);
  const load = React.useCallback(async (before = null) => {
    if (!before && !lastPage.has(`${filter}|${limit}`)) setState('loading');
    const q = `filter=${filter}&limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}`;
    const res = await connectCall(`/connect/notifications?${q}`);
    if (res.status !== 200 || !res.body) { setState('error'); return; }
    setUnread(Number(res.body.unread) || 0);
    setPage((p) => ({ items: before ? [...p.items, ...res.body.items] : res.body.items, next: res.body.next }));
    setState('ready');
  }, [filter, limit]);
  React.useEffect(() => { if (active) load(); }, [active, load]);

  const post = async (body) => {
    const res = await connectCall('/connect/notifications', { method: 'POST', body });
    if (res.status === 200) setUnread(Number(res.body?.unread) || 0);
    return res.status === 200;
  };
  const mark = async (item, action) => {
    if (!(await post({ action, ids: [item.id] }))) return;
    setPage((p) => ({
      ...p,
      items: action === 'dismiss'
        ? p.items.filter((i) => i.id !== item.id)
        : p.items.map((i) => (i.id === item.id ? { ...i, status: action === 'read' ? 'read' : 'unread' } : i)),
    }));
  };
  const markAll = async () => {
    if (await post({ action: 'read_all' })) setPage((p) => ({ ...p, items: p.items.map((i) => ({ ...i, status: 'read' })) }));
  };
  /** Opening an item marks it read, then goes where it points. */
  const open = async (item) => {
    if (item.status === 'unread') await mark(item, 'read');
    if (item.link) window.location.hash = item.link.replace(/^#/, '');
  };
  return { state, items: page.items, next: page.next, unread, setUnread, load, mark, markAll, open };
}

export default function NotificationBell({ ws = null }) {
  const [anchor, setAnchor] = React.useState(null);
  const [filter, setFilter] = React.useState('all');
  const phone = useMediaQuery((t) => t.breakpoints.down('sm'));
  const n = useNotifications(filter, { active: Boolean(anchor) });
  const { setUnread } = n;
  React.useEffect(() => {
    NotificationList.preload('prefetch').catch(() => {});
  }, []);

  // The badge, before the popover is ever opened, and once a minute while the tab is in view.
  React.useEffect(() => {
    let live = true;
    const count = async () => {
      if (document.visibilityState === 'hidden') return;
      const res = await connectCall('/connect/notifications?limit=1');
      if (live && res.status === 200) setUnread(Number(res.body?.unread) || 0);
    };
    count();
    const t = setInterval(count, POLL_MS);
    return () => { live = false; clearInterval(t); };
  }, [setUnread]);

  const close = React.useCallback(() => setAnchor(null), []);
  const heading = React.useRef(null);
  // A route change (a link in the page, an item that navigates, the back button) closes the popover.
  React.useEffect(() => {
    window.addEventListener('hashchange', close);
    return () => window.removeEventListener('hashchange', close);
  }, [close]);
  const go = (page) => { close(); window.location.hash = `/${page}${ws ? `?ws=${ws}` : ''}`; };

  return (
    <>
      <BellButton unread={n.unread} expanded={Boolean(anchor)} onClick={(e) => setAnchor(e.currentTarget)} />
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        // The phone sheet fills the screen; MUI's default 16px edge margin would call it too tall (console warning).
        marginThreshold={phone ? 0 : 16}
        slotProps={{ paper: { sx: phone ? { width: '100vw', maxWidth: '100vw', height: '100vh', maxHeight: '100vh', left: '0 !important', top: '0 !important' } : { width: 400, maxHeight: 560 } } }}
      >
        <Box role="dialog" aria-label="Notifications">
          <Stack direction="row" sx={{ px: 2, pt: 1.5, alignItems: 'center' }}>
            <Typography ref={heading} tabIndex={-1} component="h2" variant="subtitle1" sx={{ fontWeight: 600, flexGrow: 1, outline: 'none' }}>Notifications</Typography>
            {/* Mark all read disables itself; focus moves to the heading first, so it stays in the dialog (Esc still closes). */}
            <Button size="small" onClick={() => { heading.current?.focus(); n.markAll(); }} disabled={n.unread === 0}>Mark all read</Button>
            {phone ? <Button color="inherit" size="small" onClick={close}>Close</Button> : null}
          </Stack>
          <LoadBoundary failed={listFailed}>
            <React.Suspense fallback={null}>
              <NotificationList
                state={n.state}
                items={n.items}
                filter={filter}
                onFilter={setFilter}
                onOpen={(i) => { close(); n.open(i); }}
                onMark={n.mark}
                onRetry={() => n.load()}
              />
            </React.Suspense>
          </LoadBoundary>
          <Divider />
          <Stack direction="row" sx={{ px: 1, py: 0.5, alignItems: 'center' }}>
            <Button size="small" onClick={() => go('notifications')} sx={{ flexGrow: 1, justifyContent: 'flex-start', minHeight: 44 }}>View all</Button>
            <IconButton size="small" aria-label="What to send where" onClick={() => go('destinations')} sx={{ minWidth: 44, minHeight: 44 }}>
              <SettingsOutlined fontSize="small" />
            </IconButton>
          </Stack>
        </Box>
      </Popover>
    </>
  );
}

NotificationBell.propTypes = { ws: PropTypes.string };
