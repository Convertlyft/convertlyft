import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import ListSubheader from '@mui/material/ListSubheader';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import ArrowDownwardRoundedIcon from '@mui/icons-material/ArrowDownwardRounded';
import ArrowUpwardRoundedIcon from '@mui/icons-material/ArrowUpwardRounded';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import { SEVERITIES } from '../internals/severity';
import { MAX_FUNNEL_NAME, MAX_FUNNEL_STEPS } from '../internals/funnelLimits';
import { FUNNEL_WORDS } from '../../../../../packages/db/src/owner-words';
import { CONTACT_METHOD_OPTIONS, pickerGroups, stepName } from '../internals/eventNames';
import { FIRST_FUNNEL_INTRO, SUGGESTION_CAVEAT, isSuggested, noSuggestionLine, saveLabel, suggestionCounts, workedOutLine } from '../internals/funnelStore';
import {
  DIRTY_LINE, KEEP_CAPTION, NOT_COUNTED_ACTION, NOT_COUNTED_WHY, PAGES_LABEL, notCountedText, pagesLabel, pagesWaiting, savedStepNames,
  stepNames, tabLabel,
} from '../internals/funnelPage';

// Naming, editing and keeping funnels (Funnels redesign, app audit 2026-09-30).
// Controlled throughout — every piece of state lives in FunnelsGrid, so this
// file is layout and words only, and the parent decides the order.
//
// THE EDITOR FOLDS AWAY. It took about 300px on every visit for something an
// owner changes rarely; it now opens behind "Edit steps", inside the funnel
// card between the steps line and the answer. Each step's picker is titled
// "What they did", grouped, in words with the key beside it, and never offers
// bot reports, speed readings or errors (internals/eventNames). Reordering is
// buttons plus Alt and an arrow key, which keeps every step's id.

const MONO = { fontFamily: 'monospace', fontSize: '0.85em' };

/** The steps in words, an unnamed key in mono: "Viewed any page → Added to cart". */
export function StepWords({ rows, names }) {
  const list = names ?? stepNames(rows ?? []);
  return (
    <Typography variant="body2" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
      {list.map((n, i) => (
        <React.Fragment key={`${n.key}-${i}`}>
          {i > 0 && ' → '}
          {n.known ? (
            <Box component="span" title={n.key}>{n.text}</Box>
          ) : (
            <Box component="span" title={n.key}>
              <Box component="span" sx={MONO}>{n.key}</Box>
              {n.text.slice(n.key.length)}
            </Box>
          )}
        </React.Fragment>
      ))}
    </Typography>
  );
}
StepWords.propTypes = { names: PropTypes.array, rows: PropTypes.array };

/** PT14: each step's own measured sessions, or nothing when a count is missing.
 *  PT17: a suggestion built from the site's pages has no count at all; it waits for visits. */
function SuggestionCounts({ suggestion, view }) {
  if (suggestion?.builtFrom === 'pages') {
    return (
      <Typography variant="caption" sx={{ display: 'block', color: 'text.primary', mt: 1 }}>
        {pagesWaiting(view)}
      </Typography>
    );
  }
  const line = suggestionCounts(suggestion);
  if (!line) return null;
  return (
    <Typography variant="caption" sx={{ display: 'block', color: 'text.primary', mt: 1 }}>
      {line}
    </Typography>
  );
}
SuggestionCounts.propTypes = { suggestion: PropTypes.object, view: PropTypes.object };

/** The suggestion's name, its evidence chip and, when built from pages, the label saying so.
 *  Built from pages = estimated (GLOBAL-CONSTRAINTS: modelled is shown as "estimated"). */
function SuggestionHead({ suggestion, view }) {
  const cold = suggestion?.builtFrom === 'pages';
  return (
    <>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{tabLabel(suggestion)}</Typography>
        <Chip size="small" variant="outlined" label={cold ? 'estimated' : 'modelled'} sx={{ height: 20 }} />
      </Stack>
      {cold && (
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', fontWeight: 600 }}>{pagesLabel(view) ?? PAGES_LABEL}</Typography>
      )}
    </>
  );
}
SuggestionHead.propTypes = { suggestion: PropTypes.object, view: PropTypes.object };

/** "N pages not counted — sort them →": the Needs-you pages a suggestion from pages could not
 *  use, and the way to the lane where they are sorted. Nothing at zero. */
export function NotCountedLine({ count, onSort, variant = 'body2' }) {
  const line = notCountedText(count);
  if (!line) return null;
  return (
    <Typography variant={variant} sx={{ display: 'block', color: 'text.secondary' }}>
      {line}
      {' — '}
      {onSort ? (
        <Link component="button" type="button" variant={variant} onClick={onSort} sx={{ verticalAlign: 'baseline' }}>
          {NOT_COUNTED_ACTION}
        </Link>
      ) : (
        NOT_COUNTED_WHY
      )}
    </Typography>
  );
}
NotCountedLine.propTypes = { count: PropTypes.number, onSort: PropTypes.func, variant: PropTypes.string };

/** The start-here card: what a funnel is, the suggestion we can defend or why
 *  there is none, then the editor already open (children). */
export function FirstFunnel({ view, onKeep, onSort, busy, children }) {
  const suggestion = view?.state === 'ready' ? view.funnels?.[0] : null;
  const why = suggestion ? null : noSuggestionLine(view);
  return (
    <Card variant="outlined" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600, mb: 1 }}>
        Make your first funnel
      </Typography>
      <Typography variant="body2" sx={{ mb: 1.5 }}>{FIRST_FUNNEL_INTRO}</Typography>
      {suggestion && (
        <Box sx={{ p: 1.5, borderRadius: 1.5, bgcolor: 'background.inset', mb: 2 }}>
          <Box sx={{ mb: 0.5 }}>
            <SuggestionHead suggestion={suggestion} view={view} />
          </Box>
          <StepWords names={savedStepNames(suggestion)} />
          <SuggestionCounts suggestion={suggestion} view={view} />
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}>{suggestion.basis}</Typography>
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 1.5 }}>{SUGGESTION_CAVEAT}{workedOutLine(view) ? ` ${workedOutLine(view)}` : ''}</Typography>
          {view?.notCounted > 0 && (
            <Box sx={{ mt: -1, mb: 1.5 }}>
              <NotCountedLine count={view.notCounted} onSort={onSort} variant="caption" />
            </Box>
          )}
          <Button size="small" variant="contained" disabled={busy} onClick={() => onKeep(suggestion)}>
            Start with this one
          </Button>
        </Box>
      )}
      {why && <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>{why}</Typography>}
      {!suggestion && view?.notCounted > 0 && (
        <Box sx={{ mt: -1, mb: 2 }}>
          <NotCountedLine count={view.notCounted} onSort={onSort} />
        </Box>
      )}
      <Stack spacing={2}>{children}</Stack>
    </Card>
  );
}
FirstFunnel.propTypes = {
  busy: PropTypes.bool, children: PropTypes.node, onKeep: PropTypes.func, onSort: PropTypes.func, view: PropTypes.object,
};

/** Suggestions not already saved, only when there is one to add. */
export function Suggestions({ view, onKeep, onSort, busy }) {
  if (view?.state !== 'ready' || !(view.funnels?.length > 0)) return null;
  return (
    <Card variant="outlined" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 600 }}>Funnels we would suggest</Typography>
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 1.5 }}>{SUGGESTION_CAVEAT}{workedOutLine(view) ? ` ${workedOutLine(view)}` : ''}</Typography>
      <Stack spacing={1.5}>
        {view.funnels.map((s) => (
          <Stack key={s.name} direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ justifyContent: 'space-between', alignItems: { sm: 'center' } }}>
            <Box sx={{ minWidth: 0 }}>
              <SuggestionHead suggestion={s} view={view} />
              <StepWords names={savedStepNames(s)} />
              <SuggestionCounts suggestion={s} view={view} />
              <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>{s.basis}</Typography>
            </Box>
            <Button size="small" variant="outlined" disabled={busy} onClick={() => onKeep(s)} sx={{ alignSelf: { xs: 'flex-start', sm: 'center' }, flexShrink: 0 }}>
              Add to my funnels
            </Button>
          </Stack>
        ))}
      </Stack>
      {view.notCounted > 0 && (
        <Box sx={{ mt: 1.5 }}>
          <NotCountedLine count={view.notCounted} onSort={onSort} />
        </Box>
      )}
    </Card>
  );
}
Suggestions.propTypes = { busy: PropTypes.bool, onKeep: PropTypes.func, onSort: PropTypes.func, view: PropTypes.object };

/** One step's row: the picker, how they got in touch (a contact step only),
 *  the page filter, and up / down / remove. */
function StepRow({ s, i, count, keys, sent, firstEmpty, onStepChange, onMoveStep, onRemoveStep }) {
  const groups = pickerGroups(keys, s.event ? [s.event] : []);
  const never = Array.isArray(sent) && s.event && !sent.includes(s.event);
  return (
    <Box
      component="li"
      onKeyDown={(e) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        onMoveStep(i, e.key === 'ArrowUp' ? i - 1 : i + 1);
      }}
      sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.25, alignItems: 'flex-start' }}
    >
      <Box component="span" sx={{ width: 24, height: 24, mt: 1, borderRadius: '50%', border: 1, borderColor: 'divider', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: 'text.secondary', flexShrink: 0 }}>
        {i + 1}
      </Box>
      <Box sx={{ flex: { xs: '1 1 calc(100% - 40px)', md: '0 0 280px' }, minWidth: 0 }}>
        <TextField
          select
          fullWidth
          size="small"
          label="What they did"
          value={s.event}
          // A method only means something on a contact step: changing the
          // event away from one drops it rather than saving a filter nobody sees.
          onChange={(e) => onStepChange(i, e.target.value === 'contact_click' ? { event: e.target.value } : { event: e.target.value, method: null })}
          slotProps={{
            inputLabel: { shrink: true },
            select: {
              displayEmpty: true,
              renderValue: (v) => (v ? stepName({ event: v, path: s.path }).text : <Box component="span" sx={{ color: 'text.secondary' }}>Pick what people did</Box>),
            },
          }}
        >
          {groups.flatMap((g) => [
            <ListSubheader key={`h-${g.group}`} sx={{ lineHeight: '32px' }}>{g.label}</ListSubheader>,
            ...g.options.map((o) => (
              <MenuItem key={o.key} value={o.key} sx={{ gap: 1 }}>
                <Box component="span" sx={o.known ? undefined : MONO}>{o.name}</Box>
                {o.known && <Box component="span" sx={{ ...MONO, color: 'text.secondary' }}>· {o.key}</Box>}
              </MenuItem>
            )),
          ])}
        </TextField>
        {s.event && (
          <Typography variant="caption" sx={{ display: 'block', color: never ? SEVERITIES.broken.ink : 'text.secondary', mt: 0.5, ...MONO }}>
            {s.event}{never ? ' · never sent' : ''}
          </Typography>
        )}
      </Box>
      {s.event === 'contact_click' && (
        <TextField
          select
          size="small"
          label="How they got in touch"
          // MUI's select needs a string value; '' stands for "any way" (null).
          value={s.method ?? ''}
          onChange={(e) => onStepChange(i, { method: e.target.value || null })}
          slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}
          sx={{ flex: { xs: '1 1 100%', md: '0 0 200px' }, ml: { xs: 4.25, md: 0 } }}
        >
          {CONTACT_METHOD_OPTIONS.map((o) => (
            <MenuItem key={o.value ?? 'any'} value={o.value ?? ''}>{o.label}</MenuItem>
          ))}
        </TextField>
      )}
      {/* CVL-821 (owner, 7 Nov): a page filter matches "address contains" (every funnel saved before) or a section:
          the page and the pages under it, as a suggested step does. */}
      <TextField
        select
        size="small"
        label={FUNNEL_WORDS.stepPages}
        value={s.match === 'section' ? 'section' : 'contains'}
        onChange={(e) => onStepChange(i, { match: e.target.value === 'section' ? 'section' : undefined })}
        slotProps={{ inputLabel: { shrink: true } }}
        sx={{ flex: { xs: '1 1 100%', md: '0 0 200px' }, ml: { xs: 4.25, md: 0 } }}
      >
        <MenuItem value="contains">{FUNNEL_WORDS.matchContains}</MenuItem>
        <MenuItem value="section">{FUNNEL_WORDS.matchSection}</MenuItem>
      </TextField>
      <TextField
        size="small"
        label={s.match === 'section' ? FUNNEL_WORDS.sectionAddress : 'Only on pages whose address contains (optional)'}
        placeholder={firstEmpty ? 'For example /products' : undefined}
        value={s.path}
        onChange={(e) => onStepChange(i, { path: e.target.value })}
        slotProps={{ inputLabel: { shrink: true } }}
        sx={{ flex: { xs: '1 1 100%', md: '0 0 320px' }, ml: { xs: 4.25, md: 0 } }}
      />
      <Stack direction="row" spacing={0.5} sx={{ ml: { xs: 4, md: 0 } }}>
        <Tooltip title="Move this step up (Alt+Up)">
          <span>
            <IconButton aria-label="Move step up" disabled={i === 0} onClick={() => onMoveStep(i, i - 1)}>
              <ArrowUpwardRoundedIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title="Move this step down (Alt+Down)">
          <span>
            <IconButton aria-label="Move step down" disabled={i === count - 1} onClick={() => onMoveStep(i, i + 1)}>
              <ArrowDownwardRoundedIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title="Remove this step">
          <span>
            <IconButton color="error" aria-label="Remove step" disabled={count <= 1} onClick={() => onRemoveStep(i)}>
              <CloseRoundedIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
      </Stack>
    </Box>
  );
}
StepRow.propTypes = {
  count: PropTypes.number, firstEmpty: PropTypes.bool, i: PropTypes.number, keys: PropTypes.array,
  onMoveStep: PropTypes.func, onRemoveStep: PropTypes.func, onStepChange: PropTypes.func, s: PropTypes.object, sent: PropTypes.array,
};

/**
 * The step editor. `isNew` names a funnel that does not exist yet ("Save
 * funnel", two steps first); a suggested funnel's button says "Keep as mine"
 * and stays pressable while untouched (funnelStore.canSave). A saved funnel with
 * edits says, in amber, that the numbers below are for the steps on screen.
 */
export function FunnelEditor({
  isNew, selected, name, onName, steps, onStepChange, onAddStep, onMoveStep, onRemoveStep,
  eventKeys, sent, dirty, canSave, busy, onSave, onCancel, onDelete, failure,
}) {
  const firstEmpty = steps.findIndex((s) => !s.path);
  const shown = selected ? tabLabel({ ...selected, name }) : name;
  return (
    <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1.5, bgcolor: 'background.inset', p: { xs: 1.5, sm: 2 } }}>
      <TextField
        id="funnel-name"
        size="small"
        label="Name"
        value={name}
        placeholder="For example: Pricing to contact form"
        onChange={(e) => onName(e.target.value)}
        slotProps={{ htmlInput: { maxLength: MAX_FUNNEL_NAME }, inputLabel: { shrink: true } }}
        sx={{ width: { xs: '100%', sm: 420 }, mb: 0.5 }}
      />
      {selected && shown !== name && (
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>The tab shows this as “{shown}”.</Typography>
      )}
      <Box component="ol" aria-label="Steps" sx={{ listStyle: 'none', p: 0, m: 0, mt: 2, display: 'grid', gap: 2 }}>
        {steps.map((s, i) => (
          <StepRow
            key={s.id ?? `new-${i}`}
            s={s}
            i={i}
            count={steps.length}
            keys={eventKeys}
            sent={sent}
            firstEmpty={i === firstEmpty}
            onStepChange={onStepChange}
            onMoveStep={onMoveStep}
            onRemoveStep={onRemoveStep}
          />
        ))}
      </Box>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 1.5 }}>
        <Button size="small" startIcon={<AddRoundedIcon />} onClick={onAddStep} disabled={steps.length >= MAX_FUNNEL_STEPS}>
          Add a step
        </Button>
        {steps.length >= MAX_FUNNEL_STEPS && (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>Up to {MAX_FUNNEL_STEPS} steps.</Typography>
        )}
      </Stack>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' }, mt: 1.5 }}>
        <Button size="small" variant="contained" disabled={!canSave || busy} onClick={onSave} sx={{ alignSelf: { xs: 'stretch', sm: 'auto' } }}>
          {saveLabel(isNew ? null : selected)}
        </Button>
        {onCancel && (
          <Button color="inherit" size="small" onClick={onCancel} sx={{ alignSelf: { xs: 'flex-start', sm: 'auto' } }}>Cancel</Button>
        )}
        {isSuggested(selected) && <Typography variant="caption" sx={{ color: 'text.secondary' }}>{KEEP_CAPTION}</Typography>}
        <Box sx={{ flexGrow: 1 }} />
        {selected && (
          <Button size="small" color="error" disabled={busy} onClick={() => onDelete(selected)} sx={{ alignSelf: { xs: 'flex-start', sm: 'auto' } }}>
            Delete this funnel
          </Button>
        )}
      </Stack>
      {dirty && (
        <Typography variant="caption" sx={{ display: 'block', color: SEVERITIES.warn.ink, mt: 1 }}>{DIRTY_LINE}</Typography>
      )}
      {failure && (
        <Typography variant="body2" sx={{ color: SEVERITIES.broken.ink, mt: 1 }}>{failure}</Typography>
      )}
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 1 }}>
        Reorder with the arrows, or Alt and an arrow key.
      </Typography>
    </Box>
  );
}

FunnelEditor.propTypes = {
  busy: PropTypes.bool,
  canSave: PropTypes.bool,
  dirty: PropTypes.bool,
  eventKeys: PropTypes.array,
  failure: PropTypes.string,
  isNew: PropTypes.bool,
  name: PropTypes.string,
  onAddStep: PropTypes.func,
  onCancel: PropTypes.func,
  onDelete: PropTypes.func,
  onMoveStep: PropTypes.func,
  onName: PropTypes.func,
  onRemoveStep: PropTypes.func,
  onSave: PropTypes.func,
  onStepChange: PropTypes.func,
  selected: PropTypes.object,
  sent: PropTypes.array,
  steps: PropTypes.array,
};
