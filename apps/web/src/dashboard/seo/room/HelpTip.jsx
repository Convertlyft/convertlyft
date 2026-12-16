import * as React from 'react';
import PropTypes from 'prop-types';
import { TermTip } from '../../components/MetricTerm';

const markSx = {
  ml: 0.75,
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 18,
  height: 18,
  flexShrink: 0,
  borderRadius: '50%',
  border: '1px solid',
  borderColor: 'text.secondary',
  color: 'text.secondary',
  fontSize: 12,
  fontWeight: 600,
  lineHeight: 1,
  textDecoration: 'none',
  cursor: 'help',
  // The visible mark is small; the target to hit is not (touch >= 44px).
  '&::after': { content: '""', position: 'absolute', inset: -13 },
};

/**
 * Touch-ups #17: the "?" beside a screen, tab or section header. TermTip does the
 * work (hover, keyboard focus, tap, Escape). In a header it is its own button with
 * the full text as its label; inside a tab it is a span, because a button cannot
 * sit inside the tab's own button, and the tab points at the text instead.
 */
export default function HelpTip({ text, inButton = false }) {
  return <TermTip label="?" definition={text} inButton={inButton} sx={markSx} />;
}
HelpTip.propTypes = { text: PropTypes.string.isRequired, inButton: PropTypes.bool };
