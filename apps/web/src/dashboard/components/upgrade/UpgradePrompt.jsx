import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { trackUpgradeClick, useUpgradeImpression } from '../../internals/upgrade-prompt-track';

/**
 * CVL-388 S38: one upgrade prompt at a true limit — its line, with the number, and one short button to Upgrade
 * (Billing, or Shopify's plan page in a new tab), or "Ask the owner…" for a seat without the billing right.
 * `p` is a decision from internals/upgrade-logic.js; null shows nothing.
 */
export default function UpgradePrompt({ p, sx = null }) {
  const ref = useUpgradeImpression(p?.track ?? null);
  if (!p) return null;
  return (
    <Stack ref={ref} data-upgrade-prompt={p.track?.prompt} direction={{ xs: 'column', sm: 'row' }} spacing={1}
      useFlexGap sx={{ alignItems: { sm: 'center' }, flexWrap: 'wrap', ...sx }}>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>{p.line}{p.ask ? ` ${p.ask}.` : ''}</Typography>
      {p.button ? (
        <Button size="small" variant="outlined" href={p.href}
          {...(p.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          onClick={() => trackUpgradeClick(p.track)} sx={{ alignSelf: { xs: 'flex-start', sm: 'center' }, whiteSpace: 'nowrap' }}>
          {p.button}
        </Button>
      ) : null}
    </Stack>
  );
}
UpgradePrompt.propTypes = { p: PropTypes.object, sx: PropTypes.object };
