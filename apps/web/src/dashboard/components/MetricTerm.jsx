import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import { GLOSSARY, splitTerms } from '../internals/metricGlossary';

/**
 * A WORD THAT OPENS ITS DEFINITION: a dotted underline, and a small tooltip on
 * hover, on keyboard focus, and on a tap at 390. It opens rather than toggles,
 * and Escape, leaving it or tapping elsewhere closes it. Live's card titles
 * introduced the pattern; this is its one implementation, shared by Live (card
 * titles, the converted card's 0 line) and What to do (speed terms such as FCP).
 *
 * Inside a button — a finding's row, or its open head — the term cannot be a
 * second button, so it is a span and the button is the control: the button
 * points at the definition (aria-describedby), keyboard focus on it opens the
 * tooltip, and a TAP on the term opens the definition instead of the row. A
 * mouse click still opens the row; hovering already showed the definition.
 */

const tipSx = (t) => ({
  maxWidth: 320,
  px: 1.5,
  py: 1,
  fontSize: 12.5,
  fontWeight: 400,
  lineHeight: 1.45,
  color: 'text.primary',
  bgcolor: 'background.paper',
  border: '1px solid',
  borderColor: 'divider',
  boxShadow: (t.vars || t).palette.baseShadow,
});

const markedSx = (t) => ({
  cursor: 'help',
  textDecoration: 'underline dotted',
  textDecorationThickness: '1.5px',
  textUnderlineOffset: '4px',
  textDecorationColor: (t.vars || t).palette.text.secondary,
  '&:hover': { textDecorationColor: (t.vars || t).palette.text.primary },
});

const buttonSx = {
  p: 0,
  m: 0,
  border: 0,
  bgcolor: 'transparent',
  font: 'inherit',
  color: 'inherit',
  letterSpacing: 'inherit',
  textAlign: 'inherit',
  textTransform: 'inherit',
  verticalAlign: 'baseline',
  '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.light', outlineOffset: 2, borderRadius: '2px' },
};

/** Keyboard focus, not the focus a click or tap leaves behind. */
function keyboardFocus(el) {
  try {
    return el.matches(':focus-visible');
  } catch {
    return true;
  }
}

/** Ties a term inside a button to that button: its description, its keyboard focus, its Escape. */
function useHostButton(ref, descId, inButton, setOpen) {
  React.useEffect(() => {
    const host = inButton ? ref.current?.closest('button') : null;
    if (!host) return undefined;
    const ids = () => (host.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((id) => id && id !== descId);
    host.setAttribute('aria-describedby', [...ids(), descId].join(' '));
    const onFocus = () => keyboardFocus(host) && setOpen(true);
    const onBlur = () => setOpen(false);
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    host.addEventListener('focus', onFocus);
    host.addEventListener('blur', onBlur);
    host.addEventListener('keydown', onKey);
    return () => {
      host.removeEventListener('focus', onFocus);
      host.removeEventListener('blur', onBlur);
      host.removeEventListener('keydown', onKey);
      const left = ids();
      if (left.length) host.setAttribute('aria-describedby', left.join(' '));
      else host.removeAttribute('aria-describedby');
    };
  }, [ref, descId, inButton, setOpen]);
}

/**
 * @param {{ label: React.ReactNode, definition: string, anchor?: Element | null, inButton?: boolean,
 *   placement?: string, sx?: any, descId?: string }} props  `anchor`: where the tooltip hangs from
 *   (default: the term). `descId`: a hidden node the caller renders with the definition in it;
 *   without one, the term renders its own right after itself. Other props (e.g. data-term) land
 *   on the term itself.
 */
export function TermTip({ label, definition, anchor = null, inButton = false, placement = 'bottom-start', sx, descId: given, ...rest }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef(null);
  const pointer = React.useRef(null);
  const ownId = React.useId();
  const descId = given ?? ownId;
  useHostButton(ref, descId, inButton, setOpen);

  // A span never blurs, so a tap anywhere else is what closes it.
  React.useEffect(() => {
    if (!open || !inButton) return undefined;
    const away = (e) => !ref.current?.contains(e.target) && setOpen(false);
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open, inButton]);

  const fromTouch = () => pointer.current !== 'mouse';
  const own = inButton
    ? {
        component: 'span',
        onPointerDown: (e) => {
          pointer.current = e.pointerType;
        },
        onClick: (e) => {
          if (!fromTouch()) return;
          e.stopPropagation();
          setOpen(true);
        },
        // No ripple on the row for a tap that is not opening it.
        onTouchStart: (e) => e.stopPropagation(),
        onMouseDown: (e) => fromTouch() && e.stopPropagation(),
      }
    : {
        component: 'button',
        type: 'button',
        'aria-describedby': descId,
        onFocus: () => setOpen(true),
        onBlur: () => setOpen(false),
        // A tap also fires mouseenter first, so a click opens rather than toggles.
        onClick: () => setOpen(true),
        onKeyDown: (e) => e.key === 'Escape' && setOpen(false),
      };
  return (
    <>
      <Tooltip
        open={open}
        title={definition}
        placement={placement}
        describeChild
        disableHoverListener
        disableFocusListener
        disableTouchListener
        slotProps={{ popper: anchor ? { anchorEl: anchor } : {}, tooltip: { sx: tipSx } }}
      >
        <Box
          ref={ref}
          {...own}
          {...rest}
          onMouseEnter={() => setOpen(true)}
          onMouseLeave={() => setOpen(false)}
          sx={[...(inButton ? [] : [buttonSx]), markedSx, ...(Array.isArray(sx) ? sx : sx ? [sx] : [])]}
        >
          {label}
        </Box>
      </Tooltip>
      {!given && (
        <span hidden id={descId}>
          {definition}
        </span>
      )}
    </>
  );
}

TermTip.propTypes = {
  anchor: PropTypes.object,
  definition: PropTypes.string.isRequired,
  descId: PropTypes.string,
  inButton: PropTypes.bool,
  label: PropTypes.node.isRequired,
  placement: PropTypes.string,
  sx: PropTypes.oneOfType([PropTypes.object, PropTypes.func, PropTypes.array]),
};

/** One speed term, defined from the glossary. */
export default function MetricTerm({ term, inButton = false, descId }) {
  return <TermTip label={term} definition={GLOSSARY[term]} inButton={inButton} descId={descId} data-term={term} />;
}

MetricTerm.propTypes = { descId: PropTypes.string, inButton: PropTypes.bool, term: PropTypes.oneOf(Object.keys(GLOSSARY)).isRequired };

/**
 * A sentence as written, with each speed term in it marked. Words are never
 * changed, and the hidden definitions follow the whole sentence, so its text
 * still reads in one piece ("FCP is bad for 20% of loads").
 */
export function TermText({ text, inButton = false }) {
  const base = React.useId();
  const parts = splitTerms(text);
  return (
    <>
      {parts.map((part, i) =>
        'term' in part ? (
          <MetricTerm key={i} term={part.term} inButton={inButton} descId={`${base}-${i}`} />
        ) : (
          <React.Fragment key={i}>{part.text}</React.Fragment>
        ),
      )}
      {parts.map((part, i) =>
        'term' in part ? (
          <span key={`d${i}`} hidden id={`${base}-${i}`}>
            {GLOSSARY[part.term]}
          </span>
        ) : null,
      )}
    </>
  );
}

TermText.propTypes = { inButton: PropTypes.bool, text: PropTypes.oneOfType([PropTypes.string, PropTypes.number]) };
