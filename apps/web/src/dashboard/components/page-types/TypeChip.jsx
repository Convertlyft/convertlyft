import * as React from 'react';
import PropTypes from 'prop-types';
import Chip from '@mui/material/Chip';
import { SEVERITIES, tinted } from '../../internals/severity';
import { STATUS_WORDS, pageTypeEvidence } from '../../internals/pageTypesCopy';

/**
 * A page type's status, as a chip: Confirmed (solid), Estimated (lighter: outlined), Needs you
 * (amber, the Errors room's lane colour) or Not sorted yet (grey). It is a label, not a control —
 * no click, so never in the tab order. `data-evidence` carries the evidence class the status
 * implies (pageTypeEvidence), so the class follows the status wherever the chip is drawn.
 */
const SX = {
  confirmed: tinted('win'),
  // Outlined, no fill: lighter than the filled three. The hairline is the info line token, so the
  // outline shows in both schemes (the theme's default outline all but vanishes on dark).
  estimated: { borderColor: SEVERITIES.info.line },
  needs_you: tinted('warn'),
  not_sorted: tinted('info'),
};

export default function TypeChip({ status, sx }) {
  if (!Object.hasOwn(STATUS_WORDS, status)) return null;
  const evidence = pageTypeEvidence(status);
  return (
    <Chip
      size="small"
      variant={status === 'estimated' ? 'outlined' : 'filled'}
      label={STATUS_WORDS[status]}
      data-evidence={evidence ?? undefined}
      sx={{ height: 20, ...SX[status], ...sx }}
    />
  );
}

TypeChip.propTypes = {
  status: PropTypes.oneOf(Object.keys(STATUS_WORDS)),
  sx: PropTypes.object,
};
