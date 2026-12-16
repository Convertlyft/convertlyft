import PropTypes from 'prop-types';
import { GITHUB_CONNECTOR } from '../../../../../../packages/db/src/features';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CallMergeRoundedIcon from '@mui/icons-material/CallMergeRounded';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import FiberNewRoundedIcon from '@mui/icons-material/FiberNewRounded';
import HelpOutlineRoundedIcon from '@mui/icons-material/HelpOutlineRounded';
import HourglassEmptyRoundedIcon from '@mui/icons-material/HourglassEmptyRounded';
import HourglassTopRoundedIcon from '@mui/icons-material/HourglassTopRounded';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import LoopRoundedIcon from '@mui/icons-material/LoopRounded';
import ReplayRoundedIcon from '@mui/icons-material/ReplayRounded';
import TrendingUpRoundedIcon from '@mui/icons-material/TrendingUpRounded';
import VisibilityOffRoundedIcon from '@mui/icons-material/VisibilityOffRounded';
import { tinted } from '../../internals/severity';
import { NO_TITLE } from '../../internals/errorsCopy';
import { LIVE, SEPARATE, joinedLine, kindWord, openRef, pendingLine, statusOf, statusWithCount, verdictView } from '../../internals/errorsDetailCopy';
import { SET_ASIDE_NOTE, culpritLine } from '../../internals/errorsDetailWords';
import DoorsBar from './DoorsBar';
import FixProposal, { OpenOutcome } from './FixProposal';
import IssueChart from './IssueChart';
import IssueMenu from './IssueMenu';
import { CountsBlocks, WhoseBlock } from './IssueRail';
import IssueTimeline from './IssueTimeline';
import MainAction from './MainAction';
import StackView from './StackView';

// One error's page as it reads (Task 19; spec §9.2) — no hooks and no fetches: IssueDetail.jsx reads the
// payload, holds the writes and hands this the result, so every state the page can be in renders from
// props. GitHub's shape: the story down the middle — when it happens, where it breaks, how else to get it
// fixed, what happened to it — and the properties in a rail on the right, the three-dot menu at the top.
//
// ANSWER FIRST, ACT FIRST (error-detail redesign, brief.json change 1). The header says what broke, where
// (the culprit), its status, kind and ref, and holds the main action beside ⋯, so handing it over is one
// press on the first screen. The rail is three blocks — whose code (with the owner's correction), how
// often, seen — and on a phone it comes straight under the chips, the main action right after "Whose
// code", then the chart, the stack, the other doors and the timeline.
//
// A HELD WRITE SHOWS (fix round 1, promoted b): while its undo toast is open, the page says what is
// waiting and that it has not gone, and turns every other action off.

const STATUS_ICON = {
  escalating: TrendingUpRoundedIcon,
  regressed: ReplayRoundedIcon,
  new: FiberNewRoundedIcon,
  ongoing: LoopRoundedIcon,
  quiet: HourglassEmptyRoundedIcon,
  fix_claimed: HourglassTopRoundedIcon,
  went_quiet: CheckCircleRoundedIcon,
  stayed_fixed: CheckCircleRoundedIcon,
  ignored: VisibilityOffRoundedIcon,
  merged: CallMergeRoundedIcon,
};
const VERDICT_ICON = {
  stayed_fixed: CheckCircleRoundedIcon,
  quiet: HourglassEmptyRoundedIcon,
  cant_call: HelpOutlineRoundedIcon,
  seen_after_merge: HelpOutlineRoundedIcon,
  came_back: ReplayRoundedIcon,
};

/** Icon + word (+ count, for a status), in the severity's own colours: never the colour alone (§7.1). */
function StateChip({ attrs, keyName, word, severity, icons }) {
  const Icon = icons[keyName] ?? HelpOutlineRoundedIcon;
  // Wraps rather than clips: the count is in the chip (§7.1), so it is not what gives way.
  const wrap = { height: 'auto', py: 0.25, '& .MuiChip-label': { whiteSpace: 'normal' } };
  return <Chip size="small" {...attrs} icon={<Icon aria-hidden="true" />} label={word} sx={{ ...tinted(severity), ...wrap }} />;
}
StateChip.propTypes = {
  attrs: PropTypes.object.isRequired,
  icons: PropTypes.object.isRequired,
  keyName: PropTypes.string.isRequired,
  severity: PropTypes.string.isRequired,
  word: PropTypes.string.isRequired,
};

/** CVL-388 S20-3: "We joined N more reports of the same problem", each with Separate (the owner's undo). */
function JoinedLine({ joined, mayAct, busy, onSeparate, onNavigate }) {
  return (
    <Box data-joined sx={{ mt: 1.5 }}>
      <Typography variant="body2">{joinedLine(joined)}</Typography>
      <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.5, mt: 0.5 }}>
        {joined.map((j) => (
          <Stack key={j.fingerprint} direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
            {/* QA-069: each joined report opens its own page, so the owner sees what Separate would split off. */}
            <Button size="small" onClick={() => onNavigate('errors', { issue: j.fingerprint })} sx={{ minHeight: { xs: 44, sm: 0 } }}>
              {openRef(j.fingerprint)}
            </Button>
            {mayAct && (
              <Button size="small" disabled={busy} onClick={() => onSeparate(j)} aria-label={`${SEPARATE} ${j.ref}`} sx={{ minHeight: { xs: 44, sm: 0 } }}>
                {SEPARATE}
              </Button>
            )}
          </Stack>
        ))}
      </Stack>
    </Box>
  );
}
JoinedLine.propTypes = { busy: PropTypes.bool, joined: PropTypes.array.isRequired, mayAct: PropTypes.bool, onNavigate: PropTypes.func.isRequired, onSeparate: PropTypes.func.isRequired };

function VerdictLine({ view, mayAct, busy, onLive }) {
  return (
    <Box data-verdict={view.key} sx={{ my: 2 }}>
      <StateChip attrs={{ 'data-verdict-chip': view.key }} keyName={view.key} word={view.word} severity={view.severity} icons={VERDICT_ICON} />
      <Typography variant="body2" sx={{ mt: 0.75 }}>
        {view.sentence}
        {view.estimate && (
          <Typography component="span" variant="caption" sx={{ color: 'text.secondary', ml: 1 }}>
            {view.estimate}
          </Typography>
        )}
      </Typography>
      {view.offerLive && mayAct && (
        <Button size="small" variant="contained" sx={{ mt: 1 }} onClick={onLive} disabled={busy} data-live="verdict">
          {LIVE}
        </Button>
      )}
    </Box>
  );
}
VerdictLine.propTypes = { busy: PropTypes.bool, mayAct: PropTypes.bool, onLive: PropTypes.func.isRequired, view: PropTypes.object.isRequired };

const Section = ({ children }) => (
  <Card variant="outlined" sx={{ mb: 2 }}>
    <CardContent>{children}</CardContent>
  </Card>
);
Section.propTypes = { children: PropTypes.node };

// The rail's blocks: one outlined card at desktop width; on a phone, separate cards with the main action between.
// Width, style and colour are set apart: a `border` shorthand inside a breakpoint would reset the colour.
const railPart = {
  borderStyle: 'solid', borderColor: 'divider', borderWidth: { xs: '1px', md: 0 },
  borderRadius: { xs: 1, md: 0 }, bgcolor: { xs: 'background.paper', md: 'transparent' }, p: 2,
};

export default function IssueView({
  data, ws, mayAct, mayDraft, mayOpen = false, pending, draft, opening, nowMs = Date.now(),
  onAct, onCopy, onAnswer, onDraft, onOpen, onDismiss, onNavigate,
}) {
  const { issue } = data;
  const busy = Boolean(pending);
  const verdict = verdictView(data);
  // QA-068: a fix still on the clock reads as the verdict says (Watching), never "Fixed" beside it.
  const watching = verdict?.key === 'quiet' || verdict?.key === 'cant_call';
  const status = watching ? { ...statusOf(issue), word: verdict.word, severity: 'info' } : statusOf(issue);
  const statusLabel = statusWithCount(status.word, issue.kind, data.counts.value);
  const culprit = culpritLine(issue, data.latestEvent);
  const action = (props) => (
    <MainAction detail={data} mayAct={mayAct} busy={busy} onCopy={onCopy} onBringBack={(owner) => onAct('bring_back', owner)} {...props} />
  );
  return (
    <>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
        <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
          <Typography component="h2" variant="h6" sx={{ overflowWrap: 'anywhere' }}>
            {issue.title || NO_TITLE}
          </Typography>
          {culprit && (
            <Typography variant="caption" data-culprit sx={{ display: 'block', color: 'text.secondary', fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
              {culprit}
            </Typography>
          )}
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mt: 0.75 }}>
            <StateChip attrs={{ 'data-status-head': status.key, 'data-status': status.key }} keyName={status.key} word={statusLabel} severity={status.severity} icons={STATUS_ICON} />
            <Chip size="small" variant="outlined" label={kindWord(issue.kind)} />
            <Typography variant="caption" sx={{ fontFamily: 'monospace', color: 'text.secondary' }}>{issue.ref}</Typography>
            {issue.mergedInto && (
              <Button size="small" onClick={() => onNavigate('errors', { issue: issue.mergedInto })}>
                {openRef(issue.mergedInto)}
              </Button>
            )}
          </Stack>
        </Box>
        <Box sx={{ display: { xs: 'none', md: 'flex' }, flex: 'none' }}>{action({ doorAttrs: true })}</Box>
        {mayAct && <IssueMenu detail={data} ws={ws} onAct={onAct} disabled={busy} />}
      </Stack>
      {pending && (
        <Stack direction="row" spacing={1} data-pending={pending.kind} role="status" sx={{ alignItems: 'center', mt: 1.5 }}>
          <HourglassTopRoundedIcon fontSize="small" aria-hidden="true" sx={{ color: 'text.secondary' }} />
          <Typography variant="body2">{pendingLine(pending.word)}</Typography>
        </Stack>
      )}
      {verdict && <VerdictLine view={verdict} mayAct={mayAct} busy={busy} onLive={() => onAct('live')} />}
      {issue.joined?.length > 0 && <JoinedLine joined={issue.joined} mayAct={mayAct} busy={busy} onSeparate={(j) => onAct('separate', j)} onNavigate={onNavigate} />}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) 300px' }, gap: 2, mt: 2, alignItems: 'start' }}>
        <Box
          component="aside"
          sx={{
            order: { xs: 1, md: 2 }, minWidth: 0, position: { md: 'sticky' }, top: { md: 16 },
            borderStyle: 'solid', borderColor: 'divider', borderWidth: { xs: 0, md: '1px' }, borderRadius: { md: 1 }, bgcolor: { md: 'background.paper' },
          }}
        >
          <Box sx={railPart}>
            <WhoseBlock detail={data} mayAct={mayAct} busy={busy} onAnswer={onAnswer} />
          </Box>
          <Box sx={{ display: { xs: 'block', md: 'none' }, my: 2 }}>{action({ fullWidth: true })}</Box>
          {/* A card of its own on a phone; at desktop width, the line under "Whose code". */}
          <Box sx={{ ...railPart, borderWidth: { xs: '1px', md: '1px 0 0 0' } }}>
            <CountsBlocks detail={data} nowMs={nowMs} />
          </Box>
        </Box>
        <Box sx={{ order: { xs: 2, md: 1 }, minWidth: 0 }}>
          {issue.setAside && (
            <Stack direction="row" spacing={1} data-note="set-aside" sx={{ alignItems: 'flex-start', mb: 2, p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
              <InfoOutlinedIcon fontSize="small" aria-hidden="true" sx={{ color: 'text.secondary', mt: 0.25 }} />
              <Typography variant="body2">{SET_ASIDE_NOTE}</Typography>
            </Stack>
          )}
          <Section>
            <IssueChart issue={issue} counts={data.counts} changeMarkers={data.changeMarkers} />
          </Section>
          <Section>
            <StackView kind={issue.kind} latestEvent={data.latestEvent} />
          </Section>
          {!issue.setAside && (data.doors ?? []).some((d) => d.door === 'copy') && (
            <Section>
              <DoorsBar detail={data} mayAct={mayAct} mayDraft={mayDraft} busy={busy} draft={draft} draftBlocked={Boolean(opening?.url)} onDraft={onDraft} />
              {GITHUB_CONNECTOR && data.fixProposal && (
                <FixProposal proposal={data.fixProposal} mayOpen={mayOpen} busy={busy} opening={opening} onOpen={onOpen} onDismiss={onDismiss} />
              )}
              <OpenOutcome outcome={opening} />
            </Section>
          )}
          <Section>
            <IssueTimeline activity={data.activity} issue={data.issue} timezone={data.counts?.timezone} />
          </Section>
        </Box>
      </Box>
    </>
  );
}

IssueView.propTypes = {
  data: PropTypes.object.isRequired,
  draft: PropTypes.object,
  mayAct: PropTypes.bool,
  mayDraft: PropTypes.bool,
  mayOpen: PropTypes.bool,
  nowMs: PropTypes.number,
  onAct: PropTypes.func.isRequired,
  onAnswer: PropTypes.func.isRequired,
  onCopy: PropTypes.func.isRequired,
  onDismiss: PropTypes.func.isRequired,
  onDraft: PropTypes.func,
  onNavigate: PropTypes.func.isRequired,
  onOpen: PropTypes.func.isRequired,
  opening: PropTypes.object,
  pending: PropTypes.object,
  ws: PropTypes.string.isRequired,
};
