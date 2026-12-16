import PropTypes from 'prop-types';
import { keyframes } from '@emotion/react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import { SEVERITIES } from '../../internals/severity';
import { INSTALL_WRONG_KEY_COPY } from '../../../../../../packages/db/src/install-copy';
import { formatRoute } from '../../internals/route';
import { statusBar } from '../../internals/setup-visit';
import { CopyButton } from '../install/InstallCode';

// The bar pinned to the bottom of "Add the tag": what we see right now, from
// the page views that reached us, changing in place. Nothing to press for it to
// update (app audit 2026-09-30, 01-first-day/setup).

const turn = keyframes({ to: { transform: 'rotate(360deg)' } });

/** "Listening", not "loading": a small neutral ring that stops when asked to. */
export function Spinner({ size = 14 }) {
  return (
    <Box
      component="span"
      aria-hidden="true"
      sx={{
        display: 'inline-block',
        flexShrink: 0,
        width: size,
        height: size,
        borderRadius: '50%',
        border: '2px solid currentColor',
        borderRightColor: 'transparent',
        color: 'text.secondary',
        animation: `${turn} 0.8s linear infinite`,
        '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
      }}
    />
  );
}

Spinner.propTypes = { size: PropTypes.number };

const Dot = ({ ink }) => (
  <Box component="span" aria-hidden="true" sx={{ width: 8, height: 8, mt: '6px', flexShrink: 0, borderRadius: '50%', bgcolor: ink }} />
);

Dot.propTypes = { ink: PropTypes.string };

const MARK = {
  win: <Dot ink={SEVERITIES.win.ink} />,
  warn: <Dot ink={SEVERITIES.warn.ink} />,
  wait: (
    <Box component="span" sx={{ display: 'flex', mt: '3px' }}>
      <Spinner />
    </Box>
  ),
};

export default function SetupStatusBar({ pageViews, host, siteUrl, onSee, onCheck, first = null, wrongKey = false, snippet = null, ws = null }) {
  const bar = statusBar(pageViews, host, first, wrongKey);
  return (
    <Box
      role="status"
      sx={{
        position: 'sticky',
        bottom: 0,
        zIndex: 2,
        display: 'flex',
        flexWrap: { xs: 'wrap', sm: 'nowrap' },
        alignItems: 'center',
        gap: { xs: 1.25, sm: 1.5 },
        minHeight: 56,
        mt: 2.5,
        // The card's own padding and border, so the bar is the card's last block, edge to edge.
        mx: { xs: '-17px', sm: '-25px' },
        mb: { xs: '-17px', sm: '-25px' },
        px: { xs: 2, sm: 3 },
        pt: 1.25,
        pb: { xs: 'calc(12px + env(safe-area-inset-bottom))', sm: 1.25 },
        bgcolor: 'background.paper',
        borderTop: '1px solid',
        borderColor: 'divider',
        borderRadius: '0 0 6px 6px',
      }}
    >
      <Box sx={{ flex: 1, minWidth: 0, flexBasis: { xs: '100%', sm: 'auto' }, display: 'flex', gap: 1, alignItems: 'flex-start' }}>
        {bar.tone === 'loading' ? (
          <Skeleton variant="text" width="60%" />
        ) : (
          <>
            {MARK[bar.tone]}
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2">{bar.text}</Typography>
              {bar.caption && (
                <Typography variant="caption" sx={{ display: 'block', mt: 0.25, color: 'text.secondary' }}>
                  {bar.caption}
                </Typography>
              )}
            </Box>
          </>
        )}
      </Box>
      {bar.action === 'see' && (
        <Button variant="contained" size="small" onClick={onSee} sx={{ flexShrink: 0, width: { xs: '100%', sm: 'auto' } }}>
          See them
        </Button>
      )}
      {bar.action === 'check' && (
        <Button variant="outlined" size="small" onClick={onCheck} sx={{ flexShrink: 0, width: { xs: '100%', sm: 'auto' } }}>
          Check my homepage
        </Button>
      )}
      {bar.action === 'copy' && snippet && (
        <CopyButton text={snippet} label={INSTALL_WRONG_KEY_COPY} variant="contained" sx={{ flexShrink: 0, width: { xs: '100%', sm: 'auto' } }} />
      )}
      {/* The line was not read just now: Install prints it, with the same Copy (as Home's card does). */}
      {bar.action === 'copy' && !snippet && (
        <Button variant="contained" size="small" href={formatRoute({ page: 'install', ws }, {})} sx={{ flexShrink: 0, width: { xs: '100%', sm: 'auto' } }}>
          {INSTALL_WRONG_KEY_COPY}
        </Button>
      )}
      {bar.action === 'open' && siteUrl && (
        <Button
          variant="outlined"
          size="small"
          href={siteUrl}
          target="_blank"
          rel="noopener"
          startIcon={<OpenInNewRoundedIcon />}
          sx={{ flexShrink: 0, width: { xs: '100%', sm: 'auto' } }}
        >
          Open my site
        </Button>
      )}
    </Box>
  );
}

SetupStatusBar.propTypes = {
  first: PropTypes.object,
  host: PropTypes.string,
  onCheck: PropTypes.func,
  onSee: PropTypes.func,
  pageViews: PropTypes.object,
  siteUrl: PropTypes.string,
  snippet: PropTypes.string,
  wrongKey: PropTypes.bool,
  ws: PropTypes.string,
};
