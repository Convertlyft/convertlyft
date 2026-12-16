import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { useAsk } from './AskContext';

// THE ONE QUESTION A TURN MAY END ON (T5.2). The server asks instead of
// guessing — which site, which window, which funnel — and the turn stops
// there. The person answers HERE, and the answer goes out as the next turn,
// naming the turn that asked so the row can keep what was chosen.
//
// "(RECOMMENDED)" IS A PROSE CONVENTION, PARSED OUT FOR DISPLAY. The labels
// arrive raw so a plain renderer (Telegram, a buffered fallback) prints them
// as-is; this rich one lifts the marker off and shows the option first, with
// its full label kept as the answer text so what is stored is what was shown.
//
// FREE TEXT IS ALWAYS THERE. An option list is a shortcut, never a fence —
// story 14: "so that I am never forced into an option that is wrong." And
// SKIP is a real choice (story 16): a bad question must not block an answer,
// so the person can carry on asking without answering it.
//
// ONCE ANSWERED, THE ANSWER STAYS VISIBLE (story 17): a reopened thread shows
// what was chosen, and the controls are gone — deletion is not a suggestion,
// and neither is an answer.

const RECOMMENDED = /\s*\((recommended)\)\s*$/i;

/** The label to show, and whether it carried the marker. */
export function parseOption(label) {
  const text = String(label ?? '');
  const recommended = RECOMMENDED.test(text);
  return { text: text.replace(RECOMMENDED, '').trim(), recommended };
}

export default function AskQuestion({ asked }) {
  const ask = useAsk();
  const [draft, setDraft] = React.useState('');
  if (!asked || typeof asked.question !== 'string') return null;

  const answered = typeof asked.answer === 'string' && asked.answer !== '';
  const busy = Boolean(ask?.busy);
  const answer = (text) => {
    const clean = String(text ?? '').trim();
    if (!clean || !ask?.send || !asked.turnId) return;
    // The answer is the message, and it names the turn it answers — so an
    // engine that has never heard of `answering` still gets a question.
    ask.send(clean, null, ask.activeId ?? undefined, { turnId: asked.turnId, answer: clean });
    setDraft('');
  };

  return (
    <Box
      data-testid="ask-question"
      sx={{ mt: 2, p: 2, borderRadius: 2, border: '1px solid', borderColor: 'divider', maxWidth: 560 }}
    >
      <Typography sx={{ fontSize: 15, lineHeight: '24px', fontWeight: 600 }}>{asked.question}</Typography>

      {answered ? (
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
          {`You answered: ${asked.answer}`}
        </Typography>
      ) : (
        <>
          {asked.options?.length ? (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.5 }}>
              {asked.options.map((label) => {
                const { text, recommended } = parseOption(label);
                return (
                  <Button
                    key={label}
                    size="small"
                    variant={recommended ? 'contained' : 'outlined'}
                    disabled={busy}
                    onClick={() => answer(label)}
                  >
                    {recommended ? `${text} · recommended` : text}
                  </Button>
                );
              })}
            </Box>
          ) : null}
          <Box
            component="form"
            onSubmit={(e) => {
              e.preventDefault();
              answer(draft);
            }}
            sx={{ display: 'flex', gap: 1, mt: 1.5, alignItems: 'center' }}
          >
            <TextField
              size="small"
              fullWidth
              placeholder="Or answer in your own words"
              value={draft}
              disabled={busy}
              onChange={(e) => setDraft(e.target.value)}
              slotProps={{ htmlInput: { 'aria-label': 'Your answer' } }}
            />
            <Button type="submit" size="small" variant="outlined" disabled={busy || !draft.trim()}>
              Answer
            </Button>
          </Box>
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
            You can also skip this and ask something else.
          </Typography>
        </>
      )}
    </Box>
  );
}

AskQuestion.propTypes = {
  asked: PropTypes.shape({
    turnId: PropTypes.string,
    question: PropTypes.string,
    options: PropTypes.arrayOf(PropTypes.string),
    answer: PropTypes.string,
  }),
};
