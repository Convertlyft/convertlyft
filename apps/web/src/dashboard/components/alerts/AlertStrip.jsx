import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { dayLabel } from '../../../../../../packages/db/src/alert-copy';
import { SEVERITIES } from '../../internals/severity';
import { dayLine, deliveryLine, weekdayLabel } from '../../internals/alert-lines';

/**
 * A live rule's last 14 days, one cell per day, oldest on the left (app audit
 * 2026-09-30, 06-follow-up/alerts) — and, opened, the same days as lines.
 *
 * Each cell says its day in words (title and aria-label), so the strip is never
 * colour alone. The cells: fired = filled in the rule's tone · fine = filled
 * neutral · could not check = neutral, hatched · no check ran = hollow, dashed ·
 * no check ran but the briefing met the rule = dashed with a dot in the tone,
 * and a solid ring when that day should have emailed · due later this morning =
 * dotted · before the alert was on = blank.
 */

const line = (sev) => SEVERITIES[sev].line;

export function cellSx(kind, sev, owed = false) {
  const base = { width: { xs: 16, md: 14 }, height: { xs: 16, md: 14 }, borderRadius: '3px', flexShrink: 0, boxSizing: 'border-box', position: 'relative' };
  switch (kind) {
    case 'fired':
      return { ...base, bgcolor: line(sev) };
    case 'fine':
      return { ...base, bgcolor: SEVERITIES.info.wash, border: `1px solid ${SEVERITIES.info.line}` };
    case 'could':
      return { ...base, bgcolor: SEVERITIES.info.wash, backgroundImage: `repeating-linear-gradient(45deg, ${SEVERITIES.info.line} 0 1px, transparent 1px 4px)` };
    case 'missed':
      return {
        ...base,
        border: owed ? `2px solid ${line(sev)}` : '1px dashed',
        borderColor: owed ? line(sev) : 'divider',
        '&::after': { content: '""', position: 'absolute', inset: 0, m: 'auto', width: 6, height: 6, borderRadius: '50%', bgcolor: line(sev) },
      };
    case 'due':
      return { ...base, border: '1px dotted', borderColor: 'text.secondary' };
    case 'before':
      return { ...base };
    default:
      return { ...base, border: '1px dashed', borderColor: 'divider' };
  }
}

/** A day's sentence for its cell: "Sun 4 Oct: No check ran. …". */
const cellText = (rule, d, siteType) => `${weekdayLabel(d.date)}: ${dayLine(rule, d, siteType)}`;

export function StripCells({ rule, model, sev, siteType = null }) {
  const first = model.days[0];
  const last = model.days[model.days.length - 1];
  return (
    <Box sx={{ width: { xs: '100%', md: 'auto' } }}>
      {/* QA-063: a labelled group of labelled day images; inside role="img" the days' own labels were prohibited. */}
      <Box
        role="group"
        aria-label={`Every day from ${dayLabel(first.date)} to ${dayLabel(last.date)}`}
        sx={{ display: 'flex', gap: { xs: '4px', md: '3px' }, flexWrap: 'nowrap' }}
      >
        {model.days.map((d) => (
          <Box key={d.date} component="span" role="img" title={cellText(rule, d, siteType)} aria-label={cellText(rule, d, siteType)} sx={cellSx(d.kind, sev, d.owed === 'fire')} />
        ))}
      </Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 0.5 }}>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>{dayLabel(first.date)}</Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>{dayLabel(last.date)}</Typography>
      </Box>
    </Box>
  );
}
StripCells.propTypes = { model: PropTypes.object.isRequired, rule: PropTypes.object.isRequired, sev: PropTypes.string.isRequired, siteType: PropTypes.string };

/** A swatch before a caption part, the same shape as the cell it names. */
export function Swatch({ kind, sev, owed = false }) {
  return <Box component="span" aria-hidden sx={{ ...cellSx(kind, sev, owed), display: 'inline-block', width: 10, height: 10, mr: 0.5, verticalAlign: '-1px' }} />;
}
Swatch.propTypes = { kind: PropTypes.string.isRequired, owed: PropTypes.bool, sev: PropTypes.string.isRequired };

/** "Every check, last 14 days", opened: newest first, one line per day. */
export function CheckHistory({ rule, model, sev, siteType = null }) {
  const days = [...model.days].reverse().filter((d) => d.kind !== 'before');
  return (
    <Box component="ul" aria-label="Every check, last 14 days" sx={{ listStyle: 'none', p: 0, m: 0, mt: 1 }}>
      {days.map((d) => {
        const delivery = deliveryLine(rule, d);
        return (
          <Box
            component="li"
            key={d.date}
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '84px 16px minmax(0,1fr)', md: '96px 14px minmax(0,1fr) 240px' },
              columnGap: 1.5,
              rowGap: 0.25,
              alignItems: 'start',
              py: 0.75,
              borderTop: '1px solid',
              borderColor: 'divider',
            }}
          >
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>{weekdayLabel(d.date)}</Typography>
            <Box component="span" aria-hidden sx={{ ...cellSx(d.kind, sev, d.owed === 'fire'), mt: '3px' }} />
            <Typography variant="body2">{dayLine(rule, d, siteType)}</Typography>
            <Typography
              variant="caption"
              sx={{
                gridColumn: { xs: '3', md: 'auto' },
                textAlign: { xs: 'left', md: 'right' },
                color: delivery.failed ? SEVERITIES.broken.ink : 'text.secondary',
                fontWeight: delivery.failed ? 600 : 400,
              }}
            >
              {delivery.text}
            </Typography>
          </Box>
        );
      })}
    </Box>
  );
}
CheckHistory.propTypes = { model: PropTypes.object.isRequired, rule: PropTypes.object.isRequired, sev: PropTypes.string.isRequired, siteType: PropTypes.string };
