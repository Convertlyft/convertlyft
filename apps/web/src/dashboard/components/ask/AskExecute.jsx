import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded';
import { seoAction, seoFailure, seoFailureLine } from '../../seo/seoApi';
import { connectCall } from '../../internals/connect-call';
import { useAsk } from './AskContext';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';

// THE PAID PULL, RUN BY THE PAGE, AT ONCE (design D2, §4.3).
//
// WHY HERE AND NOT ON THE SERVER. `/seo/action` is a separate serverless
// function rather than an in-process sibling of the Ask route, so the connect
// service cannot call it. The alternative — threading the owner's session into
// the turn so the server could act as them — would hand a turn a credential
// that reaches every same-origin route, which is a much larger change to what a
// turn HOLDS than to what it can do.
//
// This browser already has that session. It is the party the route was built to
// accept, it is where every other paid pull in this product is triggered from,
// and it spends against the same gate with the same refusals.
//
// IT IS NOT A CARD. AskProposals offers something and waits; this is the one
// thing the owner asked for in the sentence that started the turn, shown as a
// row with a Run now press (see SEC-04 below for why there is a press).
//
// A REFUSAL IS THE PRODUCT'S OWN. `seoFailureLine` writes the sentence the SEO
// page writes for the same failure, so an owner who is over budget reads the
// same words wherever they hit it.

const STARTED = 'The figures land in the stored readings shortly.';

// The one swap change Ask may hand the page — never "on" (D4). Run through the
// Swaps route with the owner's own session, like the Swaps page's own switch.
const SWAP_OFF = 'disable-swap';

async function perform(instruction, ws) {
  if (instruction.action === SWAP_OFF) {
    const res = await connectCall('/connect/swaps', {
      method: 'POST',
      body: { ws, action: 'disable', id: instruction.args?.id },
    });
    return res.status >= 200 && res.status < 300
      ? { phase: 'done', line: 'Turned off. It is no longer served to anybody.' }
      : { phase: 'failed', line: `It did not turn off, so nothing changed. You can switch it off on the ${ROOMS.swaps.menu} page.` };
  }
  const res = await seoAction(instruction.action, ws, instruction.args ?? {});
  const failure = seoFailure(res.status, res.body);
  return failure ? { phase: 'failed', line: seoFailureLine(failure, res.body) } : { phase: 'done', line: STARTED };
}

// SEC-04 (owner's choice, 2026-10-06; widened 2026-10-10). A turn that read
// text a stranger wrote — a crawled page, an anchor, an error message — may
// have been steered by it, and spending money, changing a standing cost or
// taking a live swap down always waits for a person. The SERVER decides and
// marks the frame `confirm: true` (connect-server ask-untrusted.ts), and this
// waits for a press. Only an explicit `false` runs at once: a frame that does
// not say is read the safe way. `untrusted` says which reason it was, so the
// line under the button is true.
export function autoRuns(instruction) {
  return instruction?.confirm === false;
}

function Row({ instruction, ws }) {
  const [state, setState] = React.useState(() => ({ phase: autoRuns(instruction) ? 'running' : 'offered', line: null }));
  // ONE RUN PER INSTRUCTION, EVER. A re-render must not spend again, and this
  // component re-renders on every frame of the answer still being written.
  const fired = React.useRef(false);

  const run = React.useCallback(() => {
    if (fired.current || !ws) return () => {};
    fired.current = true;
    let cancelled = false;
    setState({ phase: 'running', line: null });
    (async () => {
      const next = await perform(instruction, ws);
      if (cancelled) return;
      setState(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [instruction, ws]);

  React.useEffect(() => {
    if (!autoRuns(instruction)) return undefined;
    return run();
  }, [instruction, run]);

  // NOT A SPINNER. `polish-guard` bans them from this dashboard and AskSteps
  // gives the reason: a spinner draws the same picture every second, which is
  // indistinguishable from a hung page. The same quiet pulse the step list uses
  // for a reading in flight.
  const icon =
    state.phase === 'offered' ? null : state.phase === 'running' ? (
      <Box
        aria-hidden
        sx={{
          width: 9,
          height: 9,
          m: '4px 3px',
          borderRadius: '50%',
          bgcolor: 'primary.main',
          '@keyframes askRunPulse': { '0%, 100%': { opacity: 1 }, '50%': { opacity: 0.3 } },
          animation: 'askRunPulse 1.4s ease-in-out infinite',
          '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
        }}
      />
    ) : state.phase === 'done' ? (
      <CheckCircleRoundedIcon sx={{ fontSize: 16, mt: '3px', color: 'success.main' }} />
    ) : (
      <ErrorOutlineRoundedIcon sx={{ fontSize: 16, mt: '3px', color: 'warning.main' }} />
    );

  return (
    <Stack direction="row" sx={{ alignItems: 'flex-start', gap: 1, py: 0.5, minWidth: 0 }}>
      <Box sx={{ flexShrink: 0, width: 16 }}>{icon}</Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ color: 'text.primary' }}>
          {instruction.summary}
        </Typography>
        {state.line ? (
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
            {state.line}
          </Typography>
        ) : null}
        {state.phase === 'offered' ? (
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
            {instruction.untrusted === false
              ? 'Nothing is spent or changed until you press Run now.'
              : 'This answer read text from other websites, so nothing is spent until you press Run now.'}
          </Typography>
        ) : null}
      </Box>
      {state.phase === 'offered' ? (
        <Button size="small" variant="outlined" startIcon={<PlayArrowRoundedIcon />} onClick={() => run()} sx={{ flexShrink: 0, ml: 'auto' }}>
          Run now
        </Button>
      ) : null}
    </Stack>
  );
}

Row.propTypes = { instruction: PropTypes.object.isRequired, ws: PropTypes.string };

export default function AskExecute({ execute }) {
  const ask = useAsk();
  const ws = ask?.workspaceId ?? ask?.ws ?? null;
  if (!Array.isArray(execute) || execute.length === 0) return null;
  return (
    <Box aria-label="Running now" sx={{ mt: 1.5, pl: 1.5, borderLeft: '2px solid', borderColor: 'primary.main' }}>
      {execute.map((instruction, i) => (
        <Row key={`${instruction.action}-${i}`} instruction={instruction} ws={ws} />
      ))}
    </Box>
  );
}

AskExecute.propTypes = { execute: PropTypes.array };
