import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Grid from '@mui/material/Grid';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import { brand, gray } from '../../../shared-theme/themePrimitives';
import { cutMiddle, fullNumber, span } from '../../internals/homeFormat';
import { pagesByPeople, topCountries } from '../../internals/homeLists';
import { formatRoute } from '../../internals/route';
import { RESULTS } from '../../../../../../packages/db/src/owner-words';

/**
 * The two lists under Home's numbers (app audit 2026-09-30): the site's most
 * active pages and where people are. FITTED TO THE SHIPPED RANGE MODEL (PR #331):
 * /summary reads pages and countries for the range picked, so — unlike the
 * mockup's "Since tracking began, they don't follow the dates above yet" — the
 * section says they cover the same days as the numbers above.
 */

const plural = (n, one, many) => (n === 1 ? one : many);
const heatmapHref = (ws, path) => formatRoute({ page: 'heatmaps', ws, params: { path } }, {});
// Header labels keep the theme's mono table-head voice; only the wrap is set.
const HEAD = { lineHeight: 1.3, verticalAlign: 'bottom' };
// A path or a whole row is the link: no theme hairline under it, an underline on hover.
const QUIET_LINK = { '&::before': { display: 'none' }, fontWeight: 400, '&:hover': { textDecoration: 'underline' } };

function PagesCard({ ws, pages, siteType = null, estimated = false }) {
  // #977 PRE-PASS: the result in the site type's own word, at both widths (a shop read "Sales & enquiries" and "conversions").
  const result = RESULTS[siteType] ?? RESULTS.unknown;
  const rows = pagesByPeople(pages);
  const max = Math.max(1, ...rows.map((p) => p.visitors ?? 0));
  const paths = rows.map((p) => p.path);
  const others = (p) => paths.filter((q) => q !== p);
  return (
    <Card variant="outlined" component="section" aria-label="Your most active pages" sx={{ p: 0, height: '100%' }}>
      <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 600, px: { xs: 2, md: 2.5 }, py: 1.75 }}>
        {`Your ${rows.length} most active ${plural(rows.length, 'page', 'pages')}`}
      </Typography>
      {rows.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary', px: { xs: 2, md: 2.5 }, pb: 2 }}>
          No page was visited in these days.
        </Typography>
      ) : (
        <>
          <Table size="small" sx={{ display: { xs: 'none', md: 'table' }, tableLayout: 'fixed' }}>
            <TableHead>
              <TableRow>
                <TableCell sx={HEAD}>Page</TableCell>
                <TableCell align="right" sx={{ ...HEAD, width: 112 }}>People</TableCell>
                <TableCell align="right" sx={{ ...HEAD, width: 112 }}>Visits that started here</TableCell>
                <TableCell align="right" sx={{ ...HEAD, width: 112 }}>{result.headline} from those visits</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((p) => (
                <TableRow key={p.path} hover sx={{ '&:hover .pg-go': { display: 'block' } }}>
                  <TableCell sx={{ py: 1.25, position: 'relative' }}>
                    <Link
                      href={heatmapHref(ws, p.path)}
                      title={p.path}
                      sx={{ ...QUIET_LINK, display: 'block', width: '100%', color: 'text.primary', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {cutMiddle(p.path, 50, others(p.path))}
                    </Link>
                    <Typography
                      className="pg-go"
                      variant="caption"
                      aria-hidden
                      sx={{ display: 'none', position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', px: 1, bgcolor: 'background.paper', color: 'text.secondary', pointerEvents: 'none' }}
                    >
                      See heatmap ›
                    </Typography>
                  </TableCell>
                  <TableCell align="right" sx={{ position: 'relative', fontVariantNumeric: 'tabular-nums' }}>
                    <Box
                      aria-hidden
                      sx={(theme) => ({
                        position: 'absolute',
                        left: 8,
                        top: 6,
                        bottom: 6,
                        width: `calc((100% - 16px) * ${((p.visitors ?? 0) / max).toFixed(4)})`,
                        bgcolor: brand[50],
                        borderRadius: '2px',
                        ...theme.applyStyles('dark', { bgcolor: 'hsla(210, 100%, 26%, 0.45)' }),
                      })}
                    />
                    <Box component="span" sx={{ position: 'relative' }}>
                      {fullNumber(p.visitors)}
                    </Box>
                  </TableCell>
                  <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>{fullNumber(p.sessions)}</TableCell>
                  <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>{fullNumber(p.conversions)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Box component="ul" sx={{ display: { xs: 'block', md: 'none' }, listStyle: 'none', m: 0, p: 0 }}>
            {rows.map((p) => (
              <Box component="li" key={p.path} sx={{ borderTop: 1, borderColor: 'divider' }}>
                <Link
                  href={heatmapHref(ws, p.path)}
                  title={p.path}
                  color="inherit"
                  sx={{ ...QUIET_LINK, width: 'auto', display: 'flex', alignItems: 'center', gap: 1, px: 2, py: 1.25 }}
                >
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Typography variant="body2" sx={{ fontWeight: 500, fontSize: '0.8125rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {cutMiddle(p.path, 37, others(p.path))}
                    </Typography>
                    <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                      {`${fullNumber(p.visitors)} ${plural(p.visitors, 'person', 'people')} · ${fullNumber(p.sessions)} ${plural(p.sessions, 'visit', 'visits')} started here · ${fullNumber(p.conversions)} ${plural(p.conversions, result.one, result.many)}`}
                    </Typography>
                  </Box>
                  <ChevronRightRoundedIcon fontSize="small" aria-hidden sx={{ color: 'text.secondary' }} />
                </Link>
              </Box>
            ))}
          </Box>
        </>
      )}
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', borderTop: 1, borderColor: 'divider', px: { xs: 2, md: 2.5 }, py: 1.25 }}>
        {estimated ? 'The counts of people are estimated on these days. ' : ''}Most active means the most tracked actions. Open a page to see where people click.
      </Typography>
    </Card>
  );
}

PagesCard.propTypes = { estimated: PropTypes.bool, pages: PropTypes.array, ws: PropTypes.string, siteType: PropTypes.string };

function PlacesCard({ countries, sightings, estimated = false }) {
  const rows = topCountries(countries, sightings);
  return (
    <Card variant="outlined" component="section" aria-label="Where people are" sx={{ height: '100%' }}>
      <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 600, mb: 1.5 }}>
        Where people are
      </Typography>
      {rows.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          No country was recorded in these days.
        </Typography>
      ) : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1.5 }}>
          {rows.map((c) => (
            <Box component="li" key={c.key}>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1 }}>
                <Typography variant="body2">{c.name}</Typography>
                <Typography variant="body2" title={`${fullNumber(c.n)} of ${fullNumber(sightings)} people, counted by country`} sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                  {c.share}
                </Typography>
              </Box>
              <Box
                aria-hidden
                sx={(theme) => ({ height: 6, borderRadius: 3, mt: 0.5, bgcolor: gray[100], ...theme.applyStyles('dark', { bgcolor: gray[700] }) })}
              >
                <Box sx={{ height: '100%', width: `${(c.ratio * 100).toFixed(2)}%`, borderRadius: 3, bgcolor: 'primary.main' }} />
              </Box>
            </Box>
          ))}
        </Box>
      )}
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 2 }}>
        {`Share of people by country${estimated ? ', estimated' : ''}. Someone seen from two countries counts in both.`}
      </Typography>
    </Card>
  );
}

PlacesCard.propTypes = { countries: PropTypes.array, estimated: PropTypes.bool, sightings: PropTypes.number };

export default function PagesAndPlaces({ ws, view, loading, siteType = null }) {
  const from = view?.window?.from;
  const to = view?.window?.to;
  return (
    <Box component="section" aria-label="Pages and places">
      <Typography component="h2" variant="h6">
        Pages and places
      </Typography>
      {loading ? (
        <Skeleton variant="text" width={340} sx={{ maxWidth: '80%' }} />
      ) : (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
          {`These cover ${span(from, to)}, the same days as the numbers above.`}
        </Typography>
      )}
      <Grid container spacing={2} columns={12} sx={{ mt: 1.5 }}>
        <Grid size={{ xs: 12, md: 8 }}>
          {loading ? (
            <Card variant="outlined">
              <Skeleton variant="rounded" height={420} />
            </Card>
          ) : (
            <PagesCard ws={ws} pages={view.pages} siteType={siteType} estimated={Boolean(view.estimated?.includes('pages.visitors'))} />
          )}
        </Grid>
        <Grid size={{ xs: 12, md: 4 }}>
          {loading ? (
            <Card variant="outlined">
              <Skeleton variant="rounded" height={220} />
            </Card>
          ) : (
            <PlacesCard countries={view.countries} sightings={view.countrySightings} estimated={Boolean(view.estimated?.includes('countries'))} />
          )}
        </Grid>
      </Grid>
    </Box>
  );
}

PagesAndPlaces.propTypes = {
  loading: PropTypes.bool,
  view: PropTypes.object,
  ws: PropTypes.string,
  siteType: PropTypes.string,
};
