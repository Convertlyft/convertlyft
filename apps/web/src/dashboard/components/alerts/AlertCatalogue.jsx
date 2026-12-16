import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Card from '@mui/material/Card';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { dayLabel } from '../../../../../../packages/db/src/alert-copy';
import { SUBJECT_UNIT, alertHref, bandParams, midCut, regroup } from '../../internals/alert-catalogue';
import AlertBandEditor from './AlertBandEditor';
import AlertSubjectPicker from './AlertSubjectPicker';
import AlertSwitchRow from './AlertSwitchRow';

/**
 * "Everything else we can watch" (app audit 2026-09-30, 06-follow-up/alerts):
 * every condition that is not already on or suggested, one row each, the old
 * create form, "Off" and "Turned down" merged into one list. Switching a row
 * on creates the alert (POST add), or switches its existing rule back on.
 * Folded to one line, unless nothing else is on the page.
 */

function CatalogueRow({ item, ctl, funnelLimit }) {
  const { entry, rule, forOne } = item;
  const key = `cat:${entry.key}${forOne ? ':one' : ''}`;
  const unit = SUBJECT_UNIT[entry.subjectKind];
  const [picking, setPicking] = React.useState(forOne);
  const [chosen, setChosen] = React.useState(null);
  const disabled = ctl.busy !== null;
  const draft = ctl.drafts[key] ?? { lower: regroup(rule?.params?.lower ?? ''), upper: regroup(rule?.params?.upper ?? '') };
  const showBand = entry.numbers && (Boolean(ctl.refused[key]) || Boolean(ctl.drafts[key]));
  const name = forOne ? `${entry.name}, for one ${unit}` : entry.name;
  const href = alertHref({ condition_key: entry.key, subject: chosen?.value ?? '' }, ctl.ws);

  const switchOn = () => {
    if (rule && !chosen && !entry.numbers) return ctl.post(key, { action: 'enable', alert_id: rule.id }, { flashId: rule.id });
    const body = { action: 'add', condition_key: entry.key };
    if (chosen) body.subject = chosen.value;
    if (entry.numbers) body.params = bandParams(draft.lower, draft.upper);
    return ctl.post(key, body, { flashAdded: true });
  };

  return (
    <AlertSwitchRow
      rowKey={key}
      conditionKey={entry.key}
      title={name}
      switchLabel={`Switch on: ${name}`}
      busyKey={ctl.busy}
      switchDisabled={forOne && !chosen}
      onSwitch={switchOn}
    >
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>{entry.tells}</Typography>
      {funnelLimit && (entry.key === 'conversion_leak' || entry.key === 'conversion_lift') && (
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, display: 'flex', gap: 0.5 }}>
          <InfoOutlinedIcon sx={{ fontSize: 16, mt: '2px' }} aria-hidden />
          <span>{funnelLimit}</span>
        </Typography>
      )}
      {showBand && (
        <AlertBandEditor
          lower={draft.lower ?? ''}
          upper={draft.upper ?? ''}
          onChange={(bound, value) => ctl.setDraft(key, { ...draft, [bound]: value })}
          error={ctl.refused[key] ?? null}
          disabled={disabled}
        />
      )}
      {!showBand && ctl.refused[key] && (
        <Typography role="alert" variant="body2" sx={{ color: 'error.main', mt: 0.5 }}>{ctl.refused[key]}</Typography>
      )}
      {rule?.dismissed_at && (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>
          You said no thanks on {dayLabel(rule.dismissed_at.slice(0, 10))}.
        </Typography>
      )}
      {rule && !rule.dismissed_at && !rule.enabled && rule.origin !== 'suggested' && (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>You switched this off.</Typography>
      )}
      {forOne && !chosen && (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>Pick one {unit}, then switch it on.</Typography>
      )}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 0.5, mt: 0.5 }}>
        {chosen && (
          <>
            <Typography variant="body2" title={chosen.value}>Only: <b>{entry.subjectKind === 'path' ? midCut(chosen.label, 60) : chosen.label}</b></Typography>
            <Button size="small" color="inherit" disabled={disabled} onClick={() => { setChosen(null); setPicking(forOne); }}>
              {forOne ? 'Pick another' : 'Any again'}
            </Button>
          </>
        )}
        {unit && !forOne && !chosen && (
          <Button size="small" disabled={disabled} aria-expanded={picking} onClick={() => setPicking(!picking)}>Only one {unit}…</Button>
        )}
        {href && <Link href={href} variant="body2">{entry.see}</Link>}
      </Box>
      {picking && unit && !chosen && (
        <AlertSubjectPicker
          kind={entry.subjectKind}
          ws={ctl.ws}
          siteType={ctl.siteType}
          disabled={disabled}
          onPick={(value, label) => { setChosen({ value, label }); setPicking(false); }}
        />
      )}
    </AlertSwitchRow>
  );
}
CatalogueRow.propTypes = { ctl: PropTypes.object.isRequired, funnelLimit: PropTypes.string, item: PropTypes.object.isRequired };

export default function AlertCatalogue({ items, nothingElse, ctl, funnelLimit }) {
  const [open, setOpen] = React.useState(nothingElse);
  React.useEffect(() => setOpen(nothingElse), [nothingElse]);
  if (items.length === 0) return null;
  const n = items.length.toLocaleString('en-US');
  return (
    <Box component="section" aria-label={nothingElse ? `What we can watch (${n})` : 'Everything else we can watch'} sx={{ mb: 3 }}>
      <Card variant="outlined" sx={{ p: 0 }}>
        <ButtonBase
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          sx={{ width: '100%', justifyContent: 'space-between', textAlign: 'left', p: 2, gap: 1 }}
        >
          <Box component="span" sx={{ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
            <Typography component="span" variant="subtitle1" sx={{ fontWeight: 600 }}>
              {nothingElse ? `What we can watch (${n})` : 'Everything else we can watch'}
            </Typography>
            {!nothingElse && <Typography component="span" variant="caption" sx={{ color: 'text.secondary' }}>{n} more</Typography>}
          </Box>
          <ExpandMoreRoundedIcon sx={{ transform: open ? 'rotate(180deg)' : 'none', color: 'text.secondary' }} />
        </ButtonBase>
        {open && (
          <Box sx={{ borderTop: '1px solid', borderColor: 'divider' }}>
            {items.map((item) => (
              <CatalogueRow key={`${item.entry.key}${item.forOne ? ':one' : ''}`} item={item} ctl={ctl} funnelLimit={funnelLimit} />
            ))}
          </Box>
        )}
      </Card>
    </Box>
  );
}

AlertCatalogue.propTypes = {
  ctl: PropTypes.object.isRequired,
  funnelLimit: PropTypes.string,
  items: PropTypes.array.isRequired,
  nothingElse: PropTypes.bool,
};
