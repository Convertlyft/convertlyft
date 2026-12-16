import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TableScroll from './TableScroll';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import { SEVERITIES, tinted } from '../internals/severity';
import { useLiveJson, LiveState } from '../internals/useLiveJson';
import { crashFlag, emptyReplays, momentOf } from '../internals/replay-room';
import { FILTERS, FRICTION_LINE, SEGMENTS, SORTS, SUMMARY_NOTE, fromRoute, inboxLine, inboxUrl, picksUrl, recordedLine, recordingNetLine, watchCards } from '../internals/replay-inbox';
import { formatRoute } from '../internals/route';
import { useInstallVerify } from '../internals/useInstallVerify';
import { installVerdict, tagState } from '../internals/install-verify';
import { clock } from '../internals/replay-view';
import ReplayRoom, { ReplaysFooter } from './replays/ReplayRoom';
import { ROOMS } from '../../../../../packages/db/src/owner-words';
import { channelName } from '../internals/analyticsModel'; // GLOSSARY D4: the source in owner words, not its code
import { useUsage } from '../internals/useUsage';
import { recordingPausedPrompt } from '../internals/upgrade-logic';
import UpgradePrompt from './upgrade/UpgradePrompt';

/*
 * REPLAYS (redesigned, app audit 2026-09-30, 04-understand/replays).
 *
 * With `?session=` the room is the player and nothing else: ReplayRoom, keyed by
 * the recording so each one starts clean. Without it this is the cold page:
 * where recordings open from, the findings that point at one, and — kept from
 * the fix batch (m3–4, Replays #7 and #9), at the lead's ask — the newest-100
 * list with its honest header line and its owner-based red, each row opening
 * that recording on its own page instead of above the list.
 */
export default function ReplaysGrid(props) {
  const { ws, wsName, params, onNavigate } = props;
  if (params?.session) {
    return <ReplayRoom key={`${ws}|${params.session}`} ws={ws} wsName={wsName} params={params} onNavigate={onNavigate} />;
  }
  return <ReplaysCold {...props} />;
}

ReplaysGrid.propTypes = {
  cal: PropTypes.object,
  custom: PropTypes.object,
  onNavigate: PropTypes.func,
  params: PropTypes.object,
  rangeKey: PropTypes.string,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};

/** CVL-447 (owner 2026-10-22): while recording is paused past twice the plan's visits, why, until when, and the next step. */
function RecordingPausedNote({ ws }) {
  const p = recordingPausedPrompt(useUsage(ws), ws);
  return p ? <Box role="status" sx={{ my: 1 }}><UpgradePrompt p={p} /></Box> : null;
}
RecordingPausedNote.propTypes = { ws: PropTypes.string };

const fmtEngaged = (ms) => {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
};

const MIN_LONG_S = 30;
const hasFriction = (r) => (r.rage ?? 0) + (r.dead ?? 0) > 0 || (r.errors ?? 0) > 0;

/** The open findings that point at recordings, each with its recordings to watch. */
function Findings({ ws, onNavigate }) {
  const { data, error } = useLiveJson(ws ? `/insights?ws=${ws}` : null);
  // CVL-921 S16: a failed read is said, never an empty space.
  if (error) return <Typography variant="body2" sx={{ color: 'text.secondary' }}>Couldn't load the to-dos that point at recordings. Reload to try again.</Typography>;
  if (!data) return null;
  const items = (data.items ?? []).filter((x) => x?.surface === 'replays' && (x.status ?? 'open') === 'open');
  if (!items.length) {
    return <Typography variant="body2" sx={{ color: 'text.secondary' }}>No finding points at a recording right now.</Typography>;
  }
  return (
    <Stack spacing={1.5}>
      {items.map((item) => {
        const ids = (item.evidence ?? []).filter((e) => /^Session \d+$/.test(e?.name ?? '') && e.value).map((e) => String(e.value));
        const at = momentOf(item);
        return (
          <Card key={item.stableKey} variant="outlined" component="section" aria-label={item.title}>
            <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
              <Typography component="h3" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{item.title}</Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.5, ml: -1 }}>
                {ids.map((id, i) => (
                  <Button
                    key={id}
                    size="small"
                    onClick={() => onNavigate?.('replays', { session: id, ...(at ? { at } : {}), finding: item.stableKey })}
                  >
                    {`Watch recording ${i + 1}`}
                  </Button>
                ))}
              </Box>
            </CardContent>
          </Card>
        );
      })}
    </Stack>
  );
}
Findings.propTypes = { onNavigate: PropTypes.func, ws: PropTypes.string };

/**
 * E9 (SPEED-SCALE-BUILD): "What to watch" — the day's three recordings with the most friction,
 * each with the line the job built from its counted events, and a model's narration of the same
 * counts where one passed the numeral check. Nothing until the job has picked a day.
 */
function WhatToWatch({ ws, onOpen }) {
  const { data } = useLiveJson(picksUrl(ws));
  const cards = watchCards(data);
  if (!cards) return null;
  return (
    <Box component="section" aria-label="What to watch">
      <Typography component="h3" variant="subtitle2">What to watch — {cards.day}</Typography>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ mt: 1 }}>
        {cards.picks.map((p) => (
          <Card key={p.session} variant="outlined" sx={{ flex: 1 }}>
            <CardContent>
              <Typography variant="body1" sx={{ fontWeight: 600 }}>{p.reason}</Typography>
              {p.summary ? (
                <>
                  <Typography variant="body2" sx={{ mt: 1 }}>{p.summary}</Typography>
                  <Typography variant="caption" sx={{ color: 'text.secondary' }}>{SUMMARY_NOTE}</Typography>
                </>
              ) : null}
              <Box sx={{ mt: 1 }}>
                <Button size="small" variant="outlined" onClick={() => onOpen(p.session)}>Watch</Button>
              </Box>
            </CardContent>
          </Card>
        ))}
      </Stack>
    </Box>
  );
}
WhatToWatch.propTypes = { ws: PropTypes.string, onOpen: PropTypes.func };

/** The empty list, saying why: reads /install-verify only once the list is empty. */
function EmptyReplays({ ws }) {
  const { data } = useInstallVerify(ws);
  const empty = emptyReplays(installVerdict(data), tagState(data));
  return (
    <Typography variant="body2" sx={{ color: 'text.secondary', my: 2 }}>
      {empty.line}
      {empty.install ? (
        <>
          {' '}
          <Link href={formatRoute({ page: 'install', ws }, {})}>Add the tag</Link>
        </>
      ) : null}
    </Typography>
  );
}
EmptyReplays.propTypes = { ws: PropTypes.string };

function ReplaysCold({ ws, wsName, cal, rangeKey, custom, onNavigate, params }) {
  const { start, end } = cal.windowOf(rangeKey, custom);
  const from = cal.dateOfIndex(start);
  const to = cal.dateOfIndex(end);
  // E7: "not watched" is the default view; a segment and the filters go to the server, and
  // "Show more" walks the keyset pages past the first 50.
  // E10: a report's link arrives with its filter and moment in the route.
  const initial = React.useMemo(() => fromRoute(params ?? {}), [params]);
  const [view, setView] = React.useState(initial.view);
  const [segment, setSegment] = React.useState(initial.segment);
  // E8: most friction first by default.
  const [sort, setSort] = React.useState('friction');
  const [draft, setDraft] = React.useState(initial.filters);
  const [applied, setApplied] = React.useState(initial.filters);
  const firstUrl = inboxUrl({ ws, from, to, view, segment, filters: applied, sort });
  const { data, error, retry } = useLiveJson(firstUrl);
  // [removed when published: a note that named a real site or a private business detail]
  const { data: share } = useLiveJson(ws ? `/recorded-share?ws=${ws}` : null);
  const [more, setMore] = React.useState({ rows: [], next: undefined, loading: false });
  React.useEffect(() => setMore({ rows: [], next: undefined, loading: false }), [firstUrl]);
  const next = more.next === undefined ? data?.next : more.next;
  const loadMore = async () => {
    if (!next || more.loading) return;
    setMore((m) => ({ ...m, loading: true }));
    try {
      const res = await fetch(inboxUrl({ ws, from, to, view, segment, filters: applied, sort, cursor: next }));
      const body = res.ok ? await res.json() : null;
      setMore((m) => ({ rows: [...m.rows, ...(body?.replays ?? [])], next: body?.next ?? null, loading: false }));
    } catch {
      setMore((m) => ({ ...m, loading: false }));
    }
  };
  const all = [...(data?.replays ?? []), ...more.rows];
  const [filters, setFilters] = React.useState({ converted: false, crashed: false, friction: false, long: false });

  const rangeLabel =
    rangeKey === 'custom' && custom
      ? `${cal.labels[start]} – ${cal.labels[end]}`
      : (cal.ranges.find((r) => r.key === rangeKey) ?? cal.ranges[cal.ranges.length - 1]).label;

  const toggle = (key) => setFilters((f) => ({ ...f, [key]: !f[key] }));
  const shown = all.filter(
    (r) =>
      (!filters.converted || r.converted) &&
      (!filters.crashed || crashFlag(r)?.severity === 'broken') &&
      (!filters.friction || hasFriction(r)) &&
      (!filters.long || r.seconds >= MIN_LONG_S),
  );
  // E10: each visit opens a few seconds before the moment the report is about.
  const open = (session) => onNavigate?.('replays', { session, ...(initial.at ? { at: initial.at } : {}) });

  const chip = (key, label) => (
    <Chip
      size="small"
      label={label}
      onClick={() => toggle(key)}
      variant={filters[key] ? 'filled' : 'outlined'}
      color={filters[key] ? 'primary' : 'default'}
    />
  );

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6" sx={{ mb: 0.5 }}>
        {ROOMS.sessions.heading} — {wsName}
      </Typography>
      {/*
        * WHY THIS LINE IS HERE (2026-09-01). A recording is evidence for a
        * finding, not a feed to browse: 1,641 recordings cover 8.9% of
        * sessions, so "watch your visitors" is a promise most sessions cannot
        * keep. Opened from a finding the player lands on the moment that
        * finding is about.
        */}
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: recordedLine(share) ? 0.5 : 2 }}>
        Recordings open from a to-do, a visit or a stuck spot.
      </Typography>
      {/* [removed when published: a note that named a real site or a private business detail] */}
      {recordedLine(share) ? (
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>{recordedLine(share)}</Typography>
      ) : null}
      <Stack spacing={2}>
        {ws ? <WhatToWatch ws={ws} onOpen={open} /> : null}
        <Findings ws={ws} onNavigate={onNavigate} />
        <Box component="section" aria-label="Recordings">
          <Typography component="h3" variant="subtitle2">Recordings — {rangeLabel}</Typography>
          {ws ? <RecordingPausedNote ws={ws} /> : null}
          {recordingNetLine(data?.cappedToday) ? (
            <Typography role="status" variant="body2" sx={{ my: 1 }}>{recordingNetLine(data?.cappedToday)}</Typography>
          ) : null}
          <Stack direction="row" spacing={1} sx={{ my: 1, flexWrap: 'wrap', rowGap: 1, alignItems: 'center' }}>
            <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, v) => v && setView(v)} aria-label="Which recordings">
              <ToggleButton value="unwatched">Not watched</ToggleButton>
              <ToggleButton value="all">All</ToggleButton>
            </ToggleButtonGroup>
            <ToggleButtonGroup size="small" exclusive value={sort} onChange={(_, v) => v && setSort(v)} aria-label="Order">
              {SORTS.map((o) => (
                <ToggleButton key={o.key} value={o.key}>{o.label}</ToggleButton>
              ))}
            </ToggleButtonGroup>
            {SEGMENTS.map((sg) => (
              <Chip
                key={sg.key}
                size="small"
                label={sg.label}
                onClick={() => setSegment(segment === sg.key ? null : sg.key)}
                variant={segment === sg.key ? 'filled' : 'outlined'}
                color={segment === sg.key ? 'primary' : 'default'}
              />
            ))}
          </Stack>
          <Box component="form" onSubmit={(e) => { e.preventDefault(); setApplied(draft); }} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 1, alignItems: 'center' }} aria-label="Filter recordings">
            {FILTERS.map((f) => (
              <TextField
                key={f.key}
                size="small"
                label={f.label}
                placeholder={f.placeholder}
                select={Boolean(f.options)}
                value={draft[f.key] ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                sx={{ minWidth: f.options ? 120 : 150 }}
              >
                {f.options ? [<MenuItem key="" value="">Any</MenuItem>, ...f.options.map((o) => <MenuItem key={o} value={o}>{o}</MenuItem>)] : null}
              </TextField>
            ))}
            <Button type="submit" size="small" variant="outlined">Apply filters</Button>
          </Box>
          {data ? (
            <Box sx={{ mt: 0.25, mb: 1.5 }}>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                {inboxLine({ view, count: all.length, more: Boolean(next), sort })}
                {sort === 'friction' && all.length > 0 ? ` ${FRICTION_LINE}` : ''}
              </Typography>
              {/* D18: true to packages/tracker/src/rec.ts E3 — said once, under the count. */}
              <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0 }}>{ROOMS.sessions.note}</Typography>
            </Box>
          ) : null}
          <LiveState error={error} loading={!data && !error} what="replays need" shape="table" onRetry={retry} />
          {data &&
            (all.length === 0 ? (
              view === 'all' && !segment && Object.keys(applied).length === 0 ? <EmptyReplays ws={ws} /> : null
            ) : (
              <>
                <Stack direction="row" spacing={1} sx={{ mb: 1.5, flexWrap: 'wrap', rowGap: 1 }}>
                  {chip('converted', 'Converted')}
                  {chip('crashed', 'Crashed')}
                  {chip('friction', 'Has friction')}
                  {chip('long', `≥ ${MIN_LONG_S}s`)}
                  {shown.length < all.length && (
                    <Typography variant="caption" sx={{ color: 'text.secondary', alignSelf: 'center' }}>
                      {shown.length} of {all.length} recordings match
                    </Typography>
                  )}
                </Stack>
                {shown.length === 0 ? (
                  <Typography variant="body2" sx={{ color: 'text.secondary', my: 4 }}>
                    No recordings match these filters.
                  </Typography>
                ) : (
                  <TableScroll label="Recordings">
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>Started</TableCell>
                        <TableCell>Entry → exit</TableCell>
                        <TableCell>Device</TableCell>
                        <TableCell>Country</TableCell>
                        <TableCell>Channel</TableCell>
                        <TableCell align="right">Length</TableCell>
                        <TableCell align="right">Engaged</TableCell>
                        <TableCell align="right">Events</TableCell>
                        <TableCell>Flags</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {shown.map((r) => (
                        <TableRow key={r.session} hover onClick={() => open(r.session)} sx={{ cursor: 'pointer' }}>
                          <TableCell sx={{ whiteSpace: 'nowrap' }}>{r.startedAt}</TableCell>
                          {/* CVL-580 review F6: entry → exit in full, wrapped, like Recordings' list (it was cut with "…"). break-word, not
                              anywhere: a phone's table scrolls sideways, and "anywhere" let it squeeze this column to ~40px (D2). */}
                          <TableCell sx={{ minWidth: 160, maxWidth: 280, overflowWrap: 'break-word' }}>
                            {r.entryPath ?? '—'}
                            {r.exitPath && r.exitPath !== r.entryPath ? ` → ${r.exitPath}` : ''}
                          </TableCell>
                          <TableCell>{r.device ?? '—'}</TableCell>
                          <TableCell>{r.country ?? '—'}</TableCell>
                          <TableCell>{r.channel ? channelName(r.channel) : '—'}</TableCell>
                          {/* CVL-763 follow-up: right-aligned, so tabular by the theme, but Schibsted's tabular figures spread its colons
                              ("15 : 25"); normal figures here, as Traffic's cells. */}
                          <TableCell align="right" sx={{ fontVariantNumeric: 'normal' }}>{clock(r.seconds * 1000)}</TableCell>
                          <TableCell align="right">{fmtEngaged(r.engagedMs)}</TableCell>
                          <TableCell align="right">{r.events ?? '—'}</TableCell>
                          <TableCell>
                            <Stack direction="row" spacing={0.5}>
                              {r.converted && <Chip size="small" label="Converted" sx={tinted(SEVERITIES.win.color)} />}
                              {/* Red only for the owner's own errors; browser noise is neutral (#9). */}
                              {crashFlag(r) && (
                                <Chip
                                  size="small"
                                  label={crashFlag(r).label}
                                  title={crashFlag(r).title}
                                  sx={crashFlag(r).severity ? tinted(SEVERITIES.broken.color) : undefined}
                                />
                              )}
                              {r.truncated && <Chip size="small" label="Truncated" />}
                              {r.watched && <Chip size="small" label="Watched" variant="outlined" />}
                            </Stack>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  </TableScroll>
                )}
                {next ? (
                  <Button size="small" onClick={loadMore} disabled={more.loading} sx={{ mt: 1 }}>
                    {more.loading ? 'Loading…' : 'Show more'}
                  </Button>
                ) : null}
              </>
            ))}
        </Box>
        <ReplaysFooter onNavigate={onNavigate} />
      </Stack>
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

ReplaysCold.propTypes = ReplaysGrid.propTypes;
