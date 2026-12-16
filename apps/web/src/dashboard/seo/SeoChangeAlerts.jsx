import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { tinted } from '../internals/severity';
import { changeAlertsView } from './change-alerts';
import { morePagesLabel, splitSectionHeading } from '../../../../../packages/db/src/seo-change-copy';

/**
 * S27 — THE CRAWL'S CHANGE ALERTS, rendered where they belong: Site audit ›
 * Crawl history (R3; the Overview carries only R1's one-line summary).
 *
 * Every sentence is S27's (change-alerts.js over packages/db/src/seo-change-
 * copy.ts, which the banned-copy gate scans): crawl state only — "no longer
 * detected on the <date> crawl", "detected again" — never a metric delta,
 * never a "because", never a word that credits a change to a fix. The same
 * two gates as the findings decide which types are named; the rest are
 * counted. Nothing at all for a crawl not compared yet, or the first crawl of
 * a site: "nothing changed" would claim a comparison nobody made.
 */

/** Each kind of change, in the room's colours: green only for "no longer detected". */
const CHANGE = {
  no_longer_detected: { label: 'No longer detected', tone: 'win' },
  detected: { label: 'New', tone: 'warn' },
  detected_again: { label: 'Detected again', tone: 'warn' },
};

export default function SeoChangeAlerts({ changes }) {
  const view = changeAlertsView(changes);
  if (!view) return null;
  return (
    <Card variant="outlined" component="section" aria-label="What changed between crawls">
      <CardContent>
        <Typography variant="h6" component="h2">What changed between crawls</Typography>
        {view.heading ? (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{view.heading}</Typography>
        ) : null}
        {view.groups.length > 0 ? (
          <Stack spacing={1.5} sx={{ mt: 1.5 }}>
            {view.groups.map((g, i) => {
              const change = CHANGE[g.key.split(':')[0]] ?? null;
              // CVL-444 S20 (seo_alerts_split): each section's heading over its first group.
              const opens = g.section && g.section !== view.groups[i - 1]?.section;
              return (
                <React.Fragment key={g.key}>
                {opens ? <Typography variant="subtitle2" component="h3">{splitSectionHeading(g.section)}</Typography> : null}
                <Box sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5 }}>
                  <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                    {change ? <Chip size="small" label={change.label} sx={tinted(change.tone)} /> : null}
                    <Typography variant="body2" component="h3" sx={{ fontWeight: 600 }}>{g.title}</Typography>
                  </Stack>
                  <Typography variant="body2" sx={{ mt: 0.5 }}>{g.sentence}</Typography>
                  {g.paths.length > 0 ? (
                    <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
                      {g.paths.map((p) => (
                        <Typography key={p} component="li" variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>{p}</Typography>
                      ))}
                    </Box>
                  ) : null}
                  {g.more > 0 ? (
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>{morePagesLabel(g.more)}</Typography>
                  ) : null}
                </Box>
                </React.Fragment>
              );
            })}
          </Stack>
        ) : null}
        {view.notes.map((n) => (
          <Typography key={n} variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>{n}</Typography>
        ))}
      </CardContent>
    </Card>
  );
}

SeoChangeAlerts.propTypes = {
  /** The audit read's `changes` block (seo-change-alerts.mjs CHANGES_SQL), or null. */
  changes: PropTypes.object,
};
