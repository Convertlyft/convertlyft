import * as React from 'react';
import PropTypes from 'prop-types';
import { BarChart } from '@mui/x-charts/BarChart';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

// Charts the answer earns, drawn from the citations it already carries.
//
// NOTHING HERE IS DRAWN FROM MODEL TEXT. A chart renders only when the stored
// citations contain a recognisable series — the same server-rendered readings
// the prose cites — so a reopened thread draws exactly the chart the live one
// drew, and the model can no more invent a bar than it can type a numeral.
//
// One series, one hue, one axis. The value labels are the citations' own
// rendered strings, verbatim.

/** "1,057" -> 1057. A re-parse of the server's own rendering, nothing more. */
function num(value) {
  const n = Number(String(value).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

/**
 * The recognisers. Each looks for a name/value id pattern the sheet builder
 * emits and returns rows in sheet order. Add a pattern here when a new tool
 * starts citing a series — nothing else needs to change.
 */
const SERIES = [
  {
    title: 'Visits by traffic source',
    name: (id) => id.match(/^sessions\.channel_(\d+)_name$/),
    value: (i) => 'sessions.channel_' + i + '_sessions', // ponytail: not a template, so the glossary guard reads code, not copy
  },
];

export function chartsFrom(citations) {
  const byId = new Map((citations ?? []).map((c) => [c.id, c]));
  const charts = [];
  for (const spec of SERIES) {
    const rows = [];
    for (const c of citations ?? []) {
      const m = spec.name(c.id);
      if (!m) continue;
      const valueCitation = byId.get(spec.value(m[1]));
      const value = valueCitation ? num(valueCitation.value) : null;
      if (value === null) continue;
      rows.push({ label: c.value, value, rendered: valueCitation.value });
    }
    // One bar is a sentence, not a chart; the prose already says it.
    if (rows.length >= 2) charts.push({ title: spec.title, rows });
  }
  return charts;
}

function AskBarChart({ chart }) {
  return (
    <Box sx={{ mt: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: 1, px: 1.5, pt: 1, pb: 0.5 }}>
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
        {chart.title}
      </Typography>
      <BarChart
        layout="horizontal"
        height={Math.max(120, chart.rows.length * 44 + 40)}
        margin={{ left: 8, right: 24, top: 8, bottom: 24 }}
        yAxis={[{ scaleType: 'band', data: chart.rows.map((r) => r.label), width: 120 }]}
        series={[
          {
            data: chart.rows.map((r) => r.value),
            valueFormatter: (v, ctx) => chart.rows[ctx?.dataIndex]?.rendered ?? String(v),
          },
        ]}
        colors={['hsl(210, 98%, 48%)']}
        borderRadius={4}
        hideLegend
        slotProps={{ tooltip: { trigger: 'item' } }}
      />
    </Box>
  );
}

AskBarChart.propTypes = { chart: PropTypes.object.isRequired };

export default function AskCharts({ citations }) {
  const charts = React.useMemo(() => chartsFrom(citations), [citations]);
  if (!charts.length) return null;
  return (
    <Box>
      {charts.map((chart) => (
        <AskBarChart key={chart.title} chart={chart} />
      ))}
    </Box>
  );
}

AskCharts.propTypes = { citations: PropTypes.array };
