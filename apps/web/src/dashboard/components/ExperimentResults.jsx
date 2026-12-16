import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { connectCall } from '../internals/connect-call';
import { EVIDENCE_WORDS } from '../internals/evidence';
import { SEVERITIES } from '../internals/severity';
import { VERDICTS } from '../internals/swap-test-logic';
import { EVIDENCE } from '../../../../../packages/db/src/owner-words';

// G5: the verdict chip. Green = ship (a win), red = roll back (it hurts or
// cannot pay off), amber = needs a look (the split is off), plain = keep
// running. Label and colour travel together (voice.md).
function VerdictChip({ verdict }) {
  const v = VERDICTS[verdict];
  if (!v) return null;
  const sev = v.tone === 'ok' ? SEVERITIES.win : v.tone === 'broken' ? SEVERITIES.broken : v.tone === 'warn' ? SEVERITIES.warn : null;
  return (
    <Chip
      size="small"
      label={v.label}
      variant={sev ? 'filled' : 'outlined'}
      sx={sev ? { bgcolor: sev.wash, color: sev.ink, fontWeight: 600 } : { fontWeight: 600 }}
    />
  );
}

VerdictChip.propTypes = { verdict: PropTypes.string.isRequired };

// WHAT AN EXPERIMENT SHOWED — and, far more often, that it cannot say yet.
//
// THE VERDICT IS NOT COMPUTED HERE, AND THAT IS THE WHOLE DESIGN OF THIS FILE.
// The server sends `verdict_line`; this panel renders it. Two rates and a bar
// chart tempt a reader into "v1 is winning" long before that is true, and at
// ~55 visitors a day most tests spend their whole life in the state where it is
// not. A room that could draw its own conclusion would be a second opinion the
// server never sanctioned — and it would be the optimistic one, because the
// bigger number always looks like the answer.
//
// SO THERE IS NO CHART. A bar chart of two rates says "compare these" and
// invites exactly the reading §6.7 refuses. Counts, rates, and a sentence.
//
// The arms are shown whatever the verdict says, because the counts are real
// even when the conclusion is not — an owner is entitled to see how far along
// their test is without being told a story about it.
//
// EVERY FIGURE CARRIES ITS EVIDENCE CLASS (Swaps redesign, app audit
// 2026-09-30): the counts are `measured` — people who saw each version, and how
// many of them then did the goal, counted from this site's own events. A
// pre-registered test (S35) still says "Running counts, not a result" in the
// server's own sentence, below them.

function Arm({ arm }) {
  return (
    <Stack
      direction="row"
      sx={{ alignItems: 'baseline', justifyContent: 'space-between', gap: 2, py: 0.5 }}
    >
      <Typography variant="body2" sx={{ color: 'text.primary', minWidth: 0 }}>
        {arm.control ? `${arm.arm} (control)` : arm.arm}
      </Typography>
      <Typography
        variant="caption"
        sx={(t) => ({ color: 'text.secondary', fontFamily: t.typography.fontFamilyMono, whiteSpace: 'nowrap' })}
      >
        {/* A RATE OVER NOBODY IS NOT ZERO. The reader sends null; "—" is what
            "nothing to divide" looks like, and 0% would be a claim. */}
        {`${arm.converted.toLocaleString('en-US')} of ${arm.exposed.toLocaleString('en-US')}`}
        {arm.rate === null ? ' · —' : ` · ${arm.rate}%`}
      </Typography>
    </Stack>
  );
}

Arm.propTypes = { arm: PropTypes.object.isRequired };

function Experiment({ experiment }) {
  return (
    <Box sx={{ py: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
      <Stack direction="row" sx={{ alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
          {experiment.name}
        </Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          {experiment.status}
          {experiment.goal ? ` · goal: ${experiment.goal}` : ''}
        </Typography>
      </Stack>

      <Box sx={{ mt: 0.5 }}>
        {(experiment.arms ?? []).map((arm) => (
          <Arm key={arm.arm} arm={arm} />
        ))}
      </Box>
      {(experiment.arms ?? []).length ? (
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mt: 0.5, flexWrap: 'wrap' }}>
          <Chip size="small" variant="outlined" label={EVIDENCE.measured} title={EVIDENCE_WORDS.measured} sx={{ fontSize: 10.5, height: 20 }} />
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            People who saw each version, and how many of them then did the goal — {EVIDENCE_WORDS.measured}.
          </Typography>
        </Stack>
      ) : null}

      {/* THE SERVER'S SENTENCE, RENDERED VERBATIM. Never reworded here: the
          wording is the finding, and "no arm is ahead by enough to call yet" is
          a different claim from "no difference". */}
      {Array.isArray(experiment.verdicts) && experiment.verdicts.length ? (
        experiment.verdicts.map((v) => (
          <Stack key={v.arm} direction="row" sx={{ alignItems: 'flex-start', gap: 1, mt: 1 }}>
            <VerdictChip verdict={v.verdict} />
            <Typography variant="body2">{v.line}</Typography>
          </Stack>
        ))
      ) : (
        <Typography variant="body2" sx={{ mt: 1, color: experiment.decided ? 'text.primary' : 'text.secondary' }}>
          {experiment.verdict_line}
        </Typography>
      )}

      {experiment.underpowered ? (
        <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: 'warning.main' }}>
          Started past the power check — the counts are real and no result should be read from them.
        </Typography>
      ) : null}
    </Box>
  );
}

Experiment.propTypes = { experiment: PropTypes.object.isRequired };

export default function ExperimentResults({ ws }) {
  const [state, setState] = React.useState({ loading: true, experiments: [], error: null });

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await connectCall(`/connect/swaps/experiments?ws=${ws}`);
      if (cancelled) return;
      if (res.status === 200) setState({ loading: false, experiments: res.body?.experiments ?? [], error: null });
      else setState({ loading: false, experiments: [], error: res.status === 0 ? 'service_down' : 'unreadable' });
    })();
    return () => {
      cancelled = true;
    };
  }, [ws]);

  // NOTHING IS DRAWN WHEN THERE IS NOTHING TO SAY. An empty panel headed
  // "Experiments" on a site that has never run one is furniture, and the Swaps
  // room already has enough to read.
  if (state.loading || state.error || state.experiments.length === 0) return null;

  return (
    <Card variant="outlined" component="section" aria-labelledby="swaps-experiments" sx={{ mt: 2, p: { xs: 2, sm: 2.5 }, pb: 1 }}>
      <Typography id="swaps-experiments" component="h3" variant="subtitle2" sx={{ mb: 0.5 }}>
        Experiments
      </Typography>
      {state.experiments.map((experiment) => (
        <Experiment key={experiment.id} experiment={experiment} />
      ))}
    </Card>
  );
}

ExperimentResults.propTypes = { ws: PropTypes.string.isRequired };
