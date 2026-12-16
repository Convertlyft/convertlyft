import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import { seoAction, seoFailure, seoFailureLine } from '../../seo/seoApi';
import { connectCall } from '../../internals/connect-call';
import { pushSummary, serviceFailure } from '../../internals/channels-logic';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';

// The approval card — the agent NOMINATES, the owner PRESSES.
//
// Every word on this card was written server-side off a fixed menu; the model
// only picked which action fits the conversation (and, for a funnel, drafted
// the name and steps the card shows verbatim — what you read is exactly what
// Approve saves). The press fires the same owner-gated routes the product's
// own buttons fire, from this browser. The agent holds no way to press.
//
// EPHEMERAL BY DESIGN. Cards live on the turn that offered them and do not
// come back when a thread reopens: a spend button surfacing days later, priced
// against a different day's ceiling, is worse than one that expired.
//
// TWO FREE CARDS (DESIGN v2 D1): `push-snippet` opens the draft pull request
// the Channels page's own button opens, and `share-answer` opens the share
// dialog for the nearest finished answer. Neither spends anything.

const STARTED = {
  seo: 'Started. The results land in the stored readings — ask again in a little while, or watch the SEO page.',
  report: `Queued. The report lands in ${ROOMS.digests.menu} after its next run.`,
};

/** What a push that did not open a pull request means, in the Channels
 *  page's own vocabulary (`serviceFailure`). */
const PUSH_FAILURE = {
  needs_reauth: 'GitHub stopped accepting our access — reconnect it on the Channels page, then try again.',
  needs_selection: 'No repository is chosen yet — pick one on the Channels page, then try again.',
  not_permitted: 'Only the workspace owner can push from here.',
  not_configured: 'GitHub is not set up on our side yet, so nothing can be pushed.',
  mint_failed: 'GitHub did not give us access just now — nothing was pushed.',
  service_down: 'The connect service is not answering, so nothing was pushed.',
  unavailable: 'GitHub did not answer, so nothing was pushed. Try again in a moment.',
};

async function approveProposal(proposal, { onShareAnswer }) {
  if (proposal.action === 'share-answer') {
    const outcome = await onShareAnswer();
    return outcome ?? { ok: false, line: 'There is no finished answer to share yet.' };
  }
  if (proposal.action === 'push-snippet') {
    const res = await connectCall('/connect/github/push', { method: 'POST', body: { ws: proposal.ws } });
    const summary = res.status === 200 || (res.status === 409 && res.body?.status === 'refused') ? pushSummary(res.body) : null;
    if (summary) return { ok: res.body?.status !== 'refused', line: summary.text, url: summary.url };
    const failure = serviceFailure(res.status, res.body) ?? 'unavailable';
    return { ok: false, line: PUSH_FAILURE[failure] ?? PUSH_FAILURE.unavailable };
  }
  if (proposal.action === 'generate-seo-report' || proposal.action === 'generate-paid-report') {
    const res = await connectCall('/connect/operator/schedule', {
      method: 'POST',
      body: {
        ws: proposal.ws,
        run_type: proposal.action === 'generate-paid-report' ? 'paid_weekly_report' : 'seo_weekly_report',
      },
    });
    if (res.status !== 200 || res.body?.error) {
      return { ok: false, line: res.body?.error ? String(res.body.error) : 'The connect service did not answer.' };
    }
    return {
      ok: true,
      line: res.body.attached ? 'Already queued today — the worker takes it on its next sweep.' : STARTED.report,
    };
  }
  const extra = proposal.seed ? { seed: proposal.seed } : {};
  const res = await seoAction(proposal.action, proposal.ws, extra);
  const failure = seoFailure(res.status, res.body);
  if (failure) return { ok: false, line: seoFailureLine(failure, res.body) };
  return { ok: true, line: STARTED.seo };
}

/** The verb on the button, per card. */
function verb(proposal, phase) {
  if (phase === 'failed') return 'Try again';
  if (proposal.action === 'share-answer') return 'Share';
  if (proposal.action === 'push-snippet') return 'Push';
  return 'Approve';
}

function ProposalCard({ proposal, onShareAnswer }) {
  const [state, setState] = React.useState({ phase: 'offered', line: null, url: null });
  // EXPIRED IS A RENDERED STATE (T4.4). The reasoning in the header stands —
  // the press is gone — but the card no longer silently ceases to exist.
  if (proposal.expired) {
    return (
      <Box sx={{ mt: 1, p: 1.5, borderRadius: 2, border: '1px dashed', borderColor: 'divider', color: 'text.disabled' }}>
        <Typography variant="body2">{proposal.title}</Typography>
        <Typography variant="caption">This offer expired with the turn. Ask again for a fresh one.</Typography>
      </Box>
    );
  }

  const approve = React.useCallback(async () => {
    setState({ phase: 'running', line: null, url: null });
    const outcome = await approveProposal(proposal, { onShareAnswer });
    setState({ phase: outcome.ok ? 'done' : 'failed', line: outcome.line, url: outcome.url ?? null });
  }, [onShareAnswer, proposal]);

  return (
    <Box sx={{ mt: 1.5, p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: '6px', bgcolor: 'background.paper' }}>
      <Stack direction="row" sx={{ alignItems: 'flex-start', gap: 2 }}>
        <Box sx={{ minWidth: 0, flexGrow: 1 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {proposal.title}
            {proposal.seed ? ` — “${proposal.seed}”` : ''}
            {proposal.name ? ` — “${proposal.name}”` : ''}
          </Typography>
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.25 }}>
            {proposal.line}
          </Typography>
          {/* THE DRAFT, VERBATIM. These rows are what Approve saves. */}
          {proposal.steps?.length ? (
            <Box sx={{ mt: 1, border: '1px solid', borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
              {proposal.steps.map((step, i) => (
                <Stack key={i} direction="row" sx={{ px: 1.25, py: 0.5, gap: 1.5, borderTop: i === 0 ? 'none' : '1px solid', borderColor: 'divider' }}>
                  <Typography variant="caption" sx={(t) => ({ fontFamily: t.typography.fontFamilyMono, color: 'text.secondary', minWidth: 88 })}>
                    {step.event}
                  </Typography>
                  <Typography variant="caption" sx={(t) => ({ fontFamily: t.typography.fontFamilyMono })}>
                    {step.path ?? 'any page'}
                  </Typography>
                </Stack>
              ))}
            </Box>
          ) : null}
          {state.line ? (
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.75 }}>
              {state.line}
              {state.url ? (
                <>
                  {' '}
                  <Typography component="a" href={state.url} target="_blank" rel="noreferrer" variant="caption" sx={{ color: 'primary.main' }}>
                    Open the pull request →
                  </Typography>
                </>
              ) : null}
            </Typography>
          ) : null}
        </Box>
        {state.phase === 'offered' || state.phase === 'failed' ? (
          <Button size="small" variant="outlined" startIcon={<PlayArrowRoundedIcon />} onClick={approve} sx={{ flexShrink: 0 }}>
            {verb(proposal, state.phase)}
          </Button>
        ) : (
          <Typography variant="caption" sx={{ color: 'text.secondary', flexShrink: 0, pt: 0.5 }}>
            {state.phase === 'running' ? 'Working…' : 'Done'}
          </Typography>
        )}
      </Stack>
    </Box>
  );
}

ProposalCard.propTypes = { onShareAnswer: PropTypes.func, proposal: PropTypes.object.isRequired };

export default function AskProposals({ proposals, onShareAnswer }) {
  if (!proposals?.length) return null;
  return (
    <Box>
      {proposals.map((proposal) => (
        <ProposalCard key={proposal.action} proposal={proposal} onShareAnswer={onShareAnswer} />
      ))}
    </Box>
  );
}

AskProposals.propTypes = { onShareAnswer: PropTypes.func, proposals: PropTypes.array };
