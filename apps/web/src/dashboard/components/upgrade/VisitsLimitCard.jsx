import * as React from 'react';
import PropTypes from 'prop-types';
import Card from '@mui/material/Card';
import { useUsage } from '../../internals/useUsage';
import { visitsCard } from '../../internals/upgrade-logic';
import UpgradePrompt from './UpgradePrompt';

/**
 * CVL-388 S38 visits_limit: ONE card, on Home only, while the month's visits are past the plan's (over or twice).
 * Every visit is still counted; recording carries on up to twice the plan's visits, and once it is paused (CVL-447) the
 * card says so and when it starts again. No dismiss while it is true; gone on the 1st.
 */
export default function VisitsLimitCard({ ws }) {
  const p = visitsCard(useUsage(ws), ws);
  if (!p) return null;
  return (
    <Card variant="outlined" component="section" aria-label="Visits this month" sx={{ px: 2, py: 1.5 }}>
      <UpgradePrompt p={p} />
    </Card>
  );
}
VisitsLimitCard.propTypes = { ws: PropTypes.string };
