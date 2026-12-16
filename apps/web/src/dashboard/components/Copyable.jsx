import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';

// Lifted out of ApiAccessCard.jsx unchanged when the API reference moved into
// its own file and needed the same thing. Same reasoning TokenField's header
// gives for its own move: this reads no page state and takes one string, so it
// is a relocation rather than a refactor.
//
// THE TYPE STYLE LIVES HERE TOO, and that is the half that mattered. Splitting
// the reference out left `MONO` defined twice, in two files, describing one
// thing — which is how one copy ends up a point smaller than the other with
// nobody noticing, on the two surfaces most likely to be read side by side.

export const MONO = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 };

/**
 * A block somebody is meant to paste, with the button that does it.
 *
 * The button is not decoration: these blocks carry a line continuation and a
 * header, and a reader hand-selecting a `<pre>` drops the second line as often
 * as not — producing a command that runs and 401s.
 */
export default function Copyable({ text, label, wrap = false }) {
  const [copied, setCopied] = React.useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      },
      () => setCopied(false),
    );
  };
  return (
    <Box sx={{ position: 'relative', mb: 1 }}>
      <Box
        component="pre"
        tabIndex={0} // S7-1 (axe scrollable-region-focusable): a long line scrolls, so the keyboard can reach it
        sx={{
          ...MONO,
          bgcolor: 'action.hover',
          // QA-134: its own ink, not the parent's. Inside the token reveal (a warning Alert) the
          // inherited amber text on action.hover over amber was 4.36:1.
          color: 'text.primary',
          borderRadius: 1,
          p: 1.5,
          // Room for the button, so it never sits on the text: beside it from
          // 600px up, above it on a phone (it covered the URL at 390).
          pr: { sm: 9 },
          pt: { xs: 4.5, sm: 1.5 },
          m: 0,
          overflowX: 'auto',
          // `wrap`: prose to paste (a question, a prompt) wraps instead of scrolling under the button.
          whiteSpace: wrap ? 'pre-wrap' : 'pre',
          overflowWrap: wrap ? 'anywhere' : undefined,
        }}
      >
        {text}
      </Box>
      <Button size="small" onClick={copy} sx={{ position: 'absolute', top: 4, right: 4 }}>
        {copied ? 'Copied' : (label ?? 'Copy')}
      </Button>
    </Box>
  );
}

Copyable.propTypes = { text: PropTypes.string, label: PropTypes.string, wrap: PropTypes.bool };
