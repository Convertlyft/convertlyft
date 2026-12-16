import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { suggestionReason } from '../../../../../../packages/db/src/alert-copy';
import { ruleTitle } from '../../internals/alert-lines';
import { SUBJECT_UNIT, alertHref, bandParams, catalogueEntry, regroup, sortSuggestions, suggestionsLead } from '../../internals/alert-catalogue';
import AlertBandEditor from './AlertBandEditor';
import AlertSubjectPicker from './AlertSubjectPicker';
import AlertSwitchRow from './AlertSwitchRow';

/**
 * "Suggested for <site>" (app audit 2026-09-30, 06-follow-up/alerts): the
 * store's suggestions, each a row whose switch is the main control, with the
 * evidence under it. The visits suggestion opens as a sentence with its number
 * in a field, because the suggestion used to say "change it" with no way to.
 */

function SuggestionRow({ rule, ctl }) {
  const entry = catalogueEntry(rule.condition_key);
  const key = rule.id;
  const unit = SUBJECT_UNIT[entry.subjectKind];
  const [picking, setPicking] = React.useState(false);
  const isBand = entry.numbers;
  const draft = ctl.drafts[key] ?? { lower: regroup(rule.params?.lower ?? ''), upper: regroup(rule.params?.upper ?? '') };
  const title = ruleTitle(rule, ctl.siteType);
  const disabled = ctl.busy !== null;
  const href = alertHref(rule, ctl.ws);
  const switchOn = () => ctl.post(
    key,
    isBand
      ? { action: 'add', condition_key: rule.condition_key, params: bandParams(draft.lower, draft.upper) }
      : { action: 'enable', alert_id: rule.id },
    { flashId: rule.id },
  );
  return (
    <AlertSwitchRow
      rowKey={key}
      conditionKey={rule.condition_key}
      title={title}
      switchLabel={`Switch on: ${title}`}
      busyKey={ctl.busy}
      onSwitch={switchOn}
      actions={(
        <>
          {unit && (
            <Button size="small" disabled={disabled} aria-expanded={picking} onClick={() => setPicking(!picking)}>
              Also watch one {unit}…
            </Button>
          )}
          <Button size="small" color="inherit" disabled={disabled} onClick={() => ctl.post(key, { action: 'dismiss', alert_id: rule.id })} sx={{ color: 'text.secondary' }}>
            No thanks
          </Button>
        </>
      )}
    >
      {isBand ? (
        <AlertBandEditor
          lower={draft.lower ?? ''}
          upper={draft.upper ?? ''}
          onChange={(bound, value) => ctl.setDraft(key, { ...draft, [bound]: value })}
          error={ctl.refused[key] ?? null}
          disabled={disabled}
        />
      ) : (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{entry.tells}</Typography>
      )}
      <Typography variant="body2" sx={{ mt: 0.5 }}>
        {suggestionReason(rule)}
        {href && (
          <>
            {' '}
            <Link href={href}>{entry.see}</Link>
          </>
        )}
      </Typography>
      {!isBand && ctl.refused[key] && (
        <Typography role="alert" variant="body2" sx={{ color: 'error.main', mt: 0.5 }}>{ctl.refused[key]}</Typography>
      )}
      {ctl.refused[`also:${key}`] && (
        <Typography role="alert" variant="body2" sx={{ color: 'error.main', mt: 0.5 }}>{ctl.refused[`also:${key}`]}</Typography>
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
    </AlertSwitchRow>
  );
}
SuggestionRow.propTypes = { ctl: PropTypes.object.isRequired, rule: PropTypes.object.isRequired };

export default function AlertSuggestions({ rules, siteName, ctl }) {
  if (rules.length === 0) return null;
  const sorted = sortSuggestions(rules);
  const heading = `Suggested for ${siteName} (${sorted.length.toLocaleString('en-US')})`;
  return (
    <Box component="section" aria-label={heading} sx={{ mb: 3 }}>
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>{heading}</Typography>
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mb: 1, maxWidth: 900 }}>
        {suggestionsLead(sorted, siteName)}
      </Typography>
      <Card variant="outlined" sx={{ p: 0 }}>
        {sorted.map((r) => <SuggestionRow key={r.id} rule={r} ctl={ctl} />)}
      </Card>
    </Box>
  );
}

AlertSuggestions.propTypes = {
  ctl: PropTypes.object.isRequired,
  rules: PropTypes.array.isRequired,
  siteName: PropTypes.string.isRequired,
};
