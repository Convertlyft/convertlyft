import * as React from 'react';
import PropTypes from 'prop-types';
import { useUsage } from '../../internals/useUsage';
import { briefPrompt } from '../../internals/upgrade-logic';
import UpgradePrompt from './UpgradePrompt';

/** CVL-388 S38 brief_limit, under "Uses 1 of your …" by Generate / Try again: only when the month's briefs are all used. */
export default function BriefLimit({ ws }) {
  return <UpgradePrompt p={briefPrompt(useUsage(ws), ws)} sx={{ mt: 0.5 }} />;
}
BriefLimit.propTypes = { ws: PropTypes.string };
