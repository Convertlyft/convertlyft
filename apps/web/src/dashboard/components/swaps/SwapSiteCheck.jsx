import * as React from 'react';
import PropTypes from 'prop-types';
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded';
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import { useReducedMotion } from '../../internals/reduced-motion';
import { SEVERITIES } from '../../internals/severity';

// THE SITE CHECK (app audit 2026-09-30, 05-grow/swaps): can the homepage show a
// swap at all? Shown only when it cannot, or could not be read; a passing check
// is one neutral line in the list's caption instead. Amber is the icon and the
// title — the one place on the page the problem is said; rows only point at it.
// The words come from swaps-reads.js `siteCheckCopy`, which never names another
// workspace or prints its key.

function CopyLine({ line }) {
  const [copied, setCopied] = React.useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(line);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Button size="small" variant="outlined" startIcon={<ContentCopyRoundedIcon />} onClick={copy} sx={{ width: { xs: '100%', sm: 'auto' }, minHeight: { xs: 40, sm: 0 } }}>
      {copied ? 'Copied' : 'Copy the line'}
    </Button>
  );
}

CopyLine.propTypes = { line: PropTypes.string.isRequired };

function Body({ copy, onRecheck, onSettings }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.25, mt: 0.75, ml: { xs: 0, sm: 3.75 } }}>
      {copy.paras.map((p) => (
        <Typography key={p.slice(0, 40)} variant="body2" sx={{ maxWidth: '86ch' }}>{p}</Typography>
      ))}
      {copy.line ? (
        <Box
          component="pre"
          sx={{
            m: 0, p: 1.5, borderRadius: 1, bgcolor: 'action.hover', border: 1, borderColor: 'divider',
            fontFamily: 'fontFamilyMono', fontSize: 12, lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'break-all',
          }}
        >
          {copy.line}
        </Box>
      ) : null}
      {copy.lineNote ? <Typography variant="caption" sx={{ color: 'text.secondary', maxWidth: '86ch' }}>{copy.lineNote}</Typography> : null}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        {copy.actions.includes('copy') && copy.line ? <CopyLine line={copy.line} /> : null}
        {copy.actions.includes('settings') ? <Button size="small" onClick={onSettings}>Settings</Button> : null}
        {copy.actions.includes('recheck') ? <Button size="small" onClick={onRecheck}>Check again</Button> : null}
      </Box>
    </Box>
  );
}

Body.propTypes = { copy: PropTypes.object.isRequired, onRecheck: PropTypes.func, onSettings: PropTypes.func };

const warnIcon = <WarningAmberRoundedIcon fontSize="small" sx={{ color: SEVERITIES.warn.ink, flexShrink: 0, mt: '1px' }} />;

export default function SwapSiteCheck({ check, copy, compact, onRecheck, onSettings }) {
  const [open, setOpen] = React.useState(false);
  const animation = useReducedMotion() ? false : 'wave';
  if (check?.state === 'loading') {
    return (
      <Card role="status" variant="outlined" aria-busy="true" aria-label="Checking your site" sx={{ p: { xs: 2, sm: 2.5 } }}>
        <Skeleton animation={animation} variant="rounded" width="60%" height={14} />
        <Skeleton animation={animation} variant="rounded" width="85%" height={11} sx={{ mt: 1.25 }} />
      </Card>
    );
  }
  if (!copy || copy.tone === 'ok') return null;

  if (copy.tone === 'neutral') {
    return (
      <Card variant="outlined" component="section" aria-label="Site check" sx={{ p: { xs: 2, sm: 2.5 }, py: 1.5 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 0.5 }}>
          <Typography variant="body2" sx={{ minWidth: 0, flex: '1 1 320px' }}>{copy.title}</Typography>
          <Button size="small" onClick={onRecheck}>Check again</Button>
        </Box>
      </Card>
    );
  }

  if (compact && copy.compact) {
    return (
      <Card variant="outlined" component="section" aria-label="Site check" sx={{ px: { xs: 2, sm: 2.5 }, py: 1.25 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.25, rowGap: 0.25 }}>
          {warnIcon}
          <Typography variant="body2" sx={{ color: SEVERITIES.warn.ink, fontWeight: 600, minWidth: 0, flex: '1 1 260px' }}>{copy.compact}</Typography>
          <Button size="small" aria-expanded={open} onClick={() => setOpen((o) => !o)} sx={{ ml: { xs: 3, sm: 0 } }}>
            {open ? 'Hide' : copy.more ?? 'Show why'}
          </Button>
        </Box>
        {open ? <Body copy={copy} onRecheck={onRecheck} onSettings={onSettings} /> : null}
      </Card>
    );
  }

  return (
    <Card variant="outlined" component="section" aria-labelledby="swaps-site-check" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.25 }}>
        {warnIcon}
        <Typography id="swaps-site-check" component="h3" variant="subtitle2" sx={{ color: SEVERITIES.warn.ink, fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>
          {copy.title}
        </Typography>
      </Box>
      <Body copy={copy} onRecheck={onRecheck} onSettings={onSettings} />
    </Card>
  );
}

SwapSiteCheck.propTypes = {
  check: PropTypes.object,
  compact: PropTypes.bool,
  copy: PropTypes.object,
  onRecheck: PropTypes.func,
  onSettings: PropTypes.func,
};
