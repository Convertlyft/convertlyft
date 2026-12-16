import * as React from 'react';
import PropTypes from 'prop-types';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Select from '@mui/material/Select';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { EVIDENCE_WORDS } from '../../internals/evidence';
import { SEVERITIES } from '../../internals/severity';
import { useLiveJson } from '../../internals/useLiveJson';
import { MAX_TERMS, termIsFreeText } from '../../internals/swaps-logic';
import { optionLabel, opsFor, termLabel } from '../../internals/swaps-draft';
import { sizeRule, sizingWindow } from '../../internals/swaps-reads';
import { EVIDENCE } from '../../../../../../packages/db/src/owner-words';

// "WHO SEES IT" (app audit 2026-09-30, 05-grow/swaps): a required choice between
// everyone on that page and only some people — never assumed. Each rule reads
// as a sentence in the words Analytics uses, and under the rules one line says
// what share of recent visits WOULD HAVE matched, with its dates, its evidence
// class and its limit. GET /analytics is read only once "Only some people" is
// chosen; the 28 days that ended yesterday, whatever the page's range.

const SELECT_SX = { minWidth: 0, width: '100%', '& .MuiSelect-select': { overflow: 'hidden', textOverflow: 'ellipsis' } };

function Sizing({ ws, draft }) {
  const window = React.useMemo(() => sizingWindow(new Date()), []);
  const { data, error } = useLiveJson(`/analytics?ws=${ws}&from=${window.from}&to=${window.to}`);
  let inner;
  if (error) inner = <Typography variant="body2">We could not read your recent visits just now, so we cannot size this rule.</Typography>;
  else if (!data) inner = <Typography variant="body2" sx={{ color: 'text.secondary' }}>Counting recent visits…</Typography>;
  else {
    const sized = sizeRule(draft, data, window);
    if (!sized) return null;
    inner = sized.kind === 'share' ? (
      <>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1, rowGap: 0.5 }}>
          <Typography variant="body2" title={sized.title} sx={{ minWidth: 0 }}>{sized.text}</Typography>
          <Chip size="small" variant="outlined" label={EVIDENCE.measured} title={EVIDENCE_WORDS.measured} sx={{ fontSize: 10.5, height: 20 }} />
        </Box>
        <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: 'text.secondary' }}>
          That is how many would have matched. Once the swap is on, we cannot count who saw it.
        </Typography>
      </>
    ) : (
      <Typography variant="body2">{sized.text}</Typography>
    );
  }
  return (
    <Box role="status" sx={{ mt: 1.5, p: 1.25, px: 1.5, borderRadius: 1, bgcolor: 'action.hover', border: 1, borderColor: 'divider' }}>
      {inner}
    </Box>
  );
}

Sizing.propTypes = { draft: PropTypes.object.isRequired, ws: PropTypes.string.isRequired };

function Rule({ rule, index, terms, onChange, onRemove }) {
  const term = terms.find((t) => t.id === rule.t) ?? null;
  const pick = (id) => onChange(index, { t: id, op: 'is', v: '' });
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '112px minmax(0, 1fr) 36px', sm: '132px minmax(0, 1fr) 36px' }, gap: 1, alignItems: 'center', '& + &': { mt: 1 } }}>
      <Box sx={{ gridColumn: '1 / -1' }}>
        <Select size="small" value={rule.t} onChange={(e) => pick(e.target.value)} SelectDisplayProps={{ 'aria-label': 'What the rule looks at' }} sx={SELECT_SX}>
          {terms.map((t) => <MenuItem key={t.id} value={t.id}>{termLabel(t)}</MenuItem>)}
        </Select>
      </Box>
      <Select size="small" value={rule.op} onChange={(e) => onChange(index, { ...rule, op: e.target.value })} SelectDisplayProps={{ 'aria-label': 'How it compares' }} sx={SELECT_SX}>
        {opsFor(term).map((o) => <MenuItem key={o.id} value={o.id}>{o.label}</MenuItem>)}
      </Select>
      {termIsFreeText(term) ? (
        <TextField
          size="small"
          value={rule.v}
          placeholder={term?.help ?? ''}
          onChange={(e) => onChange(index, { ...rule, v: e.target.value })}
          slotProps={{ htmlInput: { 'aria-label': 'Value' } }}
        />
      ) : (
        <Select
          size="small"
          displayEmpty
          value={rule.v}
          onChange={(e) => onChange(index, { ...rule, v: e.target.value })}
          SelectDisplayProps={{ 'aria-label': 'Value' }}
          renderValue={(v) => (v ? optionLabel(rule.t, v) : <Box component="span" sx={{ color: 'text.secondary' }}>Choose…</Box>)}
          sx={SELECT_SX}
        >
          {(term?.options ?? []).map((o) => <MenuItem key={o} value={o}>{optionLabel(rule.t, o)}</MenuItem>)}
        </Select>
      )}
      <IconButton size="small" color="error" aria-label="Remove this rule" onClick={() => onRemove(index)}>
        <CloseRoundedIcon fontSize="small" />
      </IconButton>
    </Box>
  );
}

Rule.propTypes = {
  index: PropTypes.number.isRequired,
  onChange: PropTypes.func.isRequired,
  onRemove: PropTypes.func.isRequired,
  rule: PropTypes.object.isRequired,
  terms: PropTypes.array.isRequired,
};

export default function SwapRules({ ws, draft, terms, onDraft, error }) {
  const rules = draft.audience ?? [];
  const full = rules.length >= MAX_TERMS;
  const first = () => ({ t: terms[0]?.id ?? 'channel', op: 'is', v: '' });
  const setWho = (who) => onDraft({ ...draft, who, audience: who === 'some' && rules.length === 0 ? [first()] : rules });
  const change = (i, rule) => onDraft({ ...draft, audience: rules.map((r, j) => (i === j ? rule : r)) });
  const remove = (i) => onDraft({ ...draft, audience: rules.filter((_, j) => j !== i) });
  return (
    <>
      <RadioGroup row aria-label="Who sees it" value={draft.who ?? ''} onChange={(e) => setWho(e.target.value)} sx={{ columnGap: 2 }}>
        <FormControlLabel value="all" control={<Radio size="small" />} label="Everyone on that page" />
        <FormControlLabel value="some" control={<Radio size="small" />} label="Only some people" />
      </RadioGroup>
      {error && (error.field === 'who' || error.field === 'audience') ? (
        <Typography role="alert" variant="caption" sx={{ display: 'block', color: SEVERITIES.warn.ink }}>{error.because}</Typography>
      ) : null}
      {draft.who === 'some' ? (
        <Box sx={{ mt: 1 }}>
          {rules.map((rule, i) => (
            // eslint-disable-next-line react/no-array-index-key -- rules have no id; their order is their identity.
            <Rule key={i} rule={rule} index={i} terms={terms} onChange={change} onRemove={remove} />
          ))}
          <Box sx={{ mt: 1 }}>
            <Button size="small" startIcon={<AddRoundedIcon />} disabled={full || terms.length === 0} onClick={() => onDraft({ ...draft, audience: [...rules, first()] })} sx={{ ml: -1 }}>
              Add another rule
            </Button>
            {full ? (
              <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
                {MAX_TERMS} rules is the most — past that nobody can tell who it is for.
              </Typography>
            ) : null}
          </Box>
          <Sizing ws={ws} draft={draft} />
        </Box>
      ) : null}
    </>
  );
}

SwapRules.propTypes = {
  draft: PropTypes.object.isRequired,
  error: PropTypes.object,
  onDraft: PropTypes.func.isRequired,
  terms: PropTypes.array.isRequired,
  ws: PropTypes.string.isRequired,
};
