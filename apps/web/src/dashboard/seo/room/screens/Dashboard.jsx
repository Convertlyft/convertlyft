import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ConfirmCountry from '../ConfirmCountry';
import SearchConsoleView from './SearchConsoleView';
import AnswerBanner from '../../../blocks/AnswerBanner';
import Tile from '../../../blocks/Tile';
import TrafficMixBanner from '../../../components/TrafficMixBanner';
import FirstAuditLine from '../../../components/FirstAuditLine';
import { Pill, RoomHeader, RoomSkeleton, StateCard } from '../kit';
import { VIEW_TIPS } from '../tips';
import { VIEW_LABELS } from '../nav'; // S7-1: the heading says what the tab says (Overview)
import { roomAction, sayRefusal, useRoomRead } from '../api';
import { getLocationLabel } from '../../locations';
import { fmtDate, fmtNum, pathOf } from '../format';
import { findMarket } from '../markets';
import { siteTypeMeta } from '../../../internals/siteTypeCopy';
import { ActionButton, TAP_SX } from '../action';
import { makeBrief, useBriefSpend } from './makeBrief';
import { GSC_WAITING, GSC_WORDS } from '../gsc-state';
import { gscWaitingLine } from '../first-run';
import { sinceLastScanLine } from '../../../../../seo-change-summary.mjs'; // CVL-461 S21: the card's line is the bell's
import { countChange } from '../../../../../count-compare.mjs'; // CVL-921 S6: a % only when both periods have enough
import { GSC_REFUSED, RESULTS, SEO_EMPTY, SEO_OVERVIEW as OV, SEO_SETUP as T, seoDemandNote, seoMoveLine, seoOverviewAnswer } from '../../../../../../../packages/db/src/owner-words';

/** Header meta line: site · its type (PT27) · market · device · refreshed. */
export function metaLine(room, refreshedAt, market = null) {
  // Touch-ups #8: the market the URL names, else the primary.
  const m = findMarket(room?.markets, market) ?? (room?.markets ?? []).find((x) => x.primary) ?? (room?.markets ?? [])[0];
  let site = null;
  try { site = room?.site ? new URL(room.site).hostname.replace(/^www\./, '') : null; } catch { site = room?.site ?? null; }
  return [site, siteTypeMeta(room?.siteType), m ? (m.name ?? getLocationLabel(m.locationCode)) : null, m?.device ?? null, refreshedAt ? `search data refreshed ${fmtDate(refreshedAt)}` : null].filter(Boolean).join(' · ');
}

/**
 * CVL-388 S25 (grill Q27, research/seo4.md §3.1): the Overview. One answer sentence, three figures each against the
 * 28 days before (Google's visits and times shown, and results from search with their denominator), and the pages
 * getting more and less from Google. The crawl, the chain's steps, ranks and site health live on their own screens.
 */
export default function Dashboard({ ws, tab = null, room, tick, refresh, go, setParams = () => {}, toast }) {
  const flow = useRoomRead('flow', ws, {}, tick);
  const ov = useRoomRead('overview', ws, {}, tick);
  const o = ov.data;
  // S25 no-loss: the old "Search Console" tab, its own view one press from the Google tile.
  if (tab === 'search-console') return <SearchConsoleView ws={ws} tick={tick} refresh={refresh} onBack={() => setParams({ tab: undefined })} />;
  if (!o && ov.loading) return <RoomSkeleton />;
  const R = RESULTS[o?.siteType] ?? RESULTS.unknown;
  const fs = o?.fromSearch ?? { visits: 0, results: 0, prevVisits: 0, prevResults: 0, tracked: false };
  // CVL-521 item 6 (owner Q4: "—" means no change only): with no Search Console numbers, Google's tiles say why, and
  // link to the fix when there is one (the same link as the button above).
  const connectHref = `#/channels?ws=${encodeURIComponent(ws)}&connect=google_search_console`;
  const fix = GSC_WORDS[o?.searchConsole]?.button;
  const noGoogle = {
    value: OV.gscTile[o?.searchConsole] ?? OV.gscTile.waiting,
    vs: fix ? <Link href={connectHref} sx={{ ...TAP_SX, display: 'inline-flex', alignItems: 'center' }}>{fix}</Link> : null,
  };
  return (
    <>
      <RoomHeader title={VIEW_LABELS.dashboard} tip={VIEW_TIPS.dashboard} meta={metaLine(room, o?.window?.to ?? null)} />
      {ov.error ? <StateCard kind="failed" title="The Overview did not load." text={ov.error} action={<Button variant="contained" onClick={refresh}>Retry</Button>} /> : null}
      {(flow.data?.steps ?? []).some((x) => x.status === 'waiting') ? <ConfirmCountry ws={ws} site={room?.site} toast={toast} onDone={refresh} /> : null}
      <ChainStopped flow={flow.data} go={go} onRetry={async (fromStep) => {
        const r = await roomAction('run-flow', ws, { fromStep });
        // CVL-482 3.6 (owner Q8): a refusal (one already running, a cap) is the banner with its reason, never a toast that goes.
        if (!r.ok || r.body?.status === 'refused') return sayRefusal('run the SEO chain again', { ...r, reason: r.reason ?? r.body?.reason ?? 'It did not start.' });
        toast('The SEO chain is running again from that step.');
        refresh();
        return true;
      }} />
      {o ? (
        <Stack spacing={2} data-seo="overview">
          <AnswerBanner>{seoOverviewAnswer(o, R)}</AnswerBanner>
          {/* CVL-500 B: what the crawl found, from the room read (its real state), so the Overview is never all "—"
              while Site audit has results. */}
          <FirstAuditLine ws={ws} place="overview" room={room ?? null} />
          {!o.search && GSC_WORDS[o.searchConsole]?.button ? (
            <Box><Button variant="contained" href={connectHref}>{GSC_WORDS[o.searchConsole].button}</Button></Box>
          ) : null}
          {/* Design app-11: three tiles (Look C Tile) — Google's visits, results from search with the denominator, times
              shown. No sparkline: the shared Tile has none yet (S7-2); a real 28-day series from gsc_page_day then. */}
          <Box data-block="tiles" sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' } }}>
            <Tile label={OV.searchVisits} value={o.search ? fmtNum(o.search.clicks) : noGoogle.value} {...(o.search ? countChange(o.search.clicks, o.search.prevClicks) : {})}
              vs={o.search ? `${fmtNum(o.search.prevClicks)} the 28 days before` : noGoogle.vs} />
            <Tile label={`${R.headline} ${OV.fromSearch}`}
              value={fs.tracked ? `${fmtNum(fs.results)} of ${fmtNum(fs.visits)}${fs.visits ? ` (${Math.round((fs.results / fs.visits) * 100)}%)` : ''}` : '—'}
              vs={fs.tracked ? `visits from all search engines · ${fmtNum(fs.prevResults)} of ${fmtNum(fs.prevVisits)} the 28 days before` : `${fmtNum(fs.visits)} ${fs.visits === 1 ? 'visit' : 'visits'} from all search engines · no ${R.many} recorded yet`} />
            <Tile label={OV.shown} value={o.search ? `${fmtNum(o.search.impressions)} times` : noGoogle.value} {...(o.search ? countChange(o.search.impressions, o.search.prevImpressions) : {})}
              vs={o.search ? `${fmtNum(o.search.prevImpressions)} the 28 days before · ${fmtNum(o.search.clicks)} ${o.search.clicks === 1 ? 'click' : 'clicks'}` : noGoogle.vs} />
          </Box>
          {o.changes ? <SinceLastScan changes={o.changes} onOpen={() => go('audit', { tab: 'history' })} /> : null}
          <Stack direction="row" spacing={2} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography variant="caption" sx={{ color: 'text.secondary', flexGrow: 1 }}>{fmtDate(o.window.from)} – {fmtDate(o.window.to)}, {OV.window}</Typography>
            <Button size="small" sx={{ minHeight: 44 }} onClick={() => setParams({ tab: 'search-console' })}>{OV.scDetails}</Button>
          </Stack>
          {/* Design app-11: the next 3 moves beside the pages going up and down. */}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: o.pages ? 'minmax(0, 1fr) minmax(0, 1fr)' : '1fr' }, gap: 2, alignItems: 'start' }}>
            <Moves ws={ws} moves={o.moves ?? []} notes={o.notes ?? []} r={R} go={go} searchConsole={o.searchConsole} gscNextAt={flow.data?.gscNextCheckAt} captureFailed={Boolean(o.captureFailed)} captureRefused={Boolean(o.captureRefused)} top={o.topBrief ?? null} />
            {o.pages ? (
              <Card variant="outlined" sx={{ p: 2, minWidth: 0 }}>
                <Typography component="h2" sx={{ fontWeight: 600, mb: 1 }}>{OV.pagesUpDown}</Typography>
                <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'minmax(0, 1fr) minmax(0, 1fr)' }, gap: 2 }}>
                  <Movers title={OV.pagesUp} rows={o.pages.up} measure={o.pages.measure} tone="success" />
                  <Movers title={OV.pagesDown} rows={o.pages.down} measure={o.pages.measure} tone="error" />
                </Box>
                {o.pages.measure === 'impressions' ? <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1, mb: 0 }}>{OV.byImpressions}</Typography> : null}
              </Card>
            ) : null}
          </Box>
        </Stack>
      ) : null}
      {/* Design app-11's bottom band: a fact from Traffic over the same days (S7-2 follow-up); after the Overview so its
          own answer stays the one [data-seo="overview"] [data-block="answer"] (seo-overview.spec). */}
      {o?.window ? <TrafficMixBanner ws={ws} from={o.window.from} to={o.window.to} /> : null}
    </>
  );
}

Dashboard.propTypes = {
  ws: PropTypes.string.isRequired, tab: PropTypes.string, room: PropTypes.object, tick: PropTypes.number, refresh: PropTypes.func, go: PropTypes.func.isRequired,
  setParams: PropTypes.func, toast: PropTypes.func.isRequired,
};

const STEP = { crawl: ['Crawl', 'audit', 'Site audit'], enrich: ['Keywords', 'keywords', 'Keywords'], competitors: ['Competitors', 'competitors', 'Competitors'],
  opportunities: ['Content briefs (finding pages)', 'opportunities', 'Content briefs'], briefs: ['Content briefs (writing)', 'opportunities', 'Content briefs'] };

/**
 * S25 no-loss (the old FlowStrip's Retry): when a step of the SEO chain stopped, say which and why, rerun the chain
 * from it, or open the screen it feeds. Nothing shows while every step is fine.
 */
function ChainStopped({ flow, go, onRetry }) {
  const failed = (flow?.steps ?? []).find((x) => x.status === 'failed' && STEP[x.step]);
  if (!failed) return null;
  const [name, view, screen] = STEP[failed.step];
  return (
    <StateCard kind="failed" title={`The SEO chain stopped at ${name}: ${failed.reason ?? 'it stopped'}`} text={`Everything before it is kept. ${T.chainRetryUses}`}
      action={(
        <Stack direction="row" spacing={1}>
          {/* CVL-482 3.6 (owner Q8): Long — pressed at once ("Starting…"); what it can use is said before the press. */}
          <ActionButton kind="long" variant="contained" size="medium" label="Retry" run={() => onRetry(failed.step)} />
          <Button onClick={() => go(view)}>Open {screen}</Button>
        </Stack>
      )} />
  );
}
ChainStopped.propTypes = { flow: PropTypes.object, go: PropTypes.func.isRequired, onRetry: PropTypes.func.isRequired };

/**
 * S25b: where each move's button goes — the search's page, its content brief, or Site audit. CVL-482 1.1 (owner Q2):
 * "Refresh this page" opens a brief LOCKED to the move's page, on the search that lost it the most views; with no
 * search the brief takes the page's own title. Never Rankings.
 */
export function moveTarget(m) {
  if (m.kind === 'snippet') return ['keyword', { kw: m.query }];
  if (m.kind === 'push') return ['opportunities', { brief: m.query }];
  if (m.kind === 'recover') return ['opportunities', { brief: m.query ?? undefined, lock: m.page }];
  return ['audit', {}];
}

/** A navigation link in the moves card: the kit's tap height, its words on one line beside the text's edge. */
const NAV_SX = { ...TAP_SX, display: 'inline-flex', alignItems: 'center', textAlign: 'left', fontSize: 14 };

/** Your next 3 moves: one per page, what Google shows, how the page converts (with its denominator), one button. */
function Moves({ ws, moves, notes = [], r, go, searchConsole = null, captureFailed = false, captureRefused = false, top = null, gscNextAt = null }) {
  const byViews = moves.some((m) => m.unit === 'views');
  const spend = useBriefSpend();
  // CVL-482 live fix 6: no move is never a dead end. Search Console not set up: the way to it (moves come from it);
  // set up: the top Content brief (review g: `top`, the overview read's topBrief — no list read; it opens on a press).
  const gscStep = moves.length === 0 && searchConsole && !['connected', 'waiting'].includes(searchConsole) ? GSC_WORDS[searchConsole]?.button : null;
  return (
    <Card variant="outlined" sx={{ p: 2, minWidth: 0 }} data-seo="moves">
      <Typography component="h2" sx={{ fontWeight: 600, mb: 1 }}>{OV.movesTitle}</Typography>
      {moves.length === 0 ? (
        <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
          {/* CVL-482 Slice 3 and review e: only Search Console's numbers back "no page is slipping". Not set up: where moves
              come from; connected and waiting: the room's waiting words, or that its daily read failed. */}
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {gscStep ? OV.movesFromGsc : searchConsole === 'waiting' ? (captureFailed ? (captureRefused ? `${GSC_REFUSED.title} ${GSC_REFUSED.text}` : SEO_EMPTY.gscReadFailed) : [`${GSC_WAITING}.`, gscWaitingLine(gscNextAt)].filter(Boolean).join(' ')) : OV.movesNone}
          </Typography>
          {/* Review h (owner Q8): none of these changes anything, so none is a press — each is a navigation link, styled as
              the kit's links are (MUI Link, TAP_SX: 44 px on a phone): an address, or a route. */}
          {gscStep ? (
            <Link href={`#/channels?ws=${encodeURIComponent(ws)}&connect=google_search_console`} sx={{ ...NAV_SX }}>
              {searchConsole === 'not-connected' ? OV.movesConnect : gscStep}
            </Link>
          ) : top ? (
            <Link component="button" type="button" sx={{ ...NAV_SX }} onClick={() => go('opportunities', { brief: top.keyword, tab: 'brief' })}>{OV.movesTopBrief}</Link>
          ) : <Link component="button" type="button" sx={{ ...NAV_SX }} onClick={() => go('opportunities')}>{OV.movesBriefs}</Link>}
        </Stack>
      ) : (
        <Stack component="ol" spacing={1} sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {moves.map((m, i) => {
            const w = seoMoveLine(m, r);
            const [view, params] = moveTarget(m);
            // Design app-11: numbered, the words left and the one button right (under them on a phone).
            return (
              <Box component="li" key={`${m.kind}:${m.page}`} data-move={m.kind}
                sx={{ display: 'grid', columnGap: 1.5, rowGap: 0.75, alignItems: 'start', gridTemplateColumns: { xs: 'auto minmax(0, 1fr)', sm: 'auto minmax(0, 1fr) auto' }, p: 1.25, border: 1, borderColor: 'divider', borderRadius: 1, minWidth: 0 }}>
                <Box aria-hidden="true" sx={{ width: 26, height: 26, borderRadius: '50%', bgcolor: 'primary.main', color: 'primary.contrastText', display: 'grid', placeItems: 'center', fontSize: 13, fontWeight: 600 }}>{i + 1}</Box>
                <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{w.lever}</Typography>
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>{w.facts}</Typography>
                </Box>
                {/* CVL-482 1.11/1.12: "Refresh this page" makes its locked brief in one press (Long + Spend), then opens it. */}
                {m.kind === 'recover' ? (
                  <ActionButton kind="long" label={w.action} spend={spend} sx={{ minHeight: 44, gridColumn: { xs: 2, sm: 3 }, justifySelf: 'start' }}
                    run={async () => { const done = await makeBrief(ws, { keyword: m.query ?? '', page: m.page }, spend); if (done) go(view, params); return Boolean(done); }} />
                ) : <Button size="small" variant="outlined" sx={{ minHeight: 44, gridColumn: { xs: 2, sm: 3 }, justifySelf: 'start' }} onClick={() => go(view, params)}>{w.action}</Button>}
              </Box>
            );
          })}
        </Stack>
      )}
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1, mb: 0 }}>{byViews ? OV.movesByViews : OV.movesHow}</Typography>
      {/* CVL-482 Q14: a page shown less while its place held — fewer people searched. A quiet line each, no button. */}
      {notes.length ? (
        <Box data-seo="demand-notes" sx={{ mt: 1.5, pt: 1.5, borderTop: 1, borderColor: 'divider', minWidth: 0 }}>
          <Typography component="h3" variant="body2" sx={{ fontWeight: 600, mb: 0.5 }}>{OV.demandTitle}</Typography>
          <Stack component="ul" spacing={0.5} sx={{ m: 0, p: 0, listStyle: 'none' }}>
            {notes.map((n) => (
              <Typography component="li" key={n.page} variant="body2" data-note="demand" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>{seoDemandNote(n)}</Typography>
            ))}
          </Stack>
        </Box>
      ) : null}
    </Card>
  );
}
Moves.propTypes = { ws: PropTypes.string.isRequired, moves: PropTypes.array.isRequired, notes: PropTypes.array, r: PropTypes.object.isRequired, go: PropTypes.func.isRequired, searchConsole: PropTypes.string, gscNextAt: PropTypes.string, captureFailed: PropTypes.bool, captureRefused: PropTypes.bool, top: PropTypes.object };

/** Up to 3 pages, each with its figure now and before, from Google (clicks, or times shown on a quiet site). */
function Movers({ title, rows, measure, tone }) {
  const unit = measure === 'clicks' ? 'visits' : 'times shown';
  return (
    <Box sx={{ minWidth: 0 }} data-movers={tone === 'success' ? 'up' : 'down'}>
      <Typography component="h3" variant="body2" sx={{ fontWeight: 600, mb: 1, color: tone === 'success' ? 'success.main' : 'error.main' }}>{title}</Typography>
      {rows.length === 0 ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>{OV.noMovers}</Typography> : (
        <Stack component="ul" spacing={0.75} sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {rows.map((r) => (
            <Box component="li" key={r.page} sx={{ minWidth: 0 }}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', minWidth: 0 }}>
                {/* CVL-482 final walk (owner: no truncation): the whole path, wrapped, never cut. */}
                <Typography variant="body2" sx={{ flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{pathOf(r.page)}</Typography>
                <Pill tone={tone}>{r.change > 0 ? `▲ ${fmtNum(r.change)}` : `▼ ${fmtNum(-r.change)}`}</Pill>
              </Stack>
              <Typography variant="caption" sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{fmtNum(r.before)} → {fmtNum(r.now)} {unit}</Typography>
            </Box>
          ))}
        </Stack>
      )}
    </Box>
  );
}
Movers.propTypes = { title: PropTypes.string.isRequired, rows: PropTypes.array.isRequired, measure: PropTypes.string.isRequired, tone: PropTypes.string.isRequired };

function SinceLastScan({ changes, onOpen }) {
  return (
    <Card variant="outlined" data-block="since-last-scan" sx={{ p: 2, display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
      <Typography sx={{ fontWeight: 600, flexGrow: 1 }}>{sinceLastScanLine(changes)}</Typography>
      {changes.baseStartedAt ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>against the scan of {fmtDate(changes.baseStartedAt)}</Typography> : null}
      <Button size="small" sx={{ minHeight: 44 }} onClick={onOpen}>See what changed</Button>
    </Card>
  );
}
SinceLastScan.propTypes = { changes: PropTypes.object.isRequired, onOpen: PropTypes.func.isRequired };
