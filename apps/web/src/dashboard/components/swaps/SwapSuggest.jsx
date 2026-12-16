import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { SEVERITIES } from '../../internals/severity';
import { swapRefusal } from '../../internals/swaps-logic';

// G8 (SPEED-SCALE-BUILD): the owner describes the change, the model proposes
// wording, shown ONE AT A TIME. "Use this" only fills the box: a suggested
// [removed when published: a note that named a real site or a private business detail]
// live when the owner switches it on (SwapBuilder hides "Save and switch on").

export default function SwapSuggest({ ws, selector, original, pageValue, onUse }) {
  const [description, setDescription] = React.useState('');
  const [list, setList] = React.useState(null);
  const [at, setAt] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState(null);

  const ask = async () => {
    setBusy(true);
    setProblem(null);
    const r = await connectCall('/connect/swaps', {
      method: 'POST',
      body: { ws, action: 'propose', description, element_selector: selector, original, page_value: pageValue },
    });
    setBusy(false);
    if (r.status !== 200) return setProblem(swapRefusal(r.body));
    setList(r.body);
    setAt(0);
    return undefined;
  };

  const current = list?.proposals?.[at] ?? null;
  return (
    <Box sx={{ mt: 1.5, p: 1.5, border: 1, borderColor: 'divider', borderRadius: 1 }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>Suggest wording</Typography>
      <TextField
        size="small"
        fullWidth
        multiline
        label="What should it say differently?"
        placeholder="For example: sound less pushy"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        sx={{ mt: 1 }}
      />
      <Button size="small" variant="outlined" disabled={busy || description.trim() === '' || !original} onClick={ask} sx={{ mt: 1 }}>
        {busy ? 'Writing…' : 'Suggest'}
      </Button>
      {!original ? (
        <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: 'text.secondary' }}>Choose the part of the page first, so there are words to rewrite.</Typography>
      ) : null}
      {problem ? <Typography role="alert" variant="body2" sx={{ mt: 1, color: SEVERITIES.warn.ink }}>{problem}</Typography> : null}
      {list && !current ? (
        <Typography variant="body2" sx={{ mt: 1 }}>No suggestion passed our checks this time. Try describing it another way.</Typography>
      ) : null}
      {current ? (
        <Box sx={{ mt: 1.5 }}>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>{`Suggestion ${at + 1} of ${list.proposals.length}`}</Typography>
          <Typography variant="body2" sx={{ mt: 0.5 }}>“{current}”</Typography>
          <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
            <Button size="small" variant="contained" onClick={() => onUse(current)}>Use this</Button>
            {at + 1 < list.proposals.length ? <Button size="small" onClick={() => setAt(at + 1)}>Next suggestion</Button> : null}
          </Box>
        </Box>
      ) : null}
      {list?.refused?.length ? (
        <Typography variant="caption" sx={{ display: 'block', mt: 1, color: 'text.secondary' }}>
          {`${list.refused.length} more ${list.refused.length === 1 ? 'was' : 'were'} not shown: ${list.refused.map((r) => r.because).join(' ')}`}
        </Typography>
      ) : null}
    </Box>
  );
}

SwapSuggest.propTypes = {
  onUse: PropTypes.func.isRequired,
  original: PropTypes.string,
  pageValue: PropTypes.string,
  selector: PropTypes.string,
  ws: PropTypes.string.isRequired,
};
