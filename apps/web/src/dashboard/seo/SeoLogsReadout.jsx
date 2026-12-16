import * as React from 'react';
import PropTypes from 'prop-types';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { SEVERITIES } from '../internals/severity';
import { addressRows, googleCheckLine, logsTiles, logsVerdict, plainWhy, wentRows } from './logs-view';
import SeoTable from './SeoTable';
import { BotsCard, NeverHit } from './SeoLogsBots';
import TableScroll from '../components/TableScroll';
import { PIN_FIRST } from './phone-table';
import { CrawlButton } from './room/CrawlLive';

/**
 * PAGES › SERVER LOGS — WHAT THE STORED COUNTS SAY (seo-pages mockup, "logs").
 *
 * One verdict, three tiles, ONE table of where Googlebot's requests went (the
 * status mix and the kinds it could not use were two tables repeating the same
 * requests), the addresses behind it, the pages nothing links to, and the
 * Google check folded to a line. Every sentence and figure is built in
 * logs-view.js from GET /seo/logs; a kind the service could not work out
 * prints its reason, never a zero.
 */

const count = (n) => Number(n).toLocaleString('en-US');
const ONLY_PHONE = { display: { xs: 'block', sm: 'none' } };
const NOT_PHONE = { display: { xs: 'none', sm: 'block' } };

function Quiet({ children, sx, ...rest }) {
  return <Typography variant="body2" sx={{ color: 'text.secondary', ...sx }} {...rest}>{children}</Typography>;
}
Quiet.propTypes = { children: PropTypes.node, sx: PropTypes.object };

function Title({ children }) {
  return <Typography variant="subtitle1" component="h3" sx={{ mb: 1 }}>{children}</Typography>;
}
Title.propTypes = { children: PropTypes.node };

/** CVL-482 3.6: what a crawl would answer here. In the SEO room it starts the crawl itself (the Long press of Site
 *  audit's header, `crawl` from useCrawl); without one it opens Site audit. The old "Crawl the site" only opened the
 *  screen it was already on and started nothing (inventory, 10-17). */
export function CrawlLink({ ws, crawl }) {
  if (crawl) return <CrawlButton crawl={crawl} />;
  return <Button size="small" component="a" href={`#/seo?ws=${encodeURIComponent(ws ?? '')}&view=audit`}>Open Site audit</Button>;
}
CrawlLink.propTypes = { ws: PropTypes.string, crawl: PropTypes.object };

function Tiles({ view }) {
  return (
    <Card variant="outlined">
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' } }}>
        {logsTiles(view).map((t, i) => (
          <Box
            key={t.key}
            data-tile={t.key}
            sx={{
              p: 2,
              borderTop: { xs: i === 0 ? 0 : 1, sm: 0 },
              borderLeft: { xs: 0, sm: i === 0 ? 0 : 1 },
              borderColor: 'divider',
            }}
          >
            <Stack direction={{ xs: 'row', sm: 'column' }} sx={{ justifyContent: 'space-between', alignItems: { xs: 'baseline', sm: 'flex-start' }, gap: 1 }}>
              <Typography variant="body2" component="h4" sx={{ color: 'text.secondary' }}>{t.label}</Typography>
              <Typography variant="h5" component="p" sx={{ color: t.leak ? SEVERITIES.warn.ink : 'text.primary' }}>{t.value}</Typography>
            </Stack>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>{t.caption}</Typography>
          </Box>
        ))}
      </Box>
    </Card>
  );
}
Tiles.propTypes = { view: PropTypes.object.isRequired };

/** A kind the service could not work out: its reason, and the way to answer it. */
function CantSay({ row, ws, crawl }) {
  return (
    <Box>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>Can’t say yet</Typography>
      {row.why ? <Quiet>{row.why}</Quiet> : null}
      {row.crawl ? <CrawlLink ws={ws} crawl={crawl} /> : null}
    </Box>
  );
}
CantSay.propTypes = { row: PropTypes.object.isRequired, ws: PropTypes.string, crawl: PropTypes.object };

function WentTable({ view, ws, crawl }) {
  const rows = wentRows(view);
  const subsets = rows.some((r) => r.key === 'non-indexable' || r.key === 'parameter')
    && rows.some((r) => r.key.startsWith('status-'));
  return (
    <Card variant="outlined" component="section" aria-label="Where those requests went">
      <CardContent>
        <Title>Where those requests went</Title>
        <Box sx={NOT_PHONE}>
          <TableContainer sx={{ overflowX: 'auto', width: '100%' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Kind</TableCell>
                  <TableCell align="right">Requests</TableCell>
                  <TableCell align="right">Share</TableCell>
                  <TableCell align="right">Addresses</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.key}>
                    <TableCell component="th" scope="row">
                      {r.label}
                      {r.caption ? <Typography variant="caption" component="div" sx={{ color: 'text.secondary' }}>{r.caption}</Typography> : null}
                    </TableCell>
                    {r.requests === null ? (
                      <TableCell colSpan={3}><CantSay row={r} ws={ws} crawl={crawl} /></TableCell>
                    ) : (
                      <>
                        <TableCell align="right">{r.requests}</TableCell>
                        <TableCell align="right">{r.share}</TableCell>
                        <TableCell align="right">{r.addresses}</TableCell>
                      </>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </Box>
        <Stack component="ul" spacing={1.5} sx={{ ...ONLY_PHONE, m: 0, p: 0, listStyle: 'none' }}>
          {rows.map((r) => (
            <Box component="li" key={r.key} sx={{ borderTop: 1, borderColor: 'divider', pt: 1 }}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.label}</Typography>
              {r.caption ? <Typography variant="caption" component="div" sx={{ color: 'text.secondary' }}>{r.caption}</Typography> : null}
              {r.requests === null
                ? <CantSay row={r} ws={ws} crawl={crawl} />
                : <Quiet>{`${r.requests} requests · ${r.share} · ${r.addresses} addresses`}</Quiet>}
            </Box>
          ))}
        </Stack>
        {subsets ? (
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1 }}>
            Pages that ask not to be indexed and copies made by address parameters are requests that got a page, so they are
            also counted in the first row.
          </Typography>
        ) : null}
      </CardContent>
    </Card>
  );
}
WentTable.propTypes = { view: PropTypes.object.isRequired, ws: PropTypes.string, crawl: PropTypes.object };

function Addresses({ view }) {
  const { rows, chips, more } = addressRows(view);
  const [group, setGroup] = React.useState('all');
  const shown = group === 'all' ? rows : rows.filter((r) => r.group === group);
  return (
    <Card variant="outlined" component="section" aria-label="Addresses">
      <CardContent>
        <Title>Addresses</Title>
        {rows.length === 0 ? (
          <Quiet>Google got no redirect and no error in these days, so there is no address to list.</Quiet>
        ) : (
          <>
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mb: 1.5 }}>
              {chips.map((c) => (
                <Chip
                  key={c.key}
                  label={c.label}
                  size="small"
                  clickable
                  variant={group === c.key ? 'filled' : 'outlined'}
                  aria-pressed={group === c.key}
                  onClick={() => setGroup(c.key)}
                />
              ))}
            </Stack>
            {more.map((line) => <Quiet key={line} sx={{ mb: 0.5 }}>{line}</Quiet>)}
            <SeoTable
              exportName="crawl-waste.csv"
              phone="rows"
              label="Addresses"
              rowKey={(row) => `${row.group} ${row.url}`}
              defaultSort="hits"
              filterPlaceholder="Filter by address"
              columns={[
                { key: 'url', label: 'Address', value: (row) => row.url },
                { key: 'got', label: 'What Google got', value: (row) => row.got },
                { key: 'hits', label: 'Requests', align: 'right', value: (row) => row.hits },
              ]}
              rows={shown}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}
Addresses.propTypes = { view: PropTypes.object.isRequired };

function Orphans({ orphans, ws, crawl }) {
  return (
    <Card variant="outlined" component="section" aria-label="Pages Google visits that nothing links to">
      <CardContent>
        <Title>Pages Google visits that nothing links to</Title>
        {!orphans.assessed ? (
          <CantSay row={{ why: plainWhy(orphans.why), crawl: true }} ws={ws} crawl={crawl} />
        ) : orphans.urls.length === 0 ? (
          <Quiet>Every page Google was served is linked from a page the latest crawl reached.</Quiet>
        ) : (
          <>
            <Quiet sx={{ mb: 1 }}>
              {`${count(orphans.count)} page${orphans.count === 1 ? '' : 's'}, ${count(orphans.hits)} verified Googlebot request${orphans.hits === 1 ? '' : 's'}. Google asks for these pages, and no page the latest crawl reached links to them.`}
              {orphans.count > orphans.urls.length
                ? ` The ${count(orphans.urls.length)} most requested are listed below and in the export.`
                : ''}
            </Quiet>
            <SeoTable
              exportName="orphans-google-visits.csv"
              phone="rows"
              label="Pages Google visits that nothing links to"
              rowKey={(row) => row.url}
              defaultSort="hits"
              filterPlaceholder="Filter by address"
              columns={[
                { key: 'url', label: 'Address', value: (row) => row.url },
                { key: 'hits', label: 'Requests', align: 'right', value: (row) => row.hits },
              ]}
              rows={orphans.urls}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}
Orphans.propTypes = { orphans: PropTypes.object.isRequired, ws: PropTypes.string, crawl: PropTypes.object };

const FAMILIES = [
  ['googlebot', 'Googlebot'],
  ['google-other', 'Other Google crawlers'],
];

function GoogleCheck({ view }) {
  return (
    <Accordion variant="outlined" disableGutters>
      <AccordionSummary expandIcon={<ExpandMoreIcon />}>
        <Typography variant="body2">{googleCheckLine(view)}</Typography>
      </AccordionSummary>
      <AccordionDetails>
        <Quiet sx={{ mb: 1 }}>
          Checked the way Google says to: the address must look up to a Google name, and that name must look
          back up to the same address. “Could not be checked” means the lookup failed, or the log shows a CDN
          or proxy in front of your server (an address that also sent ordinary requests), which hides
          Google’s own address; in such a log no request is called “Not Google”. Only verified requests are
          used anywhere on this page.
        </Quiet>
        <TableScroll label="Google check by crawler">
          <Table size="small" sx={PIN_FIRST}>
            <TableHead>
              <TableRow>
                <TableCell>Crawler</TableCell>
                <TableCell align="right">Verified as Google</TableCell>
                <TableCell align="right">Could not be checked</TableCell>
                <TableCell align="right">Not Google</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {FAMILIES.map(([key, label]) => (
                <TableRow key={key}>
                  <TableCell component="th" scope="row">{label}</TableCell>
                  <TableCell align="right">{count(view.requests?.[key]?.verified ?? 0)}</TableCell>
                  <TableCell align="right">{count(view.requests?.[key]?.unverified ?? 0)}</TableCell>
                  <TableCell align="right">{count(view.requests?.[key]?.fake ?? 0)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableScroll>
      </AccordionDetails>
    </Accordion>
  );
}
GoogleCheck.propTypes = { view: PropTypes.object.isRequired };

/** The stored counts, read. Exported so the tests render it from a payload. */
export function LogsReadout({ view, ws = '', crawl = null }) {
  if (!view?.coverage) {
    return (
      <Card variant="outlined">
        <CardContent>
          <Typography variant="body2" data-empty-reason="no-upload">
            {`No access log has been uploaded for ${view?.site || 'this site'} yet. Upload one to see what Google asks your site for.`}
          </Typography>
          <Quiet sx={{ mt: 0.5 }}>Apache, nginx or IIS access logs, as .log, .txt or .gz files of up to 4 MB.</Quiet>
        </CardContent>
      </Card>
    );
  }
  const verdict = logsVerdict(view);
  return (
    <Stack spacing={2}>
      <Stack direction="row" spacing={1.25} sx={{ alignItems: 'baseline' }}>
        {verdict.leak ? (
          <Box aria-hidden sx={{ width: 10, height: 10, borderRadius: '50%', bgcolor: SEVERITIES.warn.ink, flexShrink: 0 }} />
        ) : null}
        <Typography variant="body1" data-evidence="logs-verdict">{verdict.text}</Typography>
      </Stack>
      <Tiles view={view} />
      <WentTable view={view} ws={ws} crawl={crawl} />
      <Addresses view={view} />
      <Orphans orphans={view.orphans} ws={ws} crawl={crawl} />
      {/* CVL-461 S48 (seo_log_bots): sent only while the flag is on. */}
      {view.bots ? <BotsCard bots={view.bots} /> : null}
      {view.neverHit ? <NeverHit neverHit={view.neverHit} noPageServed={view.noPageServed} /> : null}
      <GoogleCheck view={view} />
    </Stack>
  );
}
LogsReadout.propTypes = { view: PropTypes.object, ws: PropTypes.string, crawl: PropTypes.object };
