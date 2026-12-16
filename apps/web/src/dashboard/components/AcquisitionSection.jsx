import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded';
import TableScroll from './TableScroll';
import { AnalyticsCard, CardTabs, FULL_TEXT, Foot, MONO_SX, NARROW, PX, TABLE_SX, TabPanel, WIDE } from './AnalyticsCard';
import { FEW_LINE, MIN_VISITS, channelRows, noConversions, sourcesModel } from '../internals/analyticsModel';
import { toSources } from '../internals/sourcesModel';
import { SOURCE_TABS } from '../../../../../packages/db/src/owner-words';
import SourcePanel from './analytics/SourcePanel';
import { fullNumber } from '../internals/homeFormat';
import { SEVERITIES, tinted } from '../internals/severity';
import { ROOMS } from '../../../../../packages/db/src/owner-words';

/**
 * WHERE VISITS COME FROM (Analytics, redesigned — app audit 2026-09-30). The
 * answer the page exists for: per channel, the visits, how many converted and
 * the rate, highest visits first. It replaces three things: the "Conversion
 * rate by entry channel" bar chart (it made a 1-visit channel look best and
 * spent green on decoration), the channel table with raw codes and a Click IDs
 * column, and the separate UTM card. Every row opens its visits in Sessions.
 *
 * Rates keep the shipped rule (PR #361): a rate above zero never prints 0%.
 * A rate from fewer than 30 visits is grey, and the foot says why.
 */

const ID = 'an-sources';
const few = (on) => (on ? { color: 'text.secondary' } : null);

/** The Visits cell: the count over a pale bar sized against the top row, and "was …" when comparing. */
function VisitsCell({ row }) {
  return (
    <TableCell align="right" sx={{ position: 'relative' }}>
      <Box
        aria-hidden
        sx={(theme) => ({
          position: 'absolute',
          left: 6,
          top: 8,
          bottom: 8,
          width: `calc((100% - 12px) * ${row.bar.toFixed(3)})`,
          borderRadius: '3px',
          bgcolor: 'color-mix(in srgb, var(--template-palette-primary-main) 11%, transparent)',
          ...theme.applyStyles('dark', { bgcolor: 'color-mix(in srgb, var(--template-palette-primary-main) 24%, transparent)' }),
        })}
      />
      <Box component="span" sx={{ position: 'relative', display: 'block' }}>
        {fullNumber(row.visits)}
      </Box>
      {row.was ? (
        <Box component="span" sx={{ position: 'relative', display: 'block', typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap' }}>
          {row.was}
        </Box>
      ) : null}
    </TableCell>
  );
}

VisitsCell.propTypes = { row: PropTypes.object.isRequired };

function ChannelsTable({ rows, onOpen }) {
  // With compare on, the Visits cell carries "was 137 · −18%" too: wider on a phone, the rest tighter.
  const cmp = rows.some((r) => r.was);
  return (
    <Box sx={TABLE_SX}>
      <TableScroll label="Visits by source">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Source</TableCell>
              <TableCell align="right" sx={{ width: { xs: cmp ? 100 : 84, sm: 132 } }}>Visits</TableCell>
              <TableCell align="right" sx={{ width: { xs: cmp ? 64 : 70, sm: 92 } }}>Converted</TableCell>
              <TableCell align="right" sx={{ width: { xs: cmp ? 46 : 52, sm: 72 } }}>Rate</TableCell>
              <TableCell sx={{ width: { xs: 22, sm: 40 } }} aria-hidden />
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((r) => (
              <TableRow
                key={r.code}
                hover={r.visits > 0}
                // The whole row opens the visits: the name is the link, stretched over the row.
                sx={{ position: 'relative', '&:hover .an-chev': { color: 'text.primary' } }}
              >
                <TableCell sx={{ overflowWrap: 'anywhere', lineHeight: 1.35 }}>
                  {r.visits > 0 ? (
                    <Link
                      component="button"
                      onClick={() => onOpen(r.code)}
                      title={`${r.def}\nOpens this source’s landing pages.`}
                      underline="none"
                      sx={{
                        color: 'text.primary',
                        fontWeight: 400,
                        // S7-2 page health: a short name ("Email") is still a 24px target on its own (WCAG 2.5.8).
                        minHeight: 24,
                        // The theme's link is relative with a drawn underline; here the row is the
                        // link, so it must not be, or the ::after below would cover the name only.
                        position: 'static',
                        '&::before': { display: 'none' },
                        '&::after': { content: '""', position: 'absolute', inset: 0, zIndex: 1 },
                        '&:focus-visible': { outline: 'none' },
                        '&:focus-visible::after': { outline: '2px solid', outlineColor: 'primary.light', outlineOffset: -2 },
                      }}
                    >
                      {r.name}
                    </Link>
                  ) : (
                    <Box component="span" title={`${r.def}\nNo visits from this source in these dates.`}>
                      {r.name}
                    </Box>
                  )}
                </TableCell>
                <VisitsCell row={r} />
                <TableCell align="right" sx={few(r.few)}>{fullNumber(r.conversions)}</TableCell>
                <TableCell align="right" sx={few(r.few || r.visits === 0)} title={r.few ? `From fewer than ${MIN_VISITS} visits` : undefined}>
                  {r.rate}
                </TableCell>
                <TableCell aria-hidden sx={{ color: 'text.secondary', px: 0 }}>
                  {r.visits > 0 ? <ChevronRightRoundedIcon className="an-chev" sx={{ fontSize: 18, display: 'block' }} /> : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableScroll>
    </Box>
  );
}

ChannelsTable.propTypes = { onOpen: PropTypes.func.isRequired, rows: PropTypes.array.isRequired };

/** A campaign cell: an ad ID shortened to its last 9 digits, the whole ID on hover and one click to copy. */
function Campaign({ c }) {
  const [copied, setCopied] = React.useState(false);
  if (!c) return <Box component="span" title="No campaign tag" sx={{ color: 'text.secondary' }}>—</Box>;
  if (!c.id) return <Box component="span" title={c.full} sx={{ ...FULL_TEXT, ...MONO_SX }}>{c.text}</Box>;
  const copy = () => navigator.clipboard?.writeText(c.full).then(() => setCopied(true), () => setCopied(false));
  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap', maxWidth: '100%' }}>
      <Box component="span" title={c.full} sx={MONO_SX}>{c.text}</Box>
      <IconButton
        size="small"
        onClick={copy}
        title={copied ? 'Copied' : 'Copy the full ID'}
        aria-label="Copy the full campaign ID"
        sx={{ ml: 0.25, width: 22, height: 22, minWidth: 0, border: 0, color: 'text.secondary' }}
      >
        <ContentCopyRoundedIcon sx={{ fontSize: 14 }} />
      </IconButton>
    </Box>
  );
}

Campaign.propTypes = { c: PropTypes.object };

function SourcesTable({ model, range }) {
  if (!model) {
    return (
      <Typography variant="body2" sx={{ color: 'text.secondary', px: PX, py: 1.5 }}>
        No tagged links in {range}.
      </Typography>
    );
  }
  return (
    <>
      <Typography variant="body2" sx={{ px: PX, pt: 1.5, pb: 1.25 }}>
        {model.lead}
      </Typography>
      <Box sx={{ ...TABLE_SX, borderTop: 1, borderColor: 'divider' }}>
        <TableScroll label="Visits by tagged source">
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Source</TableCell>
                <TableCell sx={{ ...WIDE, width: 132 }}>Campaign</TableCell>
                <TableCell align="right" sx={{ width: { xs: 72, sm: 96 } }}>Visits</TableCell>
                <TableCell align="right" sx={{ width: { xs: 70, sm: 92 } }}>Converted</TableCell>
                <TableCell align="right" sx={{ width: { xs: 52, sm: 72 } }}>Rate</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {model.rows.map((r, i) => (
                <TableRow key={`${r.source}-${r.campaign?.full ?? ''}-${i}`}>
                  <TableCell>
                    <Box component="span" title={r.source} sx={FULL_TEXT}>{r.source}</Box>
                    {r.campaign ? (
                      <Box component="span" sx={{ ...NARROW, typography: 'caption', color: 'text.secondary', overflowWrap: 'anywhere' }}>
                        <Campaign c={r.campaign} />
                      </Box>
                    ) : null}
                  </TableCell>
                  <TableCell sx={WIDE}><Campaign c={r.campaign} /></TableCell>
                  <TableCell align="right">{fullNumber(r.visits)}</TableCell>
                  <TableCell align="right" sx={few(r.few)}>{fullNumber(r.conversions)}</TableCell>
                  <TableCell align="right" sx={few(r.few)}>{r.rate}</TableCell>
                </TableRow>
              ))}
              {model.rest > 0 ? (
                <TableRow>
                  <TableCell sx={{ color: 'text.secondary' }} title="Tagged visits from sources past the 10 biggest, which we don’t list one by one">
                    Other sources
                  </TableCell>
                  <TableCell sx={WIDE} />
                  <TableCell align="right">{fullNumber(model.rest)}</TableCell>
                  <TableCell align="right" sx={{ color: 'text.secondary' }} title="We only get visits for these, not how many converted">—</TableCell>
                  <TableCell align="right" sx={{ color: 'text.secondary' }}>—</TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </TableScroll>
      </Box>
      {model.anyFew ? <Foot>{`Grey rates come from fewer than ${MIN_VISITS} visits.`}</Foot> : null}
    </>
  );
}

SourcesTable.propTypes = { model: PropTypes.object, range: PropTypes.string.isRequired };

/** The amber note: the one place on this page where colour carries meaning. */
function NothingConverted({ lines }) {
  return (
    <Box
      role="note"
      sx={{ mx: PX, mt: 1.5, px: 1.75, py: 1.25, borderLeft: 3, borderColor: SEVERITIES.warn.line, borderRadius: 1.5, bgcolor: SEVERITIES.warn.wash }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 600, color: SEVERITIES.warn.ink }}>
        <Chip component="span" label={SEVERITIES.warn.label} sx={tinted('warn')} />
        Nothing converted
      </Box>
      {lines.map((l) => (
        <Typography key={l} variant="body2" sx={{ mt: 0.5, maxWidth: '70ch' }}>
          {l}
        </Typography>
      ))}
    </Box>
  );
}

NothingConverted.propTypes = { lines: PropTypes.arrayOf(PropTypes.string).isRequired };

export default function AcquisitionSection({ data, prior = null, range, tab = 'channels', onTab, sessionsHref, sourcesUrl = null, siteType = null }) {
  // CVL-388 S15a: nine sources — the two AI codes are one row; a row opens that source's landing pages.
  const rows = channelRows(toSources(data.channels), prior ? toSources(prior.channels ?? []) : null);
  const [opened, setOpened] = React.useState(null);
  const note = noConversions(data, range, siteType);
  const open = tab === 'sources' ? 'sources' : 'channels';
  return (
    <AnalyticsCard id={ID} title="Where visits come from">
      <CardTabs id={ID} value={open} onChange={onTab} tabs={[['channels', SOURCE_TABS.channels], ['sources', SOURCE_TABS.sources]]} />
      <TabPanel id={ID} value={open}>
        {note ? <NothingConverted lines={note} /> : null}
        {open === 'channels' ? (
          <>
            <Box sx={{ mt: note ? 1.5 : 0 }}>
              <ChannelsTable rows={rows} onOpen={setOpened} />
            </Box>
            {rows.some((r) => r.few) ? <Foot sx={{ borderTop: 1, borderColor: 'divider' }}>{FEW_LINE}</Foot> : null}
          </>
        ) : (
          <SourcesTable model={sourcesModel(data)} range={range} />
        )}
      </TabPanel>
      <SourcePanel code={opened} row={rows.find((r) => r.code === opened) ?? null} url={sourcesUrl} sessionsHref={sessionsHref} siteType={siteType} onClose={() => setOpened(null)} />
    </AnalyticsCard>
  );
}

AcquisitionSection.propTypes = {
  data: PropTypes.object.isRequired,
  onTab: PropTypes.func.isRequired,
  prior: PropTypes.object,
  range: PropTypes.string.isRequired,
  sessionsHref: PropTypes.func.isRequired,
  sourcesUrl: PropTypes.string,
  siteType: PropTypes.string,
  tab: PropTypes.string,
};
