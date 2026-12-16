import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import Copyright from '../../internals/components/Copyright';
import { RoomTable } from '../../seo/room/kit';
import { useLiveJson } from '../../internals/useLiveJson';
import { connectCall } from '../../internals/connect-call';
import { REVIEWS, ROOMS } from '../../../../../../packages/db/src/owner-words';
import { REVIEWS_POLL_MS, capLines, fileHref, makeBlocked, needsPolling, presets, rowView } from '../../internals/reviews';

/**
 * CVL-519 — #/reviews, the Site reviews page (a menu line under Home, G2): this month's count, a review for
 * dates you pick, and every review the site has, each opened or downloaded through a 60-second link. Every
 * line is what /connect/reviews answers; while the switch is off it answers 404 and the page says so.
 */
export default function ReviewsPage({ ws = null, seat = null }) {
  const [poll, setPoll] = React.useState(false);
  const list = useLiveJson(ws ? `/connect/reviews?ws=${ws}` : null, { every: poll ? REVIEWS_POLL_MS : 0 });
  const reviews = list.data?.reviews ?? [];
  const allowance = list.data?.allowance ?? null;
  // Re-read every 15 s only while a review is waiting or being made.
  const waiting = needsPolling(reviews);
  if (waiting !== poll) setPoll(waiting);

  const [range, setRange] = React.useState(() => presets()[0]);
  const [asked, setAsked] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const blocked = makeBlocked(allowance, seat);
  const cap = capLines(allowance);

  async function make() {
    setBusy(true);
    const res = await connectCall('/connect/reviews', { method: 'POST', body: { ws, from: range.from, to: range.to } });
    setBusy(false);
    setAsked(res.status === 201 || res.status === 200 ? { ok: true, text: REVIEWS.makingNote } : { ok: false, text: res.body?.error ?? REVIEWS.loadFailed });
    list.retry();
  }

  const columns = [
    { key: 'kind', label: REVIEWS.columns.review, render: (r) => <Box component="span" sx={{ fontWeight: 600 }}>{r.view.kind}</Box> },
    { key: 'dates', label: REVIEWS.columns.days, width: 220, phone: true, render: (r) => r.view.dates },
    {
      key: 'state', label: REVIEWS.columns.state, width: 240, phone: true,
      render: (r) => (
        <Stack spacing={0.5}>
          <Chip size="small" variant="outlined" label={r.view.state} color={r.view.ready ? 'success' : 'default'} sx={{ alignSelf: 'flex-start' }} />
          {r.view.note ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>{r.view.note}</Typography> : null}
          {r.view.busy ? <LinearProgress aria-label={r.view.state} sx={{ maxWidth: 160 }} /> : null}
        </Stack>
      ),
    },
    { key: 'pages', label: REVIEWS.columns.pages, width: 90, render: (r) => r.view.pages ?? '—' },
    {
      key: 'go', label: '', width: 220,
      render: (r) => (r.view.ready ? (
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', gap: 1 }}>
          <Button size="small" href={fileHref(ws, r.id, true)} target="_blank" rel="noopener" sx={{ whiteSpace: 'nowrap' }}>{REVIEWS.open}</Button>
          <Button size="small" variant="outlined" href={fileHref(ws, r.id)} sx={{ whiteSpace: 'nowrap' }}>{REVIEWS.download}</Button>
        </Stack>
      ) : null),
    },
  ];
  const rows = reviews.map((r) => ({ id: r.id, view: rowView(r) }));

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6">{ROOMS.reviews.heading}</Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>{ROOMS.reviews.subtitle}. {REVIEWS.intro}</Typography>

      {list.status === 404 ? (
        <Card variant="outlined" sx={{ p: 2 }}><Typography variant="body2">{REVIEWS.unavailable}</Typography></Card>
      ) : list.error ? (
        <Card variant="outlined" sx={{ p: 2 }}>
          <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
            <Typography variant="body2">{REVIEWS.loadFailed}</Typography>
            <Button size="small" variant="outlined" onClick={() => list.retry()}>{REVIEWS.retry}</Button>
          </Stack>
        </Card>
      ) : (
        <Stack spacing={2}>
          <Card variant="outlined" sx={{ p: 2 }}>
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={3}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600, mb: 1 }}>{REVIEWS.makeTitle}</Typography>
                <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', gap: 1, mb: 2 }}>
                  {presets().map((p) => (
                    <Chip key={p.key} label={p.label} clickable color={range.from === p.from && range.to === p.to ? 'primary' : 'default'} onClick={() => setRange(p)} />
                  ))}
                </Stack>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { sm: 'center' } }}>
                  <TextField type="date" size="small" label={REVIEWS.from} value={range.from} onChange={(e) => setRange({ ...range, key: null, from: e.target.value })} slotProps={{ inputLabel: { shrink: true } }} />
                  <TextField type="date" size="small" label={REVIEWS.to} value={range.to} onChange={(e) => setRange({ ...range, key: null, to: e.target.value })} slotProps={{ inputLabel: { shrink: true } }} />
                  <Button variant="contained" onClick={make} disabled={Boolean(blocked) || busy || !ws}>{REVIEWS.make}</Button>
                </Stack>
                <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1 }}>{blocked ?? REVIEWS.utc}</Typography>
                {asked ? (
                  <Typography variant="body2" role="status" sx={{ mt: 1, color: asked.ok ? 'text.primary' : 'error.main' }}>{asked.text}</Typography>
                ) : null}
              </Box>
              {cap ? (
                <Box sx={{ width: { md: 320 } }} aria-label={cap.made}>
                  <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>{cap.made}</Typography>
                  <Typography variant="body2">{cap.left}</Typography>
                  {cap.kept ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>{cap.kept}</Typography> : null}
                  <Typography variant="caption" sx={{ color: 'text.secondary' }}>{cap.resets}</Typography>
                </Box>
              ) : null}
            </Stack>
          </Card>

          <Card variant="outlined" sx={{ p: 0 }}>
            {list.data && rows.length === 0 ? (
              <Typography variant="body2" sx={{ p: 2, color: 'text.secondary' }}>{REVIEWS.empty}</Typography>
            ) : (
              <RoomTable caption={ROOMS.reviews.heading} columns={columns} rows={rows} rowKey="id" loading={!list.data} />
            )}
          </Card>
        </Stack>
      )}
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

ReviewsPage.propTypes = { ws: PropTypes.string, seat: PropTypes.object };
