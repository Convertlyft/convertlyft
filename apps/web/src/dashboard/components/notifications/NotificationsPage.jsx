import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import Copyright from '../../internals/components/Copyright';
import { RoomTable } from '../../seo/room/kit';
import { FILTERS, actionLabel, timeLabel } from '../../internals/notifications-logic';
import { useNotifications } from './NotificationBell';

/**
 * #7 — #/notifications, the bell's history: the same items and filters, paged (50 a page, newest
 * first), kept 90 days. Every row names its site; a job that did not finish says so in words.
 */
const PAGE = 50;

export default function NotificationsPage({ ws = null }) {
  const [filter, setFilter] = React.useState('all');
  const n = useNotifications(filter, { limit: PAGE });
  const now = new Date();
  const columns = [
    {
      key: 'title', label: 'What happened',
      render: (r) => (
        <Box component="span" sx={{ fontWeight: r.status === 'unread' ? 600 : 400 }}>
          {r.title}{r.detail ? <Box component="span" sx={{ color: 'text.secondary', fontWeight: 400 }}> — {r.detail}</Box> : null}
        </Box>
      ),
    },
    { key: 'site', label: 'Site', width: 180, phone: true, render: (r) => r.workspaceName ?? '—' },
    { key: 'state', label: 'State', width: 130, phone: true, render: (r) => (r.failed ? <Chip size="small" variant="outlined" label="Didn't finish" /> : r.status === 'unread' ? 'Unread' : 'Read') },
    { key: 'when', label: 'When', width: 100, phone: true, render: (r) => timeLabel(r.createdAt, now) },
    { key: 'go', label: '', width: 170, render: (r) => <Button size="small" onClick={(e) => { e.stopPropagation(); n.open(r); }}>{actionLabel(r)}</Button> },
  ];

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Stack direction="row" sx={{ alignItems: 'center', mb: 2 }}>
        <Typography component="h2" variant="h6" sx={{ flexGrow: 1 }}>Notifications</Typography>
        <Button size="small" onClick={n.markAll} disabled={n.unread === 0}>Mark all read</Button>
        <Button size="small" href={`#/destinations${ws ? `?ws=${ws}` : ''}`}>What to send where</Button>
      </Stack>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>
        Long jobs you start — briefs, crawls, rank checks, backlink refreshes — land here when they finish or stop. Kept for 90 days.
      </Typography>
      <Card variant="outlined" sx={{ p: 0 }}>
        <Tabs value={filter} onChange={(_e, v) => setFilter(v)} aria-label="Which notifications" sx={{ px: 1 }}>
          {FILTERS.map((f) => <Tab key={f.key} value={f.key} label={f.label} />)}
        </Tabs>
        {n.state === 'error' ? (
          <Stack spacing={1} sx={{ p: 2, alignItems: 'flex-start' }}>
            <Typography variant="body2">Couldn&apos;t load notifications.</Typography>
            <Button size="small" variant="outlined" onClick={() => n.load()}>Retry</Button>
          </Stack>
        ) : n.state === 'ready' && n.items.length === 0 ? (
          <Typography variant="body2" sx={{ p: 2, color: 'text.secondary' }}>Nothing yet.</Typography>
        ) : (
          <RoomTable
            caption="Notifications"
            columns={columns}
            rows={n.items}
            rowKey="id"
            loading={n.state === 'loading'}
            onRowClick={(r) => n.open(r)}
          />
        )}
        {n.next ? (
          <Box sx={{ p: 1 }}>
            <Button size="small" onClick={() => n.load(n.next)}>Show older</Button>
          </Box>
        ) : null}
      </Card>
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

NotificationsPage.propTypes = { ws: PropTypes.string };
