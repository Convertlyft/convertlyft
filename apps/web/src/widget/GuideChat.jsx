import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import TextareaAutosize from '@mui/material/TextareaAutosize';
import Typography from '@mui/material/Typography';
import ArrowUpwardRoundedIcon from '@mui/icons-material/ArrowUpwardRounded';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { askGuide } from '../dashboard/internals/askApi';
import { pendingTurn, reduceFrame } from '../dashboard/internals/askFrames';
import { AnswerBlocks } from '../dashboard/components/ask/AskAnswer';

// THE GUIDE LANE — the widget for somebody who is not signed in (DESIGN v2
// D11). It answers about Convertlyft itself: what it is and how the tag goes
// in. No workspace, no tools, nothing stored; the server renders every figure
// as a citation, so even here the model types no number. No pricing (owner,
// 2026-09-29).
//
// Its own small composer and its own turn list — the assistant-ui runtime
// belongs to the owner's threads, and this lane has none.
//
// AND ITS OWN COMPOSER IS WHY THE FIELD DID NOT GROW. Measured on production
// at 390x844: typing "What does Convertlyft do and how does it work?" left the
// textarea at rows=1, clientHeight=28, scrollHeight=52, scrollTop=20 — the
// first line of a two-line question scrolled out of sight while it was still
// being typed. AskComposer had `minRows={1} maxRows={8}` the whole time and
// works; this lane never renders AskComposer, and this field was a hand-rolled
// `<Box component="textarea" rows={1}>` with no autosizer at all. It is
// MUI's TextareaAutosize now, on the same one-to-eight bound, so both
// composers of this product answer a long question the same way.

const STARTERS = ['What does Convertlyft do?', 'How do I install the tag?', 'Can it change my site?'];

const QUOTA_LINE = 'Too many questions from this network today — sign in to keep going.';
const OFF_LINE = 'The guide is off right now.';
const DOWN_LINE = 'The guide is not answering right now. Try again in a moment.';

/** Shown for the moment before the lane's own status frame arrives. The
 *  server's sentence replaces it; both name the work rather than the wait. */
const GUIDE_WAITING = 'Looking that up in what Convertlyft publishes…';

function Turn({ turn }) {
  const refused = turn.status === 'refused';
  return (
    <Box sx={{ mt: 2 }}>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Box sx={{ maxWidth: '82%', px: 2, py: 1.25, bgcolor: 'action.hover', borderRadius: '18px', borderTopRightRadius: '6px' }}>
          <Typography sx={{ fontSize: 16, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{turn.question}</Typography>
        </Box>
      </Box>
      <Box sx={{ mt: 1.5 }}>
        {refused ? (
          <Typography sx={{ fontSize: 16, lineHeight: '26px', color: 'text.secondary', fontStyle: 'italic' }}>{turn.refusal}</Typography>
        ) : turn.answer ? (
          <AnswerBlocks parts={turn.parts} answer={turn.answer} citations={turn.citations} turnId={turn.id} />
        ) : turn.status === 'streaming' ? (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {turn.statusLine || GUIDE_WAITING}
          </Typography>
        ) : null}
        {turn.line ? (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
            {turn.line}
          </Typography>
        ) : null}
      </Box>
    </Box>
  );
}

Turn.propTypes = { turn: PropTypes.object.isRequired };

export default function GuideChat({ header }) {
  const [turns, setTurns] = React.useState([]);
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const abortRef = React.useRef(null);
  const endRef = React.useRef(null);

  React.useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [turns]);

  const ask = React.useCallback(
    async (question) => {
      const q = String(question ?? '').trim();
      if (!q || busy) return;
      setBusy(true);
      setText('');
      const key = `guide:${Date.now()}`;
      setTurns((prev) => [...prev, pendingTurn(key, q)]);
      const patch = (change) => setTurns((prev) => prev.map((t) => (t.id === key ? { ...t, ...change(t) } : t)));
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const res = await askGuide(q, {
          signal: controller.signal,
          onFrame: ({ event, data }) => patch((t) => reduceFrame(t, event, data)),
        });
        if (res.status === 429) patch(() => ({ status: 'refused', refusal: QUOTA_LINE }));
        else if (res.status === 503) patch(() => ({ status: 'refused', refusal: OFF_LINE }));
        else if (res.status === 0 || res.status >= 400) patch(() => ({ status: 'refused', refusal: DOWN_LINE }));
        else patch((t) => (t.status === 'streaming' ? { status: 'ready' } : {}));
      } finally {
        abortRef.current = null;
        setBusy(false);
      }
    },
    [busy],
  );

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      ask(text);
    }
  };

  return (
    <>
      {header}
      <Box sx={{ flexGrow: 1, minHeight: 0, overflowY: 'auto', px: 2 }} role="log" aria-live="polite" aria-label="Conversation">
        {turns.length === 0 ? (
          <Box sx={{ pt: 4, pb: 2 }}>
            <Typography
              variant="caption"
              sx={(t) => ({ display: 'block', color: 'text.secondary', fontFamily: t.typography.fontFamilyMono, fontSize: 12, letterSpacing: '0.06em', textTransform: 'uppercase', mb: 0.75 })}
            >
              Ask
            </Typography>
            <Typography variant="h5" component="h1" sx={{ fontWeight: 650, letterSpacing: '-0.02em', fontSize: 20, mb: 1 }}>
              What do you want to know about Convertlyft?
            </Typography>
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mb: 2 }}>
              Sign in to ask about your own site. This guide answers about the product only.
            </Typography>
            <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
              {STARTERS.map((s) => (
                <Chip key={s} label={s} size="small" variant="outlined" onClick={() => ask(s)} disabled={busy} sx={{ borderRadius: '999px' }} />
              ))}
            </Stack>
          </Box>
        ) : null}
        {turns.map((t) => (
          <Turn key={t.id} turn={t} />
        ))}
        <div ref={endRef} />
      </Box>
      <Box sx={{ px: 2, pb: 1.5, pt: 1, flexShrink: 0 }}>
        <Box
          sx={(t) => ({
            bgcolor: 'background.paper',
            borderRadius: '16px',
            px: 2,
            pt: 1.5,
            pb: 1,
            boxShadow: `0 0 0 1px ${(t.vars || t).palette.divider}`,
            '&:focus-within': { boxShadow: `0 0 0 1px ${(t.vars || t).palette.primary.main}` },
          })}
        >
          <Box
            component={TextareaAutosize}
            minRows={1}
            maxRows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={turns.length ? 'Ask a follow-up' : 'Ask anything about Convertlyft'}
            aria-label="Ask about Convertlyft"
            sx={(t) => ({
              display: 'block',
              width: '100%',
              // The autosizer owns the height; a drag handle would fight it.
              resize: 'none',
              border: 'none',
              // ZERO, BECAUSE THE AUTOSIZER CHARGES FOR PADDING TWICE. It
              // measures a shadow twin with `scrollHeight`, which already
              // includes padding, then adds the padding again under
              // `box-sizing: border-box`. With the UA's default 2px the field
              // settles 4px off a whole number of lines and the ceiling lands
              // 4px past eight of them. The box around it carries the inset.
              p: 0,
              outline: 'none',
              bgcolor: 'transparent',
              font: 'inherit',
              fontSize: 16,
              lineHeight: '24px',
              color: 'text.primary',
              caretColor: (t.vars || t).palette.primary.main,
              '&::placeholder': { color: (t.vars || t).palette.text.faint },
            })}
          />
          <Stack direction="row" sx={{ alignItems: 'center', mt: 1, gap: 1 }}>
            <Button size="small" component="a" href="/api/auth/google/start" target="_top" variant="text" sx={{ px: 1 }}>
              Sign in
            </Button>
            <Typography variant="caption" sx={{ color: 'text.faint' }}>
              <Typography component="a" href="/start" target="_top" variant="caption" sx={{ color: 'text.secondary' }}>
                Start
              </Typography>
            </Typography>
            <Box sx={{ flexGrow: 1 }} />
            {busy ? (
              <IconButton size="small" aria-label="Stop waiting for this answer" onClick={() => abortRef.current?.abort()} sx={{ width: 32, height: 32, bgcolor: 'text.primary', color: 'background.paper' }}>
                <StopRoundedIcon sx={{ fontSize: 18 }} />
              </IconButton>
            ) : (
              <IconButton
                size="small"
                aria-label="Send"
                disabled={!text.trim()}
                onClick={() => ask(text)}
                sx={{ width: 32, height: 32, bgcolor: 'primary.main', color: 'primary.contrastText', '&:hover': { bgcolor: 'primary.dark' }, '&:disabled': { bgcolor: 'action.disabledBackground' } }}
              >
                <ArrowUpwardRoundedIcon sx={{ fontSize: 18 }} />
              </IconButton>
            )}
          </Stack>
        </Box>
      </Box>
    </>
  );
}

GuideChat.propTypes = { header: PropTypes.node };
