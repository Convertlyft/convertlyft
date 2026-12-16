import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import TableScroll from './TableScroll';
import StatTile from './StatTile';
import { AnalyticsCard, CardTabs, FULL_TEXT, Foot, MONO_SX, NARROW, PX, TABLE_SX, TabPanel, WIDE } from './AnalyticsCard';
import { useConnectRead } from '../internals/useConnectRead';
import { GSC_COPY, gbpModel, gscCaption, gscFoot, gscLead, gscState, pagesCount, searchesCount, topPages, topSearches } from '../internals/analyticsGoogle';
import { GRANT_PENDING_LINE } from '../internals/channels-logic';
import { SEVERITIES } from '../internals/severity';

/**
 * FROM GOOGLE SEARCH (Analytics, redesigned — app audit 2026-09-30). Pre-click
 * search performance from the owner's own Search Console via the connect
 * service (no token passes through this app), as one card beside "Where visits
 * come from": a lead sentence, the dates Google's numbers cover, and the top 10
 * pages or searches. More are in SEO.
 *
 * ITS OWN READ, ONCE (PR #361). It waits for the site's window (`ready`) like
 * /analytics, it is not under /analytics' data gate, so it stays mounted when
 * /analytics refetches and still shows when /analytics fails, and the connect
 * service keeps the answer 5 minutes. "Try again" is the only other read.
 *
 * "Visits from search" and "Converted" are the tag's search-only counts (PR
 * #361), never the all-channel ones. Every status has its own sentence and,
 * where there is one, a way out.
 */

const ID = 'an-google';
const CHIP = { label: 'measured · Google', title: 'Google’s own figures, read from your Search Console' };

/** The connect service keeps Google's answer 5 minutes; a revisit inside that is the same answer. */
const GOOGLE_FRESH_MS = 5 * 60_000;

/** Google's two reads, once per window, plus whatever "Try again" asks for. L11: through the shared
 *  cache (useConnectRead), so going back to Analytics paints the kept answers instead of "Waiting for Google…". */
export function useGoogleReads(ws, from, to, ready) {
  const span = `ws=${ws}&from=${from}&to=${to}`;
  const gsc = useConnectRead(ready ? `/connect/google_search_console/data?${span}` : null, { freshMs: GOOGLE_FRESH_MS });
  const gbp = useConnectRead(ready ? `/connect/google_business_profile/data?${span}` : null, { freshMs: GOOGLE_FRESH_MS });
  return { gsc: gsc.res, gbp: gbp.res, retry: gsc.retry };
}

const way = { minHeight: { xs: 44, sm: 0 }, width: { xs: '100%', sm: 'auto' }, alignSelf: 'flex-start' };

function Message({ state, onNavigate, onRetry }) {
  const c = GSC_COPY[state];
  return (
    <Box sx={{ px: PX, pt: 1.25, pb: 2.5 }}>
      <Typography variant="body2" sx={{ maxWidth: '62ch' }}>{c.text}</Typography>
      {c.action ? (
        <Button size="small" variant="outlined" sx={{ mt: 1.5, ...way }} onClick={() => (c.to === 'retry' ? onRetry() : onNavigate?.(c.to))}>
          {c.action}
        </Button>
      ) : null}
    </Box>
  );
}

Message.propTypes = { onNavigate: PropTypes.func, onRetry: PropTypes.func.isRequired, state: PropTypes.string.isRequired };

function Waiting() {
  return (
    <Box aria-busy="true" sx={{ px: PX, pt: 1.25, pb: 2 }}>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>Waiting for Google…</Typography>
      <Skeleton variant="text" width="72%" sx={{ mt: 1 }} />
      {[56, 40, 62, 48, 34, 52].map((w) => (
        <Skeleton key={w} variant="text" width={`${w}%`} sx={{ my: 1.25 }} />
      ))}
    </Box>
  );
}

/** One row's figures as a caption line, for the phone, where the number columns fold away. */
const phoneLine = (r, pages) =>
  `${r.shown} shown · ${r.clicks} ${r.clicks === '1' ? 'click' : 'clicks'} · rank ${r.rank}${pages ? ` · ${r.fromSearch} from search · ${r.converted} converted` : ''}`;

// Six columns in half a 1440 page: number headers sit tight and wrap to two lines at most.
const num = (width) => ({ ...WIDE, width, lineHeight: 1.3, '&&': { px: 0.75 } });

function PagesTable({ body }) {
  return (
    <TableScroll label="Top pages in Google search">
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>Page</TableCell>
            <TableCell align="right" sx={num(64)}>Shown</TableCell>
            <TableCell align="right" sx={num(58)}>Clicks</TableCell>
            <TableCell align="right" sx={num(76)} title="1 is the top of Google’s results.">Avg. rank</TableCell>
            <TableCell align="right" sx={num(96)} title="Visits our tag saw arrive from any search engine on this page, not only Google">Visits from search</TableCell>
            <TableCell align="right" sx={{ ...num(88), '&&': { pl: 0.75 } }} title="How many of those visits converted">Converted</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {topPages(body).map((r) => (
            <TableRow key={r.path}>
              <TableCell>
                <Box component="span" title={r.path} sx={{ ...FULL_TEXT, ...MONO_SX }}>{r.path}</Box>
                <Box component="span" sx={{ ...NARROW, typography: 'caption', color: 'text.secondary' }}>{phoneLine(r, true)}</Box>
              </TableCell>
              <TableCell align="right" sx={WIDE}>{r.shown}</TableCell>
              <TableCell align="right" sx={WIDE} title={r.clickRate}>{r.clicks}</TableCell>
              <TableCell align="right" sx={WIDE}>{r.rank}</TableCell>
              <TableCell align="right" sx={WIDE}>{r.fromSearch}</TableCell>
              <TableCell align="right" sx={WIDE}>{r.converted}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableScroll>
  );
}

PagesTable.propTypes = { body: PropTypes.object.isRequired };

function SearchesTable({ body }) {
  return (
    <TableScroll label="Top searches in Google">
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>Search</TableCell>
            <TableCell align="right" sx={{ ...WIDE, width: 72 }}>Shown</TableCell>
            <TableCell align="right" sx={{ ...WIDE, width: 58 }}>Clicks</TableCell>
            <TableCell align="right" sx={{ ...WIDE, width: 66 }} title="1 is the top of Google’s results.">Avg. rank</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {topSearches(body).map((r) => (
            <TableRow key={r.query}>
              <TableCell>
                <Box component="span" title={r.query} sx={FULL_TEXT}>{r.query}</Box>
                <Box component="span" sx={{ ...NARROW, typography: 'caption', color: 'text.secondary' }}>{phoneLine(r, false)}</Box>
              </TableCell>
              <TableCell align="right" sx={WIDE}>{r.shown}</TableCell>
              <TableCell align="right" sx={WIDE} title={r.clickRate}>{r.clicks}</TableCell>
              <TableCell align="right" sx={WIDE}>{r.rank}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableScroll>
  );
}

SearchesTable.propTypes = { body: PropTypes.object.isRequired };

function GoogleData({ body, onNavigate }) {
  const [tab, setTab] = React.useState('pages');
  const foot = gscFoot(body, tab);
  return (
    <>
      <Typography variant="body1" sx={{ px: PX, pt: 1.25, pb: 0.25 }}>{gscLead(body)}</Typography>
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', px: PX }}>{gscCaption(body)}</Typography>
      <CardTabs
        id={ID}
        value={tab}
        onChange={setTab}
        sx={{ mt: 1 }}
        tabs={[['pages', `Pages (${pagesCount(body).toLocaleString('en-US')})`], ['searches', `Searches (${searchesCount(body).toLocaleString('en-US')})`]]}
      />
      <TabPanel id={ID} value={tab}>
        <Box sx={TABLE_SX}>{tab === 'pages' ? <PagesTable body={body} /> : <SearchesTable body={body} />}</Box>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 1.5, pl: PX, pr: 1, py: 0.75, bgcolor: 'background.inset', borderTop: 1, borderColor: 'divider' }}>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>{foot.line}</Typography>
          <Button size="small" variant="text" endIcon={<ChevronRightRoundedIcon />} onClick={() => onNavigate?.('seo')} sx={{ color: 'text.primary' }}>
            More pages and searches are in SEO
          </Button>
        </Box>
      </TabPanel>
      {foot.cap ? <Foot sx={{ pb: 0 }}>{foot.cap}</Foot> : null}
      <Foot>
        {tab === 'pages'
          ? 'Visits from search and Converted count visits our tag saw arrive from any search engine, not only Google, so they won’t match Google’s clicks.'
          : 'Google leaves out rare searches, so these don’t add up to the totals above.'}
      </Foot>
    </>
  );
}

GoogleData.propTypes = { body: PropTypes.object.isRequired, onNavigate: PropTypes.func };

/** Business Profile, under the card: no location picked, grant pending, or its numbers. */
function BusinessProfile({ model, onNavigate }) {
  if (!model) return null;
  const frame = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.5, pl: PX, pr: 1, py: 1.5, borderTop: 1, borderColor: 'divider', mt: 'auto' };
  if (model.kind === 'needs_selection') {
    return (
      <Box sx={frame}>
        <Typography variant="body2" sx={{ color: 'text.secondary', flex: '1 1 260px' }}>
          Google Business Profile is connected, but no location is picked, so calls and direction requests can’t show here.
        </Typography>
        <Button size="small" variant="text" endIcon={<ChevronRightRoundedIcon />} onClick={() => onNavigate?.('channels')} sx={{ color: 'text.primary' }}>
          Pick a location
        </Button>
      </Box>
    );
  }
  if (model.kind === 'grant_pending') {
    return (
      <Box sx={frame}>
        <Typography variant="body2" sx={{ color: SEVERITIES.warn.ink }}>{GRANT_PENDING_LINE}</Typography>
      </Box>
    );
  }
  const t = model.totals;
  return (
    <Box sx={{ ...frame, display: 'block', pr: PX }}>
      <Typography component="h3" variant="subtitle2" sx={{ mb: 1 }}>Business Profile — {model.location}</Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 1 }}>
        <StatTile title="Profile views" value={t.views} />
        <StatTile title="Calls" value={t.calls} />
        <StatTile title="Direction requests" value={t.directions} />
        <StatTile title="Website clicks" value={t.website_clicks} />
      </Box>
    </Box>
  );
}

BusinessProfile.propTypes = { model: PropTypes.object, onNavigate: PropTypes.func };

export default function SearchConsoleSection({ ws, from, to, ready = true, onNavigate }) {
  const { gsc, gbp, retry } = useGoogleReads(ws, from, to, ready);
  const state = gscState(gsc);
  return (
    <AnalyticsCard id={ID} title="From Google search" chip={state === 'ok' ? CHIP : null}>
      {state === 'loading' ? <Waiting /> : null}
      {state === 'ok' ? <GoogleData body={gsc.body} onNavigate={onNavigate} /> : null}
      {state !== 'loading' && state !== 'ok' ? <Message state={state} onNavigate={onNavigate} onRetry={retry} /> : null}
      <BusinessProfile model={gbpModel(gbp)} onNavigate={onNavigate} />
    </AnalyticsCard>
  );
}

SearchConsoleSection.propTypes = {
  from: PropTypes.string,
  onNavigate: PropTypes.func,
  ready: PropTypes.bool,
  to: PropTypes.string,
  ws: PropTypes.string,
};
