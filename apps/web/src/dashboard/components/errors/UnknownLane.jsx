import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ErrorsLane from './ErrorsLane';
import { titleIdOf } from './IssueList';
import {
  ANSWERS,
  ANSWER_LABELS,
  LANE_TITLES,
  NO_RIGHT_TO_ANSWER,
  UNKNOWN_QUESTION,
  UNKNOWN_WHY,
  answeredLine,
} from '../../internals/errorsCopy';
import { RIGHTS_UNKNOWN, TRY_AGAIN } from '../../internals/errorsList';

// The Can't see lane (CVL-388 S20; was the unknown lane, Task 18, spec §4.3): an error nothing could place, or one
// the browser sent with no stack, whatever a path or an estimate said (error-lane.ts). "We don't know" is a first-class answer: an error the rules
// could not place is asked about, never counted as yours, never in the badge, never a notification.
// The owner's three answers are the three buckets, sent to POST /connect/errors/answer (Task 8), which
// also scores the rule and model predictions against it (§4.6, Ruling R4). It never folds: it is a
// question about every error it holds, not a count.
//
// A seat without the Tasks right sees the question and a sentence, not buttons that would only fail
// (the same rule as Settings → Your devices). When the room could not check the seat's rights at all,
// it says so and offers to ask again (Errors list redesign, brief.json change 12) — never a question
// with no way to answer it. Each answer names the error it answers for (`aria-describedby` → the row's
// title), so "Platform" read aloud is never ambiguous.

export default function UnknownLane({
  issues, total, counts, statusCounts, done, mayAct, rightsKnown, rightsFailed, onAnswer, onRetryRights, more, renderCopy, refYear,
}) {
  const renderAction = (it) => {
    const answered = done[it.fingerprint];
    if (answered?.kind === 'answered') {
      return (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {answeredLine(answered.owner)}
        </Typography>
      );
    }
    if (!rightsKnown) {
      // Still asking: nothing yet. Asked and not answered: say so, and offer to ask again.
      if (!rightsFailed) return null;
      return (
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center', columnGap: 1, flexWrap: 'wrap' }}>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{RIGHTS_UNKNOWN}</Typography>
          {onRetryRights && (
            <Button size="small" onClick={onRetryRights} sx={{ minHeight: { xs: 40, sm: 0 } }}>{TRY_AGAIN}</Button>
          )}
        </Stack>
      );
    }
    if (!mayAct) return null;
    return (
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', rowGap: 1 }}>
        {ANSWERS.map((owner) => (
          <Button
            key={owner}
            size="small"
            variant="outlined"
            aria-describedby={titleIdOf(it.fingerprint)}
            onClick={() => onAnswer(it, owner)}
          >
            {ANSWER_LABELS[owner]}
          </Button>
        ))}
      </Stack>
    );
  };

  return (
    <ErrorsLane
      lane="cantSee"
      title={LANE_TITLES.cantSee}
      total={total}
      counts={counts}
      statusCounts={statusCounts}
      issues={issues}
      folds={false}
      more={more}
      refYear={refYear}
      renderAction={renderAction}
      renderCopy={renderCopy}
      intro={
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: '76ch' }}>
          {UNKNOWN_WHY}
          {mayAct ? ` ${UNKNOWN_QUESTION}` : ''}
          {!mayAct && rightsKnown ? ` ${NO_RIGHT_TO_ANSWER}` : ''}
        </Typography>
      }
    />
  );
}

UnknownLane.propTypes = {
  counts: PropTypes.object,
  done: PropTypes.object.isRequired,
  issues: PropTypes.array.isRequired,
  mayAct: PropTypes.bool,
  more: PropTypes.object,
  onAnswer: PropTypes.func.isRequired,
  onRetryRights: PropTypes.func,
  refYear: PropTypes.number,
  renderCopy: PropTypes.func,
  rightsFailed: PropTypes.bool,
  rightsKnown: PropTypes.bool,
  statusCounts: PropTypes.object,
  total: PropTypes.number,
};
