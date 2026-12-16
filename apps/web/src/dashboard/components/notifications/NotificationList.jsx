import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { visuallyHidden } from '@mui/utils';
import DescriptionOutlined from '@mui/icons-material/DescriptionOutlined';
import LinkRounded from '@mui/icons-material/LinkRounded';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import ReportGmailerrorredRounded from '@mui/icons-material/ReportGmailerrorredRounded';
import TravelExploreRounded from '@mui/icons-material/TravelExploreRounded';
import TrendingUpRounded from '@mui/icons-material/TrendingUpRounded';
import { FILTERS, actionLabel, groupByDay, timeLabel } from '../../internals/notifications-logic';

/**
 * #7 — the bell's list, shared by the popover and the history page (tracker flows #7). Each item:
 * type icon, one-line title, the plain detail, the site's name, the time, an unread dot, ONE action,
 * and ⋯ Mark unread / Dismiss. A job that did not finish carries the words "Didn't finish" in a
 * neutral chip — never red, because the failure is ours, not the site's.
 */
const ICON = {
  brief: DescriptionOutlined,
  crawl: TravelExploreRounded,
  rank: TrendingUpRounded,
  backlinks: LinkRounded,
  broken_findings: ReportGmailerrorredRounded,
};

function Item({ item, now, onOpen, onMark }) {
  const [anchor, setAnchor] = React.useState(null);
  const Icon = ICON[item.kind] ?? DescriptionOutlined;
  const unread = item.status === 'unread';
  const mark = (status) => { setAnchor(null); onMark(item, status); };
  return (
    <Stack direction="row" spacing={1.25} sx={{ px: 2, py: 1.25, borderBottom: '1px solid', borderColor: 'divider', alignItems: 'flex-start' }}>
      <Box sx={{ width: 8, pt: 1, flexShrink: 0 }} aria-hidden>
        {unread ? <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'text.primary' }} /> : null}
      </Box>
      <Icon fontSize="small" sx={{ color: 'text.secondary', mt: 0.25 }} aria-hidden />
      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline' }}>
          <Typography variant="body2" sx={{ fontWeight: unread ? 600 : 400, flexGrow: 1, minWidth: 0 }}>
            {unread ? <Box component="span" sx={visuallyHidden}>Unread: </Box> : null}
            {item.title}
          </Typography>
          <Typography variant="caption" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>{timeLabel(item.createdAt, now)}</Typography>
        </Stack>
        {item.detail ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>{item.detail}</Typography> : null}
        <Stack direction="row" spacing={1} sx={{ mt: 0.5, alignItems: 'center', flexWrap: 'wrap' }}>
          {item.failed ? <Chip size="small" variant="outlined" label="Didn't finish" /> : null}
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>{item.workspaceName ?? 'A site you are on'}</Typography>
          <Box sx={{ flexGrow: 1 }} />
          <Button size="small" onClick={() => onOpen(item)} sx={{ minHeight: 44 }}>{actionLabel(item)}</Button>
          <IconButton size="small" aria-label={`More for ${item.title}`} onClick={(e) => setAnchor(e.currentTarget)} sx={{ minWidth: 44, minHeight: 44 }}>
            <MoreHorizRounded fontSize="small" />
          </IconButton>
        </Stack>
        <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
          {unread
            ? <MenuItem onClick={() => mark('read')}>Mark read</MenuItem>
            : <MenuItem onClick={() => mark('unread')}>Mark unread</MenuItem>}
          <MenuItem onClick={() => mark('dismiss')}>Dismiss</MenuItem>
        </Menu>
      </Box>
    </Stack>
  );
}
Item.propTypes = { item: PropTypes.object.isRequired, now: PropTypes.instanceOf(Date), onOpen: PropTypes.func.isRequired, onMark: PropTypes.func.isRequired };

export function NotificationItems({ state, items, now, onOpen, onMark, onRetry, empty }) {
  if (state === 'loading') {
    return (
      <Box sx={{ px: 2, py: 1 }} aria-busy="true">
        {[0, 1, 2].map((i) => <Skeleton key={i} variant="rounded" height={56} sx={{ my: 1 }} />)}
      </Box>
    );
  }
  if (state === 'error') {
    return (
      <Stack spacing={1} sx={{ px: 2, py: 3, alignItems: 'flex-start' }}>
        <Typography variant="body2">Couldn&apos;t load notifications.</Typography>
        <Button size="small" variant="outlined" onClick={onRetry}>Retry</Button>
      </Stack>
    );
  }
  if (!items?.length) {
    return <Typography variant="body2" sx={{ px: 2, py: 3, color: 'text.secondary' }}>{empty}</Typography>;
  }
  return groupByDay(items, now).map((g) => (
    <Box key={g.label} component="section" aria-label={g.label}>
      <Typography variant="caption" sx={{ display: 'block', px: 2, pt: 1.5, pb: 0.5, color: 'text.secondary', fontWeight: 600, letterSpacing: 0.4 }}>
        {g.label.toUpperCase()}
      </Typography>
      {g.items.map((i) => <Item key={i.id} item={i} now={now} onOpen={onOpen} onMark={onMark} />)}
    </Box>
  ));
}

export default function NotificationList({ state, items, filter, onFilter, onOpen, onMark, onRetry, now = new Date(), empty = "You're all caught up. We'll tell you when a crawl or report finishes." }) {
  return (
    <Box aria-live="polite">
      <Tabs value={filter} onChange={(_e, v) => onFilter(v)} aria-label="Which notifications" sx={{ px: 1, minHeight: 40 }}>
        {FILTERS.map((f) => <Tab key={f.key} value={f.key} label={f.label} sx={{ minHeight: 40 }} />)}
      </Tabs>
      <NotificationItems state={state} items={items} now={now} onOpen={onOpen} onMark={onMark} onRetry={onRetry} empty={empty} />
    </Box>
  );
}

const listProps = {
  state: PropTypes.oneOf(['loading', 'ready', 'error']).isRequired,
  items: PropTypes.array,
  now: PropTypes.instanceOf(Date),
  onOpen: PropTypes.func.isRequired,
  onMark: PropTypes.func.isRequired,
  onRetry: PropTypes.func.isRequired,
  empty: PropTypes.string,
};
NotificationItems.propTypes = listProps;
NotificationList.propTypes = { ...listProps, filter: PropTypes.string.isRequired, onFilter: PropTypes.func.isRequired };
