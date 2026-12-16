import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { groupNotes } from '../../internals/askHome';
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded';
import { ASK_PANE, EVIDENCE } from '../../../../../../packages/db/src/owner-words';

// WHAT ASK REMEMBERS (T4.3) — every note for this workspace, what kind of
// note it is, when it was kept, and whether the turn that proved it still
// exists. Present on the EMPTY front door too: what the assistant already
// knows is most useful before a question is asked, which is why this is not
// inside the rail (the rail is hidden until a thread exists).
//
// GROUPED BY KIND, because a decision the owner made is not the same thing as
// a measurement that was taken (story 6), and every row can be deleted
// (story 4) — and deleting it deletes it (story 5). A note whose proof has
// expired is marked stale rather than dropped (story 8).
//
// CONSENT, SAID ONCE AND PLAINLY (Decision B, resolved by the spec's own
// out-of-scope line): notes are used only to answer questions about this
// site. Nothing reads them across workspaces, and nothing trains on them.

const ORDER = ['finding', 'decision', 'preference', 'question'];
const HEADING = {
  finding: EVIDENCE.measured,
  decision: 'Decided',
  preference: 'Preferred',
  question: 'Still open',
};

/** "kept today", "kept 3 days ago" — the same words the reader gives the model. */
export function keptWords(createdAt, now = Date.now()) {
  const then = Date.parse(createdAt);
  if (!Number.isFinite(then)) return 'kept at an unknown time';
  const days = Math.max(0, Math.floor((now - then) / 86_400_000));
  if (days === 0) return 'kept today';
  if (days === 1) return 'kept yesterday';
  return `kept ${days} days ago`;
}

export default function AskMemory({ notes, failed, onForget, compact = false }) {
  if (failed) {
    return (
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', px: 1, py: 1 }}>
        What Ask remembers could not be read just now.
      </Typography>
    );
  }
  if (notes === null) return null;
  // D14 — TWO GROUPS, ONE PANEL. What the owner told Ask is an instruction and
  // reaches the model's brief; what Ask noted reaches a turn through
  // `cvl_recall` as it always did. Both are deletable, and the panel says
  // which is which, because "you told me this" and "I worked this out" are
  // different claims about the same site.
  const groups = groupNotes(notes);
  const kinds = ORDER.filter((k) => notes.some((n) => n.kind === k));
  return (
    <Box data-testid="ask-memory" sx={{ px: 1, py: 1, maxWidth: compact ? 360 : 560 }}>
      <Typography sx={{ fontSize: 13, fontWeight: 600, color: 'text.secondary', mb: 0.5 }}>
        {ASK_PANE.whatAskKnows}
      </Typography>
      {groups.owner.length > 0 ? (
        <Typography variant="caption" sx={{ color: 'text.disabled', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
          You told Ask
        </Typography>
      ) : null}
      {notes.length === 0 ? (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
          Nothing kept yet. When an answer establishes something that stays true — the tag is not
          installed, what the site sells — it is kept here, and you can delete any of it.
        </Typography>
      ) : (
        kinds.map((kind) => (
          <Box key={kind} sx={{ mt: 1 }}>
            <Typography variant="caption" sx={{ color: 'text.disabled', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
              {HEADING[kind]}
            </Typography>
            {notes
              .filter((n) => n.kind === kind)
              .map((n) => {
                const stale = Boolean(n.turn_stale || n.receipt_stale);
                return (
                  <Stack key={n.id} direction="row" sx={{ alignItems: 'flex-start', gap: 0.5, py: 0.25 }}>
                    <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                      <Typography sx={{ fontSize: 14, lineHeight: '20px' }}>{n.statement}</Typography>
                      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                        {keptWords(n.created_at)}
                        {stale ? ' · its proof has since expired' : ''}
                      </Typography>
                    </Box>
                    <Tooltip title="Delete this note — it will not come back">
                      <IconButton size="small" color="error" aria-label="Delete this note" onClick={() => onForget?.(n.id)}>
                        <DeleteOutlineRoundedIcon sx={{ fontSize: 16 }} />
                      </IconButton>
                    </Tooltip>
                  </Stack>
                );
              })}
          </Box>
        ))
      )}
      <Typography variant="caption" sx={{ color: 'text.disabled', display: 'block', mt: 1 }}>
        Used only to answer questions about this site. Never shared with another workspace, never
        used to train anything.
      </Typography>
    </Box>
  );
}

AskMemory.propTypes = {
  compact: PropTypes.bool,
  failed: PropTypes.bool,
  notes: PropTypes.arrayOf(
    PropTypes.shape({
      id: PropTypes.string,
      kind: PropTypes.string,
      statement: PropTypes.string,
      created_at: PropTypes.string,
      turn_stale: PropTypes.bool,
      receipt_stale: PropTypes.bool,
    }),
  ),
  onForget: PropTypes.func,
};
