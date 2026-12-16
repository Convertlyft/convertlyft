import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useUsage } from '../../internals/useUsage';
import { keywordPrompt } from '../../internals/upgrade-logic';
import UpgradePrompt from './UpgradePrompt';

/**
 * CVL-388 S38 kw_limit, by + Add keywords (Rankings, Keywords): "{used} of {limit} keywords tracked" always; at the
 * limit (left 0, or after a refused add, which reads the usage again) the line and "Track N more" under it. Add stays
 * pressable. Nothing without a v2 keyword allowance.
 */
export default function KeywordLimit({ ws }) {
  const p = keywordPrompt(useUsage(ws), ws);
  if (!p) return null;
  return (
    <Box data-keyword-count sx={{ mb: 1.5 }}>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{p.count}</Typography>
      <UpgradePrompt p={p.limit} sx={{ mt: 0.5 }} />
    </Box>
  );
}
KeywordLimit.propTypes = { ws: PropTypes.string };
