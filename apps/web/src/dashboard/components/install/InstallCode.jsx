import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded';
import { copyExact, copyLabel } from '../../internals/install-page';

// The Install page's copy pieces: one hook, one button, one code block. The
// code block puts Copy INSIDE the block at its top right from 600 px, and a
// full-width button directly under it on a phone, so the button never drifts
// away from what it copies (app audit 2026-09-30).

const COPIED_MS = 2000;

/** [copied, copy(text)]: "Copied" for two seconds, only after a write that landed. */
export function useCopy() {
  const [copied, setCopied] = React.useState(false);
  const timer = React.useRef(null);
  React.useEffect(() => () => clearTimeout(timer.current), []);
  const copy = React.useCallback(async (text) => {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (!(await copyExact(text, clipboard))) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  }, []);
  return [copied, copy];
}

/** A button that copies `text` unchanged and says so. */
export function CopyButton({ text, label, variant = 'outlined', sx }) {
  const [copied, copy] = useCopy();
  return (
    <Button size="small" variant={variant} disabled={!text} onClick={() => copy(text)} sx={sx}>
      {copied ? 'Copied' : label}
    </Button>
  );
}

CopyButton.propTypes = { label: PropTypes.string, sx: PropTypes.object, text: PropTypes.string, variant: PropTypes.string };

const icon = (copied) => (copied ? <CheckRoundedIcon /> : <ContentCopyRoundedIcon />);

/**
 * Monospace, wrapping at any character (monospace only). `collapsible` folds
 * a long script to three lines behind "Show all". `label` names the button
 * inside the block ("Copy" when not given; the Setup wizard's says "Copy the line").
 */
export function CodeBlock({ text, variant = 'outlined', wideLabel = 'Copy the line', pending = false, collapsible = false, label = null }) {
  const [copied, copy] = useCopy();
  const [all, setAll] = React.useState(false);
  if (!text && !pending) return null;
  const folded = collapsible && !all;
  return (
    <>
      <Box sx={{ position: 'relative', mt: 1.5, p: 1.5, pr: { xs: 1.5, sm: label ? 19 : 13 }, borderRadius: 1, bgcolor: 'action.hover', minHeight: 44 }}>
        {text ? (
          <Box
            component="pre"
            data-verbatim=""
            sx={(t) => ({
              m: 0,
              fontFamily: t.typography.fontFamilyMono,
              fontSize: 12,
              lineHeight: 1.6,
              fontVariantLigatures: 'none',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              color: 'text.primary',
              ...(folded ? { maxHeight: '4.8em', overflow: 'hidden' } : {}),
            })}
          >
            {text}
          </Box>
        ) : (
          <Skeleton variant="text" width="72%" />
        )}
        <Button
          size="small"
          variant={variant}
          disabled={!text}
          startIcon={icon(copied)}
          onClick={() => copy(text)}
          sx={{ position: 'absolute', top: 6, right: 6, display: { xs: 'none', sm: 'inline-flex' } }}
        >
          {copied || !label ? copyLabel({ copied, wide: false }) : label}
        </Button>
      </Box>
      <Button
        fullWidth
        variant={variant}
        disabled={!text}
        startIcon={icon(copied)}
        onClick={() => copy(text)}
        sx={{ mt: 1, display: { xs: 'flex', sm: 'none' } }}
      >
        {copied ? 'Copied' : wideLabel}
      </Button>
      {collapsible && text && (
        <Button size="small" variant="text" onClick={() => setAll((v) => !v)} aria-expanded={all} sx={{ mt: 0.5 }}>
          {all ? 'Show less' : 'Show all'}
        </Button>
      )}
    </>
  );
}

CodeBlock.propTypes = {
  collapsible: PropTypes.bool,
  label: PropTypes.string,
  pending: PropTypes.bool,
  text: PropTypes.string,
  variant: PropTypes.string,
  wideLabel: PropTypes.string,
};
