import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import { TermTip } from './MetricTerm';
import { tilesModel } from '../internals/analyticsModel';
import { conversionLimit, metricFor } from '../internals/homeMetrics';

/**
 * The three tiles that open the redesigned Analytics page (app audit
 * 2026-09-30): Visits, Converted and Time engaged, from the one /analytics
 * [removed when published: a note that named a real site or a private business detail]
 * figure on hover (Home's rule, homeFormat.tileNumber). With compare on, each
 * tile gets a neutral "was …" line. Engaged time moved here from the scroll
 * card, where it was the headline of something else.
 */


const labelSx = {
  display: 'block',
  fontSize: { xs: 11, sm: 12 },
  fontWeight: 500,
  letterSpacing: { xs: '0.04em', sm: '0.06em' },
  textTransform: 'uppercase',
  color: 'text.secondary',
  lineHeight: 1.5,
};
const valueSx = { fontSize: { xs: '1.25rem', sm: '1.5rem' }, fontWeight: 600, lineHeight: 1.3, mt: 0.5, fontVariantNumeric: 'normal' };
const capSx = { display: 'block', color: 'text.secondary', mt: 0.5 };

function Tile({ label, value, valueTitle, wide, narrow, capTitle, was }) {
  return (
    <Card variant="outlined" sx={{ display: 'flex', flexDirection: 'column', gap: 0, minWidth: 0, px: { xs: 1.25, sm: 2.5 }, py: { xs: 1.5, sm: 2 } }} title={capTitle}>
      <Box component="span" sx={labelSx}>{label}</Box>
      <Typography component="p" sx={valueSx} title={valueTitle}>{value}</Typography>
      {wide ? (
        <Typography variant="caption" sx={{ ...capSx, display: { xs: 'none', sm: 'block' } }}>{wide}</Typography>
      ) : null}
      {narrow ? (
        <Typography variant="caption" sx={{ ...capSx, display: { xs: 'block', sm: 'none' } }}>{narrow}</Typography>
      ) : null}
      {was ? (
        <Typography variant="caption" sx={{ ...capSx, mt: 0.25, whiteSpace: { sm: 'nowrap' } }}>{was}</Typography>
      ) : null}
    </Card>
  );
}

Tile.propTypes = {
  capTitle: PropTypes.string,
  label: PropTypes.node.isRequired,
  narrow: PropTypes.string,
  value: PropTypes.string.isRequired,
  valueTitle: PropTypes.string,
  was: PropTypes.string,
  wide: PropTypes.string,
};

export default function AnalyticsTiles({ data, prior = null, siteType = null }) {
  // S10-1: Home's result tile and this one show the same number, so they use the same word (the site type's).
  const result = metricFor('conversions', siteType);
  const t = tilesModel(data, prior, siteType);
  // CVL-921 S5: a result that includes some with no visit says its two parts, the rate inside the first.
  const parts = t.converted.split;
  return (
    <Box component="section" aria-label="Totals for these dates" sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: { xs: 1, sm: 2 } }}>
      <Tile label="Visits" value={t.visits.value} valueTitle={t.visits.full} was={t.visits.was} />
      <Tile
        label={<TermTip label={result.label} definition={conversionLimit(siteType)} />}
        value={t.converted.value}
        valueTitle={t.converted.full}
        wide={parts ? parts.wide : `${t.converted.rate} of visits`}
        narrow={parts ? parts.narrow : t.converted.rate}
        capTitle={parts ? parts.line : `${t.converted.rate} of visits`}
        was={t.converted.was}
      />
      <Tile
        label="Time engaged"
        value={t.engaged.value}
        wide={t.engaged.caption}
        narrow="typical visit"
        capTitle={t.engaged.caption}
        was={t.engaged.was}
      />
    </Box>
  );
}

AnalyticsTiles.propTypes = { data: PropTypes.object.isRequired, prior: PropTypes.object, siteType: PropTypes.string };
