import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Dialog from '@mui/material/Dialog';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import ChevronLeftRoundedIcon from '@mui/icons-material/ChevronLeftRounded';
import Copyright from '../internals/components/Copyright';
import { windowReady } from '../internals/data/calendar';
import { fullNumber } from '../internals/homeFormat';
import { useLiveJson } from '../internals/useLiveJson';
import {
  NO_FILTERS,
  PAGE_SIZE,
  checkoutNote,
  didGroups,
  filtersActive,
  activeFilters,
  DID_FAILED,
  DID_UNCOUNTED,
  sessionsTooSlowLine,
  filtersFrom,
  listHeader,
  menus,
  noMatch,
  paramsFor,
  rangeWords,
  saleCaption,
  scopeLine,
  sessionsUrl,
  viewTabs,
} from '../internals/sessionsPage';
import SessionsFilters from './sessions/SessionsFilters';
import SessionsList from './sessions/SessionsList';
import { SessionsEmpty, SessionsError, SessionsNoMatch, SessionsSkeleton } from './sessions/SessionsStates';
import TooSlowCard from './TooSlowCard';
import SessionsViews from './sessions/SessionsViews';
import StoppedVisits from './sessions/StoppedVisits';
import { stoppedFrom } from '../internals/stoppedVisits';
import VisitPane, { Stepper } from './sessions/VisitPane';
import { ROOMS } from '../../../../../packages/db/src/owner-words';
import AnswerBanner from '../blocks/AnswerBanner';
import Tile from '../blocks/Tile';
import TileRow from '../blocks/TileRow';

// SESSIONS (redesign, app audit 2026-09-30, 04-understand/sessions; critic
// round 2 passed). Find the visits behind a problem or a number anywhere in the
// chosen dates, and read what that person did, page by page, with the replay one
// click away. Quick views with range counts, "what they did, but not", the list
// beside the open visit on a computer (a sheet on a phone). Everything on screen
// lives in the URL, so a filtered list and its visit can be shared and reloaded.

// "Show 50 older": the pages after the first, read with the server's cursor and
// appended. A new request (range, view, filter or sort) starts again at page one.
function useMorePages(url, firstNext) {
  const [state, setState] = React.useState({ url: null, rows: [], next: null, loading: false, error: false });
  const latest = React.useRef(url);
  latest.current = url;
  const cur = state.url === url ? state : { url, rows: [], next: null, loading: false, error: false };
  const next = cur.rows.length ? cur.next : (firstNext ?? null);
  const load = async () => {
    if (!next || cur.loading) return;
    setState({ ...cur, loading: true, error: false });
    try {
      const res = await fetch(`${url}&cursor=${encodeURIComponent(next)}`);
      if (!res.ok) throw new Error(String(res.status));
      const body = await res.json();
      if (latest.current === url) {
        setState({ url, rows: [...cur.rows, ...body.sessions], next: body.next ?? null, loading: false, error: false });
      }
    } catch {
      if (latest.current === url) setState({ ...cur, loading: false, error: true });
    }
  };
  return { rows: cur.rows, next, loading: cur.loading, error: cur.error, load };
}

// CVL-889 S5: opened on a funnel step's "Who stopped here?" (?stop=&steps=), Visits lists that step's stopped visits.
export default function SessionsGrid(props) {
  const stop = stoppedFrom(props.params);
  return stop ? <StoppedVisits {...props} stop={stop} /> : <AllVisits {...props} />;
}

function AllVisits({ ws, wsName, workspaces, cal, rangeKey, custom, params, onNavigate, onRangeChange, rosterStatus }) {
  const theme = useTheme();
  const wide = useMediaQuery(theme.breakpoints.up('lg'), { noSsr: true });
  const phone = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const { start, end } = cal.windowOf(rangeKey, custom);
  const from = cal.dateOfIndex(start);
  const to = cal.dateOfIndex(end);
  // The view, filters, sort and open visit come from the route; an Analytics
  // channel row opens here with its channel on (#/sessions?channel=paid, #372).
  const filters = filtersFrom(params);
  const session = params?.session ?? null;
  const go = (f, id) => onNavigate('sessions', paramsFor(f, id));
  // A new view, filter or sort opens its newest match, so the open visit goes.
  const change = (patch) => go({ ...filters, ...patch });
  const select = (id) => go(filters, id);
  const clear = () => go({ ...NO_FILTERS, sort: filters.sort });

  // Every view, filter and the sort run on the server across the whole range.
  const url = sessionsUrl({ ws, from, to, filters });
  // Nothing is read until the window is the site's own (calendar.js windowReady).
  const { data: read, error, retry } = useLiveJson(windowReady(cal, rosterStatus) ? url : null);
  // QA-012: a read refused for time is its own state, never a list (or an empty one).
  const refused = Boolean(read?.refused);
  const fresh = refused ? null : read;
  const more = useMorePages(url, fresh?.next);
  // A new view or filter keeps the last answer for this range on screen, dimmed,
  // until the server's arrives — the filter bar never unmounts under the cursor.
  const kept = React.useRef({ key: null, data: null });
  const rangeId = `${ws}|${from}|${to}`;
  if (fresh) kept.current = { key: rangeId, data: fresh };
  const data = error ? null : (fresh ?? (kept.current.key === rangeId ? kept.current.data : null));
  const reloading = Boolean(data && !fresh);

  const rows = data ? [...data.sessions, ...more.rows] : [];
  const total = data?.total ?? 0;
  const matched = data?.matched ?? total;
  // QA-013: what the visits did is its own read (per range, never per filter), so the list never waits on it.
  const didRead = useLiveJson(windowReady(cal, rosterStatus) ? `/sessions-did?ws=${ws}&from=${from}&to=${to}` : null);
  const counts = data?.counts ? { ...data.counts, did: didRead.data?.did ?? [] } : null;
  const didUncounted = didRead.data?.counted === false;
  const didFailed = Boolean(didRead.error);
  const saleSteps = data?.saleSteps ?? [];
  const saleRules = data?.saleRules ?? [];
  const sale = saleCaption(saleSteps, counts?.did, saleRules);
  // QA-114: a to-do's "Watch these visits" (open=first) opens the newest match on a phone too, not a bare list.
  const shown = session ?? (params?.open === 'first' && rows.length ? rows[0].id : null);
  // On a computer the newest match is open beside the list without a click.
  const open = shown ?? (wide && rows.length ? rows[0].id : null);
  const index = rows.findIndex((r) => r.id === open);
  // The pager counts what "Back to N visits" counts (Orchestrator after QA-114: "Back to 59" beside "1 of 50"): every
  // match, not just the 50 loaded; Next loads the next page when it gets there.
  const position = index >= 0 ? { index, total: Math.max(rows.length, Number(matched) || 0), hasNext: index < rows.length - 1 || Boolean(more.next) } : null;

  // "›" on the last loaded row loads the next 50, then moves on.
  const pending = React.useRef(null);
  React.useEffect(() => {
    if (pending.current != null && rows.length > pending.current) {
      const id = rows[pending.current].id;
      pending.current = null;
      select(id);
    }
  });
  const onNext = () => {
    if (index < rows.length - 1) select(rows[index + 1].id);
    else if (more.next) {
      pending.current = index + 1;
      more.load();
    }
  };
  const onPrev = () => index > 0 && select(rows[index - 1].id);
  const watch = (id) => onNavigate('replays', { session: id });

  const roster = (workspaces ?? []).find((w) => w.id === ws);
  const coversAll = Boolean(cal.startKnown) && start === 0;
  const head = (
    <Typography component="h2" variant="h6">
      {ROOMS.sessions.heading} — {wsName}
    </Typography>
  );

  let body;
  if (error) body = <SessionsError onRetry={retry} />;
  else if (refused) {
    body = <TooSlowCard line={sessionsTooSlowLine(from, to, activeFilters(filters, null).map((f) => f.label))} read={read} rangeKey={rangeKey} onRangeChange={onRangeChange} />;
  }
  else if (!data) body = <SessionsSkeleton wide={wide} phone={phone} />;
  else if (total === 0) {
    body = <SessionsEmpty neverArrived={roster?.sessions === 0} range={rangeWords(from, to)} onInstall={() => onNavigate('install')} />;
  } else {
    const note = filtersActive(filters) ? checkoutNote({ matched, checkoutOnly: data.checkoutOnly }) : null;
    const complete = Boolean(fresh) && !more.next;
    const left = Math.min(PAGE_SIZE, matched - rows.length);
    const list = (
      <SessionsList
        rows={rows}
        selectedId={open}
        onSelect={select}
        onReplay={watch}
        header={listHeader({ shown: rows.length, matched, complete })}
        more={more}
        complete={complete}
        moreLabel={left > 0 ? (filters.sort === 'newest' ? `Show ${left} older` : `Show the next ${left}`) : 'Show more'}
        saleTitle={sale}
        withYear={from.slice(0, 4) !== to.slice(0, 4)}
        phone={phone}
        dim={reloading}
      />
    );
    body = (
      <>
        {/* S7-2 (Look C layer 1): the scope line is the room's answer; the four views' counts are its tiles. */}
        <Box sx={{ opacity: reloading ? 0.5 : 1 }}>
          <AnswerBanner>{scopeLine({ total, matched, filters, saleSteps, saleRules, did: counts?.did, from, to })}</AnswerBanner>
        </Box>
        {/* On a phone the view tabs below carry the same four counts, so the tiles are a computer's only. */}
        <Box sx={{ display: { xs: 'none', md: 'block' } }}>
          <TileRow>
            {viewTabs(counts).map((v) => <Tile key={v.key} label={v.label} value={fullNumber(v.n)} />)}
          </TileRow>
        </Box>
        <Box>
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>{sale}</Typography>
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>Your own visits are left out.</Typography>
        </Box>
        {note && <Alert severity="info" icon={false}>{note}</Alert>}
        <SessionsViews tabs={viewTabs(counts)} value={filters.view} onChange={(v) => change({ view: v })} titles={{ converted: sale }} />
        <SessionsFilters
          filters={filters}
          counts={counts}
          menus={menus(counts)}
          groups={didGroups(counts?.did)}
          withReplay={counts?.views?.withReplay ?? 0}
          onChange={change}
          onClear={clear}
          active={filtersActive(filters)}
          phone={phone}
        />
        {didUncounted || didFailed ? (
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: -1 }}>
            {didFailed ? DID_FAILED : DID_UNCOUNTED}
          </Typography>
        ) : null}
        {matched === 0 && fresh ? (
          <SessionsNoMatch advice={noMatch(filters, { counts, site: wsName, coversAll, days: end - start + 1 })} onRemove={change} onClear={clear} />
        ) : wide ? (
          <Stack direction="row" spacing={2} sx={{ alignItems: 'flex-start' }}>
            <Box sx={{ width: 500, flexShrink: 0 }}>{list}</Box>
            {open && (
              <Card key={open} variant="outlined" sx={{ flex: 1, minWidth: 0, p: 2.5, position: 'sticky', top: 16, maxHeight: 'calc(100vh - 32px)', overflow: 'auto' }}>
                <VisitPane ws={ws} sessionId={open} saleKeys={saleSteps} site={wsName} position={position} onPrev={onPrev} onNext={onNext} onWatch={watch} onNewest={() => go(filters)} />
              </Card>
            )}
          </Stack>
        ) : (
          list
        )}
      </>
    );
  }

  return (
    <Stack spacing={2} sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      {head}
      {body}
      {/* QA-114: the visit opens on its id alone; a refused or failed list read must not keep it shut. */}
      {/* The name goes on the dialog itself (MUI's root aria-label lands outside role="dialog"; axe aria-dialog-name). */}
      <Dialog fullScreen open={!wide && Boolean(shown)} onClose={() => go(filters)} slotProps={{ paper: { 'aria-label': 'A visit' } }}>
        <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', px: 1, py: 0.5, borderBottom: '1px solid', borderColor: 'divider' }}>
          <Button color="inherit" startIcon={<ChevronLeftRoundedIcon />} onClick={() => go(filters)}>
            Back to {fullNumber(matched)} {matched === 1 ? 'visit' : 'visits'}
          </Button>
          <Stepper position={position} onPrev={onPrev} onNext={onNext} />
        </Stack>
        {shown && (
          <Box key={shown} sx={{ p: 2, overflow: 'auto' }}>
            <VisitPane ws={ws} sessionId={shown} saleKeys={saleSteps} site={wsName} onWatch={watch} onNewest={() => go(filters)} narrow showStepper={false} />
          </Box>
        )}
      </Dialog>
      <Copyright sx={{ my: 4 }} />
    </Stack>
  );
}

SessionsGrid.propTypes = { params: PropTypes.object };

AllVisits.propTypes = {
  cal: PropTypes.object.isRequired,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  onNavigate: PropTypes.func.isRequired,
  onRangeChange: PropTypes.func,
  params: PropTypes.object,
  rangeKey: PropTypes.string,
  rosterStatus: PropTypes.string,
  workspaces: PropTypes.array,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
