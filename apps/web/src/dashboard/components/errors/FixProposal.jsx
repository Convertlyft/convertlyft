import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { failureOf } from '../../internals/errorsCopy';
import {
  ALREADY_OPEN_PR,
  DISMISS,
  DISMISSED,
  NOT_OPENED,
  OPENED,
  OPENING,
  OPEN_AS_PR,
  OPEN_NO_RIGHT,
  PROPOSAL_NOTE,
  PROPOSAL_TITLE,
  SEE_PR,
  proposalSummary,
} from '../../internals/errorsDetailCopy';

// The drafted fix waiting for the owner (Task 19 fix round 1, ruling a; spec §11 door 3). "Draft a fix"
// (Task 16) queues a proposal; the payload carries it (`fixProposal`, packages/db/src/error-detail.ts), so
// it survives a reload and the draft door stays hidden while it waits. The owner reads the change here —
// the diff as text, never applied in the browser — and then opens it as a draft pull request through the
// queue's own approve route (apps/connect-server/lib/fix-routes.ts), or dismisses it to draft another.
// Both need `repo_write`; a seat without it reads the change and is told who can open it.
//
// WHAT CAME BACK is the route's own answer: the pull request's address (drawn as a link only when it is
// https), "already open", or the repository lane's sentence for a refusal (Task 16's "A draft for this
// error already exists at …"), and a 409's "not where it was" passes through.

const APPROVE_PATH = '/connect/fixes/approve';
const DISMISS_PATH = '/connect/fixes/dismiss';
const httpsOnly = (url) => (typeof url === 'string' && /^https:\/\//i.test(url) ? url : null);
const asSentence = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** A refusal's words: the route's own sentence where it wrote one for a person, else the room's. */
function refusalOf(res) {
  if (res?.status === 403) return OPEN_NO_RIGHT;
  if (res?.status && res.status !== 401 && typeof res.body?.error === 'string') return res.body.error;
  return failureOf(res);
}

/** What POST /connect/fixes/approve answered, in words: `{ said, url }` or `{ failed }`. */
export function approveOutcome(res) {
  if (res?.status !== 200) return { failed: refusalOf(res) };
  const repo = res.body?.repo;
  if (repo && !repo.refused && (repo.opened || repo.url)) return { said: repo.opened ? OPENED : ALREADY_OPEN_PR, url: httpsOnly(repo.url) };
  if (repo?.refused && typeof repo.reason === 'string' && repo.reason.trim() !== '') return { failed: asSentence(repo.reason.trim()) };
  return { failed: NOT_OPENED };
}

export async function openFixProposal(ws, proposal, call = connectCall) {
  return approveOutcome(await call(APPROVE_PATH, { method: 'POST', body: { ws, proposal } }));
}

export async function dismissFixProposal(ws, proposal, call = connectCall) {
  const res = await call(DISMISS_PATH, { method: 'POST', body: { ws, proposal } });
  return res?.status === 200 ? { said: DISMISSED } : { failed: refusalOf(res) };
}

/** What the last press answered — kept after the payload has moved on, so the link stays on the page. */
export function OpenOutcome({ outcome }) {
  if (!outcome?.said && !outcome?.failed) return null;
  return (
    <Box role="status" sx={{ mt: 1 }}>
      <Typography variant="body2" sx={{ fontWeight: outcome.said ? 600 : 400 }}>
        {outcome.said ?? outcome.failed}
      </Typography>
      {outcome.url && (
        <Link href={outcome.url} target="_blank" rel="noopener noreferrer" variant="body2">
          {SEE_PR}
        </Link>
      )}
    </Box>
  );
}
OpenOutcome.propTypes = { outcome: PropTypes.object };

export default function FixProposal({ proposal, mayOpen, busy, opening, onOpen, onDismiss }) {
  const summary = proposalSummary(proposal.files, proposal.changedLines) ?? proposal.title;
  return (
    <Box component="section" data-section="fix-proposal" sx={{ borderTop: '1px dashed', borderColor: 'divider', pt: 1.5, mt: 1.5 }}>
      <Typography component="h4" variant="subtitle2">{PROPOSAL_TITLE}</Typography>
      <Typography variant="body2" sx={{ mb: 1, overflowWrap: 'anywhere' }}>{summary}</Typography>
      <Box component="pre" tabIndex={0} sx={{ m: 0, p: 1.5, maxHeight: 360, overflow: 'auto', fontFamily: 'monospace', fontSize: 12, bgcolor: 'action.hover', borderRadius: 1 }}>
        {proposal.diff}
      </Box>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5, mb: 1 }}>{PROPOSAL_NOTE}</Typography>
      {mayOpen ? (
        <Stack direction="row" spacing={1}>
          <Button variant="contained" size="small" onClick={onOpen} disabled={busy || Boolean(opening?.busy)}>
            {opening?.busy ? OPENING : OPEN_AS_PR}
          </Button>
          <Button color="inherit" size="small" onClick={onDismiss} disabled={busy || Boolean(opening?.busy)}>{DISMISS}</Button>
        </Stack>
      ) : (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{OPEN_NO_RIGHT}</Typography>
      )}
    </Box>
  );
}

FixProposal.propTypes = {
  busy: PropTypes.bool,
  mayOpen: PropTypes.bool,
  onDismiss: PropTypes.func.isRequired,
  onOpen: PropTypes.func.isRequired,
  opening: PropTypes.object,
  proposal: PropTypes.shape({
    changedLines: PropTypes.number,
    diff: PropTypes.string,
    files: PropTypes.array,
    id: PropTypes.string.isRequired,
    title: PropTypes.string,
  }).isRequired,
};
