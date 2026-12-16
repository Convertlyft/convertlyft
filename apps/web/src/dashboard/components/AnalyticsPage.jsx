import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Skeleton from '@mui/material/Skeleton';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Grid from '@mui/material/Grid';
import Typography from '@mui/material/Typography';
import AcquisitionSection from './AcquisitionSection';
import AnalyticsScroll from './AnalyticsScroll';
import AnalyticsTiles from './AnalyticsTiles';
import { useSiteType } from '../internals/useSiteType';
import BehaviorSection from './BehaviorSection';
import SearchConsoleSection from './SearchConsoleSection';
import { TilesSkeleton } from './AnalyticsSkeleton';
import { evidenceChipSx } from './AnalyticsCard';
import TooSlowCard from './TooSlowCard';
import Copyright from '../internals/components/Copyright';
import EmptyState from '../internals/components/EmptyState';
import { useLiveJson } from '../internals/useLiveJson';
import { CONNECT_BASE } from '../internals/channels-logic';
import { meaningLine, meaningNames } from '../internals/eventMeaningCopy';
import { priorWindow } from '../internals/analyticsInsights';
import { COMPARE_FAILED_LINE, emptyLine, freshData, headerLine, ownVisitsEmptyLine, isRefused, noCompareLine, priorArchivedLine, priorTooSlowLine, tooSlowLine, trafficAnswer } from '../internals/analyticsModel';
import { metricFor } from '../internals/homeMetrics';
import { botsLine } from '../internals/homeFormat';
import { tagState } from '../internals/install-verify';
import AnswerBanner from '../blocks/AnswerBanner';
import PlaceTabs from '../blocks/PlaceTabs';
import PagesTab from './analytics/PagesView';
import { TRAFFIC_TABS } from '../internals/places';
import { windowReady } from '../internals/data/calendar';
import { span } from '../internals/homeFormat';
import { crossesSoftwareGraphicsDay, visitRuleNote } from '../internals/visitRuleNote';
import { formatRoute } from '../internals/route';
import { ROOMS, EVIDENCE } from '../../../../../packages/db/src/owner-words';

// PT26: what the site's own events mean, under the scroll card — its own chunk, so the room's entry stays in budget.
const EventMeaningsCard = React.lazy(() => import('./EventMeaningsCard'));
// CVL-340 Story 11: visits before buying (attribution), its own chunk for the same reason.
const AttributionCard = React.lazy(() => import('./AttributionCard'));
const ROOM_SX = { width: '100%', maxWidth: { sm: '100%', md: '1700px' } };

/**
 * ANALYTICS, REDESIGNED (app audit 2026-09-30, 04-understand/analytics). For
 * the chosen dates: where visits came from and which of those sources brought
 * visits that converted, then what people did. One h1 and the dates; three
 * tiles; "Where visits come from" beside "From Google search"; "What people
 * did" beside "How far people scroll". Each card loads and fails on its own.
 *
 * ONE READ OF EACH PER LOAD (PR #361, now calendar.js windowReady): nothing is
 * read until the window is the site's own. Compare adds one read of the window
 * just before, and only when a full one exists (priorWindow). The Google card
 * sits at the same place in the tree in every state, so it mounts once and
 * never asks Google again when /analytics answers, fails or is tried again.
 */
export default function AnalyticsPage({ ws, wsName, workspaces, cal, rangeKey, custom, params = {}, onNavigate, onRangeChange, compare = false, rosterStatus }) {
  const siteType = useSiteType(ws); // S10-1: the result in the site type's word, as on Home
  const { start, end } = cal.windowOf(rangeKey, custom);
  const from = cal.dateOfIndex(start);
  const to = cal.dateOfIndex(end);
  const ready = windowReady(cal, rosterStatus);
  // CVL-388 S15b: Traffic › Pages (?tab=pages) reads /pages alone; Sources reads /analytics.
  const pagesTab = params.tab === 'pages';
  const { data, error, retry } = useLiveJson(ready && !pagesTab ? `/analytics?ws=${ws}&from=${from}&to=${to}` : null);

  const pw = ready && compare && !pagesTab ? priorWindow(start, end) : null;
  const priorFrom = pw ? cal.dateOfIndex(pw.start) : null;
  const priorTo = pw ? cal.dateOfIndex(pw.end) : null;
  const priorRead = useLiveJson(pw ? `/analytics?ws=${ws}&from=${priorFrom}&to=${priorTo}` : null);
  const priorData = priorRead.data;
  // CVL-523: why visits step down on the rule's day, on a site that had such visits.
  const { data: rule } = useLiveJson(ws && crossesSoftwareGraphicsDay(from, to) ? `/visit-rule-note?ws=${ws}` : null);
  const ruleNote = visitRuleNote({ from, to, affected: rule?.affected });
  // CVL-921 S11: the likely-bot visits left out of these days.
  const { data: botRead } = useLiveJson(ws && from && to ? `/bots?ws=${ws}&from=${from}&to=${to}` : null);
  const botNote = botsLine(botRead?.n, botRead?.idle);
  // An empty window before compares against nothing: no "was" lines at all.
  // CVL-832: a stale window before (served for a too_slow read) is no comparison: its age shows nowhere.
  const prior = freshData(priorData) && (priorData.sessions ?? 0) > 0 ? priorData : null;
  // The window the header names beside these dates: dropped once the prior read finds nothing (the note says so) or
  // fails (no "was" lines show, so nothing is compared).
  const comparing = pw && (prior || (!priorData && !priorRead.error)) ? priorFrom : null;

  const range = span(from, to);
  const days = end - start + 1;
  // The range ends today, so its last day is still counting.
  const partial = end === cal.days - 1;
  const read = error ? 'error' : !data ? 'loading' : isRefused(data) ? 'refused' : (data.sessions ?? 0) === 0 ? 'empty' : 'data';
  // CVL-500: an empty window asks /install-verify whether the tag works — read only then, once.
  // "Check your install" when nothing ever arrived, when the tag went quiet (as before), or when that read
  // failed and we cannot tell; the owner's own visits in the last day mean it works and nobody else came yet.
  const verifyRead = useLiveJson(read === 'empty' && ws ? `/install-verify?ws=${ws}` : null);
  const tag = verifyRead.error ? 'unread' : tagState(verifyRead.data);
  // CVL-624: the room lands in one piece. The window before (its "was" lines, its note) and, for an empty window, the
  // install read (its button) are waited for, so nothing they bring pushes what is already on screen.
  const waiting = (pw && !priorData && !priorRead.error) || (read === 'empty' && ws && !verifyRead.data && !verifyRead.error);
  const state = waiting ? 'loading' : read;
  // CVL-763 follow-up (Orch ruling (b)): the meanings card's own read (one url, one shared request), so each key of the
  // site's own in "What people did" carries its stored meaning. Nothing stored: the key shows alone.
  const meaningsRead = useLiveJson(state === 'data' && ws ? `${CONNECT_BASE}/connect/events/meanings?ws=${ws}` : null);
  const names = meaningNames(siteType);
  const meanings = new Map((meaningsRead.data?.events ?? []).map((e) => [e.key, meaningLine(e, names)]).filter(([, line]) => line));

  let compareNote = null;
  if (compare && ready && !pw) compareNote = noCompareLine(days, from);
  // The main card already says it when this window is refused; the note is only for a refused window before.
  else if (pw && (isRefused(priorData) || priorData?.stale) && !isRefused(data)) {
    // CVL-582 S17c GATE 8: refused because it reaches an archived month, not for time.
    compareNote = priorData.refused === 'archived' ? priorArchivedLine(priorData.months) : priorTooSlowLine(priorFrom, priorTo);
  }
  else if (isRefused(data)) compareNote = null;
  // CVL-921 S16: the window before failed to load: its "was" lines are gone, and that is said.
  else if (pw && priorRead.error && !error) compareNote = COMPARE_FAILED_LINE;
  else if (pw && priorData && !prior) compareNote = `No comparison: nothing was recorded in ${span(priorFrom, priorTo)}.`;

  // A channel row opens its visits in Sessions, with the range kept (#/sessions?channel=…).
  const sessionsHref = (channel) =>
    formatRoute(
      {
        page: 'sessions', ws, rangeKey, compare: compare ? true : null, params: { channel },
        fromIso: rangeKey === 'custom' ? from : null, toIso: rangeKey === 'custom' ? to : null,
      },
      { defaultWs: null },
    );
  // The open tab is kept in the URL (&tab=sources), so a reload or a shared link opens it.
  const onTab = (t) => onNavigate?.('analytics', { ...params, tab: t === 'sources' ? 'sources' : undefined });
  const pageviews = data?.eventDaily?.find((e) => e.key === 'pageview')?.daily ?? [];
  const conversions = (data?.channels ?? []).reduce((a, c) => a + (c.conversions ?? 0), 0);
  const half = { xs: 12, lg: 6 };
  const answer = state === 'data' ? trafficAnswer(data, metricFor('conversions', siteType).noun, siteType) : null;
  const title = (
    <Typography component="h1" variant="h4" sx={{ fontSize: { xs: '1.375rem', sm: '1.5rem' }, fontWeight: 600, fontVariantNumeric: 'normal', overflowWrap: 'anywhere' }}>
      {ROOMS.analytics.heading} — {wsName}
    </Typography>
  );
  const tabs = (
    <Box sx={{ mb: 2 }}>
      <PlaceTabs tabs={TRAFFIC_TABS} page={pagesTab ? 'pages' : 'sources'} label={ROOMS.analytics.menu}
        onNavigate={(t) => onNavigate?.('analytics', t === 'pages' ? { tab: 'pages' } : {})} />
    </Box>
  );
  // A page's name opens Page detail over the tab (Dashboard draws it for ?page=).
  const openPage = (path) => onNavigate?.('analytics', { ...params, page: path });

  if (pagesTab) {
    return (
      <Box sx={ROOM_SX}>
        <Box component="header" sx={{ mb: 2 }}>
          {title}
          <Typography variant="caption" component="div" sx={{ mt: 0.5, color: 'text.secondary' }}>{headerLine({ from, to, priorFrom: null, priorTo: null, at: null })}</Typography>
        </Box>
        {tabs}
        <PagesTab ws={ws} cal={cal} rangeKey={rangeKey} custom={custom} rosterStatus={rosterStatus} onRangeChange={onRangeChange} siteType={siteType} onOpen={openPage} picked={params.page ?? null}
          grouped={params.group === 'type'} onGroup={(on) => onNavigate?.('analytics', { ...params, group: on ? 'type' : undefined, page: undefined })}
          everSessions={workspaces?.find((w) => w.id === ws)?.sessions ?? null} onNavigate={onNavigate} />
        <Copyright sx={{ my: 4 }} />
      </Box>
    );
  }

  return (
    <Box sx={ROOM_SX}>
      <Box component="header" sx={{ mb: 2 }}>
        {title}
        <Typography variant="caption" component="div" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.25, mt: 0.5, color: 'text.secondary' }}>
          {/* CVL-624: the line is drawn over an unseen copy of its longest form (compared with the window before, updated
              at), so it is as tall in every state and the room does not move when either read lands, whatever it brings
              back. Only data, or a read still on its way, names the window before: otherwise there is nothing to compare. */}
          <Box component="span" sx={{ display: 'inline-grid' }}>
            <Box component="span" sx={{ gridArea: '1 / 1' }}>
              {headerLine({ from, to, priorFrom: state === 'data' || state === 'loading' ? comparing : null, priorTo, at: state === 'data' ? data.at : null, stale: state === 'data' && data.stale === true })}
            </Box>
            <Box component="span" aria-hidden="true" sx={{ gridArea: '1 / 1', visibility: 'hidden' }}>
              {headerLine({ from, to, priorFrom: pw ? priorFrom : null, priorTo, at: '00:00' })}
            </Box>
          </Box>
          <Box component="span" aria-hidden={state !== 'data' || undefined} sx={{ display: 'inline-flex', alignItems: 'center', gap: 1, flexBasis: { xs: '100%', sm: 'auto' }, visibility: state === 'data' ? 'visible' : 'hidden' }}>
            <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>·</Box>
            {/* CVL-921 S11: drawn over an unseen copy of its longest form, as the line above (CVL-624), so the room does
                not move when the likely-bot count lands after the first paint (a phone wraps the longer line). */}
            <Box component="span" sx={{ display: 'inline-grid' }}>
              <Box component="span" sx={{ gridArea: '1 / 1' }}>{botNote}</Box>
              <Box component="span" aria-hidden="true" sx={{ gridArea: '1 / 1', visibility: 'hidden' }}>{botsLine(999_999, 999_999)}</Box>
            </Box>
            <Chip variant="outlined" label={EVIDENCE.measured} title="Counted from what our tag recorded on your site" sx={evidenceChipSx} />
          </Box>
        </Typography>
      </Box>

      {tabs}
      <Grid container spacing={2} columns={12} sx={{ alignItems: 'flex-start' }}>
        <Grid size={12}>
          {/* S7-2 (Look C layer 1): the answer, from the channels table and tiles below. */}
          {answer ? (
            <Box sx={{ mb: 2 }}>
              <AnswerBanner><Box component="strong">{answer.lead}</Box>{answer.text}</AnswerBanner>
            </Box>
          ) : state === 'loading' ? (
            // CVL-624: the band's own shape while loading (two lines on a phone, one at a desk), in the same box as the
            // tiles: a read that is not data puts its card in their place, and nothing on screen moves.
            <Box sx={{ mb: 2 }} aria-hidden="true">
              <AnswerBanner block="answer-loading">
                <Skeleton variant="text" width="85%" />
                <Skeleton variant="text" width="55%" sx={{ display: { md: 'none' } }} />
              </AnswerBanner>
            </Box>
          ) : null}
          {state === 'data' ? <AnalyticsTiles data={data} prior={prior} siteType={siteType} /> : null}
          {state === 'data' && ruleNote ? (
            <Typography variant="caption" data-traffic="visit-rule-note" sx={{ display: 'block', color: 'text.secondary', mt: 1 }}>{ruleNote}</Typography>
          ) : null}
          {state === 'loading' ? <TilesSkeleton /> : null}
          {state === 'error' ? (
            <Card variant="outlined" role="alert" sx={{ display: 'flex', flexDirection: 'column', gap: 1.75, p: { xs: 2, sm: 2.5 } }}>
              <Typography variant="body2" sx={{ maxWidth: '72ch' }}>
                We couldn’t load visits for {range} just now. Nothing is lost and nothing you did caused it.
              </Typography>
              <Button size="small" variant="outlined" onClick={retry} sx={{ alignSelf: 'flex-start', minHeight: { xs: 44, sm: 0 } }}>
                Try again
              </Button>
            </Card>
          ) : null}
          {state === 'refused' ? <TooSlowCard line={tooSlowLine(from, to)} read={data} rangeKey={rangeKey} onRangeChange={onRangeChange} /> : null}
          {state === 'empty' ? (
            <EmptyState
              align="left"
              action={
                tag === 'never' || tag === 'silent' || tag === 'unread' ? (
                  <Button size="small" variant="contained" onClick={() => onNavigate?.('install')} sx={{ minHeight: { xs: 44, sm: 0 } }}>
                    Check your install
                  </Button>
                ) : tag ? (
                  <Button size="small" variant="text" onClick={() => onNavigate?.('install')} sx={{ minHeight: { xs: 44, sm: 0 } }}>
                    See install details
                  </Button>
                ) : null
              }
            >
              {tag === 'own_visits_only' ? ownVisitsEmptyLine(from, to) : emptyLine(from, to)}
            </EmptyState>
          ) : null}
          {/* CVL-624: under the tiles it explains, so it lands with them and moves nothing above. */}
          {compareNote && state !== 'loading' ? (
            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 1 }}>{compareNote}</Typography>
          ) : null}
        </Grid>
        {/* CVL-624: nothing below the tiles is drawn until the read lands (an element that was never on screen cannot
            jump). Search Console and Attribution stay mounted, unseen, so their reads still start with /analytics. */}
        {state === 'data' ? (
          <Grid size={half}>
            <AcquisitionSection data={data} prior={prior} range={range} tab={params.tab} onTab={onTab} sessionsHref={sessionsHref} sourcesUrl={`/sources?ws=${ws}&from=${from}&to=${to}`} siteType={siteType} />
          </Grid>
        ) : null}
        <Grid size={half} sx={{ display: state === 'loading' ? 'none' : undefined }}>
          <SearchConsoleSection ws={ws} from={from} to={to} ready={ready} onNavigate={onNavigate} />
        </Grid>
        {/* [removed when published: a note that named a real site or a private business detail]
            after it (+2.4–3 s on a cold load); it draws its own skeleton until they answer. */}
        {(state === 'data' || state === 'loading') && ws ? (
          <Grid size={12} sx={{ display: state === 'loading' ? 'none' : undefined }}>
            <React.Suspense fallback={null}>
              <AttributionCard ws={ws} from={from} to={to} range={range} />
            </React.Suspense>
          </Grid>
        ) : null}
        {state === 'data' ? (
          <Grid size={{ xs: 12, lg: 8 }}>
            <BehaviorSection
              data={data}
              prior={prior}
              from={from}
              to={to}
              priorFrom={priorFrom}
              priorTo={priorTo}
              partial={partial}
              conversions={conversions}
              range={range}
              meanings={meanings}
            />
          </Grid>
        ) : null}
        {state === 'data' ? (
          <Grid size={{ xs: 12, lg: 4 }}>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <AnalyticsScroll scroll={data.scroll} pageviews={pageviews} range={range} />
              {ws ? (
                <React.Suspense fallback={null}>
                  <EventMeaningsCard ws={ws} />
                </React.Suspense>
              ) : null}
            </Box>
          </Grid>
        ) : null}
      </Grid>
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

AnalyticsPage.propTypes = {
  cal: PropTypes.object.isRequired,
  compare: PropTypes.bool,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  onNavigate: PropTypes.func,
  onRangeChange: PropTypes.func,
  params: PropTypes.object,
  rangeKey: PropTypes.string,
  rosterStatus: PropTypes.string,
  ws: PropTypes.string,
  workspaces: PropTypes.array,
  wsName: PropTypes.string,
};
