import * as React from 'react';
import PropTypes from 'prop-types';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { useUsage } from '../../internals/useUsage';
import { planChip } from '../../internals/upgrade-logic';
import { trackUpgradeClick, useUpgradeImpression } from '../../internals/upgrade-prompt-track';

/**
 * CVL-388 S38 plan_chip: at the sidebar's foot (desktop and the phone menu), the plan's name, muted, and Upgrade.
 * No number, no colour change; Upgrade is hidden on the top step; a seat without the billing right reads
 * "Ask the owner". Nothing until /connect/usage answers with a plan.
 */
export default function PlanChip({ ws }) {
  const c = planChip(useUsage(ws), ws);
  const ref = useUpgradeImpression(c?.track ?? null);
  if (!c) return null;
  return (
    <Stack ref={ref} data-upgrade-prompt="plan_chip" direction="row" spacing={1} sx={{ alignItems: 'baseline', px: 2, py: 1 }}>
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>{c.name}</Typography>
      {c.link ? (
        <Link variant="caption" href={c.link.href} underline="hover" onClick={() => trackUpgradeClick(c.track)}
          {...(c.link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
          {c.link.label}
        </Link>
      ) : null}
      {c.ask ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>· {c.ask}</Typography> : null}
    </Stack>
  );
}
PlanChip.propTypes = { ws: PropTypes.string };
