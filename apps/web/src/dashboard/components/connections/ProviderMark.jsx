import * as React from 'react';
import PropTypes from 'prop-types';
import GitHubIcon from '@mui/icons-material/GitHub';
import GoogleIcon from '@mui/icons-material/Google';
import { PROVIDERS } from '../../internals/connectionsPage';

/** The 24px provider mark beside a name: GitHub's, or Google's "G". Decorative — the name says it. */
export default function ProviderMark({ provider, size = 24 }) {
  const Icon = PROVIDERS[provider]?.mark === 'github' ? GitHubIcon : GoogleIcon;
  return <Icon aria-hidden="true" sx={{ fontSize: size, color: 'text.primary', display: 'block' }} />;
}

ProviderMark.propTypes = {
  provider: PropTypes.string.isRequired,
  size: PropTypes.number,
};
