import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { STAGES, segmentOf } from '../../../../../seo-brief-stages.mjs';
import { SEO_BRIEFS as BW } from '../../../../../../../packages/db/src/owner-words';

const fill = (t, vars) => Object.entries(vars).reduce((x, [k, v]) => x.replace(`{${k}}`, String(v)), t);
const SEGMENT = [BW.stageToReview, BW.stageWritingNow, BW.stageReadyToPublish, BW.stageLive, BW.stageWorked];
const VERDICT = { worked: BW.stageWorked, got_worse: BW.stageGotWorse, no_clear_change: BW.stageNoClearChange };

/** The words for an item's stage: "Writing · step 2 of 3" while its brief is made, "Ready to publish · 2 facts needed". */
export function stageWords(it) {
  if (it.stage === 'writing' && it.step) return fill(BW.writingStep, { n: it.step });
  if (it.stage === 'ready_to_publish' && it.factsNeeded) return `${BW.stageReadyToPublish} · ${it.factsNeeded === 1 ? BW.factNeeded : fill(BW.factsNeeded, { n: it.factsNeeded })}`;
  if (it.stage === 'live' && it.worked?.state === 'measuring') return `${BW.stageLive} · ${fill(BW.measuringLeft, { n: it.worked.daysLeft })}`;
  return VERDICT[it.stage] ?? SEGMENT[segmentOf(it.stage)] ?? '';
}

/**
 * CVL-482 3.4 (owner Q10): a row's 5-segment stage bar — To review → Writing → Ready to publish → Live → Worked (the
 * last names the verdict). Done segments filled, the current one in the accent; under it on a computer every
 * segment's name, on a phone only the current one (5 names never fit 390 px without cutting one off).
 */
export default function BriefStageBar({ item }) {
  const at = segmentOf(item.stage);
  const tone = item.stage === 'got_worse' ? 'warning.main' : 'primary.main';
  const names = SEGMENT.map((n, i) => (i === 4 && VERDICT[item.stage] ? VERDICT[item.stage] : n));
  return (
    <Box data-stage-bar={item.stage} role="group" aria-label={`Stage: ${stageWords(item)}`} sx={{ mt: 1, minWidth: 0 }}>
      <Box aria-hidden="true" sx={{ display: 'grid', gridTemplateColumns: `repeat(${STAGES.length}, minmax(0, 1fr))`, gap: 0.5 }}>
        {STAGES.map((s, i) => <Box key={s} sx={{ height: 6, borderRadius: 3, bgcolor: i < at ? 'success.main' : i === at ? tone : 'action.hover' }} />)}
      </Box>
      <Box aria-hidden="true" sx={{ display: { xs: 'none', md: 'grid' }, gridTemplateColumns: `repeat(${STAGES.length}, minmax(0, 1fr))`, gap: 0.5, mt: 0.5 }}>
        {names.map((n, i) => (
          <Typography key={STAGES[i]} variant="caption" sx={{ minWidth: 0, overflowWrap: 'anywhere', lineHeight: 1.3, color: i === at ? 'text.primary' : 'text.secondary', fontWeight: i === at ? 600 : 400 }}>
            {i === at ? stageWords(item) : n}
          </Typography>
        ))}
      </Box>
      <Typography variant="caption" aria-hidden="true" sx={{ display: { xs: 'block', md: 'none' }, mt: 0.5, fontWeight: 600, overflowWrap: 'anywhere' }}>{stageWords(item)}</Typography>
    </Box>
  );
}
BriefStageBar.propTypes = { item: PropTypes.object.isRequired };
