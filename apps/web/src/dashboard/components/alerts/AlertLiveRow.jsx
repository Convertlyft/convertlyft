import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { alertRuleLine } from '../../../../../../packages/db/src/alert-copy';
import { tinted } from '../../internals/severity';
import { SNOOZE_CHOICES, snoozeUntilIso } from '../../internals/alert-controls';
import { SUBJECT_UNIT, TONE_CHIP, alertHref, bandParams, catalogueEntry, regroup } from '../../internals/alert-catalogue';
import { lastEmail } from '../../internals/alert-history';
import { chipFor, lastEmailLine, resultLine, ruleTitle, stripCaption } from '../../internals/alert-lines';
import AlertBandEditor from './AlertBandEditor';
import AlertSubjectPicker from './AlertSubjectPicker';
import { CheckHistory, StripCells, Swatch } from './AlertStrip';

/**
 * One alert that is on (app audit 2026-09-30, 06-follow-up/alerts): what it
 * watches and its state, the rule said once, what the last check found and
 * what the record says since, its 14 days, its last email, and every check.
 */

// L8: the edits this row makes optimistically (AlertsGrid's ctl.edit), each with its reverse for Undo.
// `what` names the edit if it is refused.
const switchEdit = (on, title) => ({
  patch: { enabled: on },
  body: { action: on ? 'enable' : 'disable' },
  message: on ? 'Alert switched back on.' : 'Alert switched off.',
  what: `switch ${on ? 'on' : 'off'} “${title}”`,
});
const snoozeEdit = (until, title) => ({
  patch: { snoozed_until: until },
  body: { action: 'snooze', until },
  message: until ? 'Alert snoozed.' : 'Alert woken up.',
  what: `${until ? 'snooze' : 'wake'} “${title}”`,
});

function SnoozeButton({ rule, now, disabled, onSnooze }) {
  const [anchor, setAnchor] = React.useState(null);
  const snoozed = Boolean(rule.snoozed_until) && Date.parse(rule.snoozed_until) > Date.parse(now);
  return (
    <>
      <Button size="small" disabled={disabled} aria-haspopup={snoozed ? undefined : 'menu'} onClick={(e) => (snoozed ? onSnooze(null) : setAnchor(e.currentTarget))}>
        {snoozed ? 'Wake it up' : 'Snooze'}
      </Button>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {SNOOZE_CHOICES.map((choice) => (
          <MenuItem key={choice.days} onClick={() => { setAnchor(null); onSnooze(snoozeUntilIso(choice.days, new Date().toISOString())); }}>
            {choice.label}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
SnoozeButton.propTypes = { disabled: PropTypes.bool, now: PropTypes.string.isRequired, onSnooze: PropTypes.func.isRequired, rule: PropTypes.object.isRequired };

export default function AlertLiveRow({ rule, model, checks, now, ctl, flash }) {
  const entry = catalogueEntry(rule.condition_key);
  const sev = TONE_CHIP[entry.tone]?.severity ?? 'info';
  const chip = chipFor(rule, model);
  const [open, setOpen] = React.useState(false);
  const [picking, setPicking] = React.useState(false);
  const key = rule.id;
  const editing = Boolean(ctl.drafts[key]);
  const asleep = Boolean(rule.snoozed_until) && Date.parse(rule.snoozed_until) > Date.parse(now);
  const disabled = ctl.busy !== null;
  const unit = SUBJECT_UNIT[entry.subjectKind];
  const showStrip = model.kind !== 'new';
  const href = alertHref(rule, ctl.ws);
  const draft = ctl.drafts[key] ?? {};

  const startEdit = () => ctl.setDraft(key, {
    lower: regroup(rule.params?.lower ?? ''),
    upper: regroup(rule.params?.upper ?? ''),
  });
  const save = async () => {
    if (await ctl.post(key, { action: 'add', condition_key: rule.condition_key, params: bandParams(draft.lower, draft.upper) })) ctl.clearDraft(key);
  };

  return (
    <Box
      data-rule={rule.id}
      sx={{
        p: 2,
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0,1fr)', md: 'minmax(0,1fr) 260px auto' },
        columnGap: 3,
        rowGap: 1,
        borderTop: '1px solid',
        borderColor: 'divider',
        '&:first-of-type': { borderTop: 0 },
        ...(flash ? { bgcolor: 'action.hover' } : {}),
      }}
    >
      <Box sx={{ minWidth: 0, order: { xs: 1, md: 0 } }}>
        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
          <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }} title={rule.subject || undefined}>
            {ruleTitle(rule, ctl.siteType)}
          </Typography>
          <Chip
            size="small"
            label={chip.label}
            sx={{
              flexShrink: 0,
              ...(chip.tone === 'rule' ? tinted(sev) : {}),
              ...(chip.dashed ? { bgcolor: 'transparent', border: '1px dashed', borderColor: 'text.secondary' } : {}),
            }}
          />
        </Box>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{alertRuleLine(rule)}</Typography>
        <Typography variant="body2" sx={{ mt: 0.5 }}>{resultLine(rule, model, ctl.siteType)}</Typography>
        {editing && (
          <AlertBandEditor
            lower={draft.lower ?? ''}
            upper={draft.upper ?? ''}
            onChange={(bound, value) => ctl.setDraft(key, { ...draft, [bound]: value })}
            error={ctl.refused[key] ?? null}
            disabled={disabled}
            live
            onSave={save}
            onCancel={() => ctl.clearDraft(key)}
          />
        )}
        {!editing && ctl.refused[key] && (
          <Typography role="alert" variant="body2" sx={{ color: 'error.main', mt: 0.5 }}>{ctl.refused[key]}</Typography>
        )}
        {picking && unit && (
          <AlertSubjectPicker
            kind={entry.subjectKind}
            ws={ctl.ws}
            siteType={ctl.siteType}
            disabled={disabled}
            onPick={async (value) => {
              if (await ctl.post(`also:${key}`, { action: 'add', condition_key: rule.condition_key, subject: value }, { flashAdded: true })) setPicking(false);
            }}
          />
        )}
      </Box>

      {showStrip && (
        <Box sx={{ order: { xs: 2, md: 0 } }}>
          <StripCells rule={rule} model={model} sev={sev} siteType={ctl.siteType} />
        </Box>
      )}

      <Box sx={{ order: { xs: 4, md: 0 }, display: 'flex', flexDirection: 'column', alignItems: { xs: 'flex-start', md: 'flex-end' }, gap: 0.5 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, justifyContent: { xs: 'flex-start', md: 'flex-end' } }}>
          {unit && !rule.subject && (
            <Button size="small" disabled={disabled} aria-expanded={picking} onClick={() => setPicking(!picking)}>
              Also watch one {unit}…
            </Button>
          )}
          {entry.numbers && !editing && <Button size="small" disabled={disabled} onClick={startEdit}>Change</Button>}
          <SnoozeButton rule={rule} now={now} disabled={disabled} onSnooze={(until) => ctl.edit(rule, snoozeEdit(until, ruleTitle(rule, ctl.siteType)), snoozeEdit(asleep ? rule.snoozed_until : null, ruleTitle(rule, ctl.siteType)))} />
          <Button size="small" disabled={disabled} onClick={() => ctl.edit(rule, switchEdit(false, ruleTitle(rule, ctl.siteType)), switchEdit(true, ruleTitle(rule, ctl.siteType)))}>Switch off</Button>
        </Box>
        {href && (model.firing ? (
          <Button size="small" variant="outlined" href={href}>{entry.see}</Button>
        ) : (
          <Link href={href} variant="body2">{entry.see}</Link>
        ))}
      </Box>

      <Box sx={{ order: { xs: 3, md: 0 }, gridColumn: { md: '1 / -1' } }}>
        {showStrip && (
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0 }}>
            Last 14 days:{' '}
            {stripCaption(rule, model).map((part, i) => (
              <React.Fragment key={part.kind}>
                {i > 0 && ' · '}
                <Swatch kind={part.kind} sev={sev} />
                {part.text}
              </React.Fragment>
            ))}
            .
          </Typography>
        )}
        {showStrip && (
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0, mt: 0.25 }}>
            {lastEmailLine(rule, lastEmail(checks), ctl.siteType)}
          </Typography>
        )}
      </Box>

      {showStrip && (
        <Box sx={{ order: 5, gridColumn: { md: '1 / -1' } }}>
          <Button
            size="small"
            color="inherit"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            endIcon={<ExpandMoreRoundedIcon sx={{ transform: open ? 'rotate(180deg)' : 'none' }} />}
            sx={{ color: 'text.secondary', px: 0.5 }}
          >
            Every check, last 14 days
          </Button>
          {open && <CheckHistory rule={rule} model={model} sev={sev} siteType={ctl.siteType} />}
        </Box>
      )}
    </Box>
  );
}

AlertLiveRow.propTypes = {
  checks: PropTypes.array.isRequired,
  ctl: PropTypes.object.isRequired,
  flash: PropTypes.bool,
  model: PropTypes.object.isRequired,
  now: PropTypes.string.isRequired,
  rule: PropTypes.object.isRequired,
};

