import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import { ANSWERS, ANSWER_LABELS, HOW_SURE, HOW_SURE_TITLE, LANES, UNKNOWN_QUESTION, countLine } from '../../internals/errorsCopy';
import { MEASURED, OWNER_SOURCE, OWNER_WORD, REASON_WORDS } from '../../internals/errorsDetailCopy';
import {
  HOW_OFTEN,
  ESTIMATE_WHY,
  SEEN,
  SEEN_NOTE,
  WHOSE_ASK,
  countsWindow,
  ownerCorrection,
  shownOwner,
  reachLine,
  seenLines,
  stackPointsAt,
  whoseHeading,
} from '../../internals/errorsDetailWords';

// One error's properties rail, cut to three blocks (error-detail redesign, brief.json change 1; spec §9.2):
// whose code it is — and the owner's correction, right where we say it (change 3) — then how often, in the
// kind's own unit over the room's window in the workspace's days (change 2), then when it was seen, in the
// workspace's zone. Status, kind and ref moved to the header; visits and people are one line.

const label = { color: 'text.secondary', display: 'block', mb: 0.5 };

/** The answers to "whose code is it", the current one ticked; pressing it confirms it. */
function Answers({ current, busy, onAnswer, question }) {
  return (
    <Box sx={{ mt: 1 }}>
      <Typography variant="caption" sx={label}>{question}</Typography>
      <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1 }}>
        {ANSWERS.map((owner) => (
          <Button
            key={owner}
            size="small"
            variant="outlined"
            disabled={busy}
            aria-pressed={owner === current}
            startIcon={owner === current ? <CheckRoundedIcon /> : null}
            onClick={() => onAnswer(owner)}
            data-answer={owner}
          >
            {question === UNKNOWN_QUESTION ? ANSWER_LABELS[owner] : LANES[owner]}
          </Button>
        ))}
      </Stack>
    </Box>
  );
}
Answers.propTypes = { busy: PropTypes.bool, current: PropTypes.string, onAnswer: PropTypes.func.isRequired, question: PropTypes.string.isRequired };

/** Whose code: the word, who placed it, why — and the owner's correction (§4.4, §4.6, §4.3). */
export function WhoseBlock({ detail, mayAct, busy, onAnswer }) {
  const { issue, latestEvent } = detail;
  const corr = ownerCorrection(issue);
  const [open, setOpen] = React.useState(Boolean(corr?.open));
  const server = issue.ownerReason === 'site_5xx';
  const top = latestEvent?.frames?.[0];
  const file = top?.orig?.source ?? top?.file ?? null;
  // The model's placement always says it is an estimate that can be wrong — set aside or not (§4.4).
  const owner = shownOwner(issue);
  // Not believed (no stack, no answer): no "placed by our rules" and no rule's reason under "We don't know yet".
  const guess = owner === 'unknown' && issue.owner !== 'unknown';
  const why = guess ? null : issue.ownerSource === 'estimate' ? ESTIMATE_WHY : REASON_WORDS[issue.ownerReason];
  return (
    <Box data-rail="whose">
      <Typography variant="caption" sx={label}>{whoseHeading(issue)}</Typography>
      <Stack direction="row" useFlexGap sx={{ alignItems: 'baseline', columnGap: 1, flexWrap: 'wrap' }}>
        <Typography variant="subtitle1" component="p" sx={{ fontWeight: 700 }}>
          {server ? 'Your server' : (OWNER_WORD[owner] ?? owner)}
        </Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>{guess ? '' : (OWNER_SOURCE[issue.ownerSource] ?? '')}</Typography>
      </Stack>
      {why && <Typography variant="body2" sx={{ mt: 0.5 }}>{why}</Typography>}
      {HOW_SURE[issue.howSure] && (
        <Typography variant="body2" data-how-sure={issue.howSure} sx={{ mt: 0.5 }}>
          <Box component="span" sx={{ color: 'text.secondary' }}>{HOW_SURE_TITLE}: </Box>{HOW_SURE[issue.howSure]}
        </Typography>
      )}
      {corr && mayAct && !open && corr.link && (
        <Button size="small" onClick={() => setOpen(true)} sx={{ mt: 0.5, ml: -1, minHeight: { xs: 40, md: 0 } }} aria-expanded={false}>
          {corr.link}
        </Button>
      )}
      {corr && mayAct && open && (
        <>
          <Answers current={corr.current === undefined ? issue.owner : corr.current} busy={busy} onAnswer={onAnswer} question={corr.question ?? WHOSE_ASK} />
          {file && issue.kind === 'exception' && (
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.75, overflowWrap: 'anywhere' }}>
              {stackPointsAt(file)}
            </Typography>
          )}
        </>
      )}
    </Box>
  );
}
WhoseBlock.propTypes = { busy: PropTypes.bool, detail: PropTypes.object.isRequired, mayAct: PropTypes.bool, onAnswer: PropTypes.func.isRequired };

/** How often (the count in its unit, then visits and people, then the window) and Seen. */
export function CountsBlocks({ detail, nowMs }) {
  const { issue, counts, latestEvent } = detail;
  const seen = seenLines(issue, latestEvent, counts?.timezone, nowMs);
  return (
    <>
      <Box data-rail="how-often">
        <Typography variant="caption" sx={label}>{HOW_OFTEN}</Typography>
        <Typography variant="body1" sx={{ fontWeight: 600 }}>{countLine(issue.kind, counts.value)}</Typography>
        <Typography variant="body2">{reachLine(counts)}</Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
          {countsWindow(counts)} · {MEASURED}
        </Typography>
      </Box>
      <Box data-rail="seen" sx={{ borderTop: '1px solid', borderColor: 'divider', mt: 1.5, pt: 1.5 }}>
        <Typography variant="caption" sx={label}>{SEEN}</Typography>
        {seen.quiet && <Typography variant="body2" sx={{ fontWeight: 600 }}>{seen.quiet}</Typography>}
        <Typography variant="body2">{seen.last}</Typography>
        {seen.first && <Typography variant="body2">{seen.first}</Typography>}
        {seen.latest && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{seen.latest}</Typography>}
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>{SEEN_NOTE(counts?.timezone)}</Typography>
      </Box>
    </>
  );
}
CountsBlocks.propTypes = { detail: PropTypes.object.isRequired, nowMs: PropTypes.number.isRequired };
