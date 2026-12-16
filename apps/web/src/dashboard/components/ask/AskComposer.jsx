import * as React from 'react';
import PropTypes from 'prop-types';
import { ComposerPrimitive, ThreadPrimitive } from '@assistant-ui/react';
import { styled } from '@mui/material/styles';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import ArrowUpwardRoundedIcon from '@mui/icons-material/ArrowUpwardRounded';
import ArticleOutlinedIcon from '@mui/icons-material/ArticleOutlined';
import LanguageRoundedIcon from '@mui/icons-material/LanguageRounded';

// The composer — one rounded field with a hairline ring, the send circle in
// its corner, Stop taking the circle's seat while a turn runs. Enter sends,
// Shift+Enter breaks the line, and `/` from anywhere on the page puts the
// caret here.
//
// THE ROW UNDER THE FIELD STATES THE SCOPE, on one baseline with send at its
// right end: the site this question will be asked about, and — where the
// surface was opened from a page — that page, which is the same context the
// runtime reports to the server. There is no attach button and no model
// picker in this product, and neither is invented to fill the row. The
// keyboard hint is microcopy on focus, not a permanent line.
//
// THE STARTERS ARE PROSE, AND THE FIELD HOLDS STILL. They were MUI Chips,
// which this theme sets in 11px mono — the figure face — so four English
// questions were typeset as identifiers and read as debug output. They are
// body-sans rows now, big enough for a thumb. And the placeholder no longer
// rotates every four seconds: a field that rewrites itself while it is being
// read looks like an unsent draft.
//
// STOP STOPS THE WAITING, AND THE BUTTON ITSELF SAYS SO. The sentence is not
// written here; it is served from `/connect/ask/list` as `stop_line`, so a
// change to what the button does changes what the button says. It rides on the
// control's own title and label rather than as a paragraph under the field:
// text that appears the moment a turn starts pushes the composer up mid-
// thought to explain a button nobody has reached for yet.

/** assistant-ui's textarea, bare inside the field — the FIELD carries the
 *  ring and the focus ring, so the buttons sit inside the same frame. */
const Input = styled(ComposerPrimitive.Input)(({ theme }) => ({
  display: 'block',
  width: '100%',
  minWidth: 0,
  resize: 'none',
  font: 'inherit',
  fontSize: 16,
  lineHeight: '24px',
  color: (theme.vars || theme).palette.text.primary,
  backgroundColor: 'transparent',
  border: 'none',
  padding: 0,
  outline: 'none',
  caretColor: (theme.vars || theme).palette.primary.main,
  '&::placeholder': { color: (theme.vars || theme).palette.text.faint },
  '&:disabled': { color: (theme.vars || theme).palette.text.disabled },
}));

/** The scope of the question, at the left end of the send row. A glyph in
 *  front gives it the weight of the other things on that row; without one it
 *  sat there as a stray tag beside a filled circle.
 *
 *  IT WEARS NO CHEVRON, AND THAT IS THE POINT (2026-08-30). It carried one for
 *  the same reason — weight — and pressing it did nothing, which is the one
 *  state worse than a plain label: the reader is told there is a choice here
 *  and finds out otherwise by pressing. This pill STATES the scope; the
 *  workspace is switched by the picker in the sidebar, which owns the roster
 *  and the route. A second switch here would mean a second /workspaces fetch
 *  and a second way to write ?ws=, in a component the embedded widget also
 *  renders — where there is no roster and no hash route to switch. If this
 *  ever does open a menu the chevron comes back with it; ask-surface.test.ts
 *  holds the rule as an implication, not a ban. */
function ScopePill({ children, icon }) {
  return (
    <Stack
      component="span"
      direction="row"
      sx={{
        alignItems: 'center',
        gap: 0.5,
        minWidth: 0,
        fontSize: 12,
        lineHeight: '18px',
        color: 'text.secondary',
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: '999px',
        px: 1,
        py: '2px',
        maxWidth: { xs: 150, sm: 240 },
      }}
    >
      {icon}
      <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {children}
      </Box>
    </Stack>
  );
}

ScopePill.propTypes = { children: PropTypes.node, icon: PropTypes.node };

/** 14px, the size of the 12px text it stands beside. */
const PILL_GLYPH = { fontSize: 14, flexShrink: 0 };

/** The empty screen offers FOUR starters, always.
 *
 *  `suggestQuestions` (internals/chatRouter.js) offers only what THIS
 *  workspace already has rows for — rightly, because a question that comes
 *  back empty is worse than no question at all — so a thin or brand-new
 *  workspace arrives here with one starter, or none. One row under the field
 *  is not an offer, it is a leftover.
 *
 *  These four are the padding, and every one of them is a question this
 *  assistant can answer on any workspace, because each is served by a reading
 *  that runs whatever the rows say — including the honest "nothing recorded
 *  yet". Diagnostic, comparison, what changed this week, and whether the tag
 *  is sending anything at all. */
const STARTERS = [
  { surface: null, text: 'What is broken on the site right now?' },
  { surface: null, text: 'Which traffic sources actually convert?' },
  { surface: null, text: 'What changed on this site in the last seven days?' },
  { surface: null, text: 'Is the Convertlyft tag installed and sending events?' },
];

const STARTER_COUNT = 4;

/** The offered starters, deduplicated, topped up to four, and cut to four.
 *
 *  TWO REPORT LINES ARE ONE OFFER. The runtime appends one per channel — a
 *  weekly SEO report and a weekly paid-media report — and side by side in a
 *  two-column grid they read as the same row printed twice, which is the one
 *  thing four boxes must not do. The first is kept; the rest of the set is
 *  spent on something a person would ask instead. */
function fourStarters(offered) {
  const out = [];
  const seen = new Set();
  let hasReport = false;
  for (const s of offered ?? []) {
    const text = s?.text;
    if (!text || seen.has(text)) continue;
    if (/\breport\b/i.test(text)) {
      if (hasReport) continue;
      hasReport = true;
    }
    seen.add(text);
    out.push(s);
    if (out.length === STARTER_COUNT) return out;
  }
  for (const s of STARTERS) {
    if (seen.has(s.text)) continue;
    seen.add(s.text);
    out.push(s);
    if (out.length === STARTER_COUNT) break;
  }
  return out;
}

/** True when the key event came from somewhere that already types. */
function inEditable(target) {
  if (!target || typeof target.closest !== 'function') return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]'));
}

export default function AskComposer({ disabled, disabledReason, stopLine, suggestions, onSuggest, busy, siteName, pageLabel, placeholder: asked, followUp, autoFocus }) {
  const inputRef = React.useRef(null);
  const [focused, setFocused] = React.useState(false);

  // ONE PROMPT, HELD STILL. The starters the server offers are rendered under
  // the field, where they can be read and pressed; cycling them through the
  // placeholder as well made the field look like it held an unsent draft.
  // AND IT DOES NOT SAY THE SITE'S NAME A THIRD TIME. On the empty screen the
  // headline asks what you want to know about <site> and the scope pill states
  // <site>; the field said "Ask anything about <site>" under both of them —
  // the same proper noun three times inside 150px, with the one thing there is
  // to act on spending its line restating the headline. It shows a question a
  // person could actually send instead.
  // D15 — inside a project the composer says what it is about, so a question
  // typed there reads as a question about that work rather than about the site.
  let placeholder = asked ?? 'e.g. which page lost the most visitors last week?';
  if (followUp) placeholder = 'Ask a follow-up';
  if (disabled) placeholder = disabledReason;
  // The server's sentence, on the control it describes.
  const stopHint = stopLine ? `Stop waiting for this answer. ${stopLine}` : 'Stop waiting for this answer';

  // `/` from anywhere on the page — the Perplexity convention (BAR.md §1).
  React.useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || inEditable(e.target)) return;
      if (!inputRef.current) return;
      e.preventDefault();
      inputRef.current.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <Stack sx={{ gap: 1, pt: 1 }}>
      <ComposerPrimitive.Root style={{ display: 'block' }}>
        {/* ON A PHONE THE BOX IS THE FIELD, NOT A FRAME AROUND ONE. Judged
            blind at 390px: a band of dead space sat between the placeholder
            line and the scope/send row, and the box stood taller than the
            answer above it. The gap under the field closes below `sm` and the
            box's own padding is cut; from `sm` up nothing moves. */}
        <Box
          sx={(t) => ({
            bgcolor: 'background.paper',
            borderRadius: '16px',
            px: 2,
            pt: { xs: 0.75, sm: 1.5 },
            pb: { xs: 0.5, sm: 1 },
            boxShadow: `0 0 0 1px ${(t.vars || t).palette.divider}, 0 1px 4px rgba(16,24,40,0.04)`,
            transition: 'box-shadow 150ms ease-out',
            '&:focus-within': { boxShadow: `0 0 0 1px ${(t.vars || t).palette.primary.main}, 0 0 0 4px ${(t.vars || t).palette.primary.light}33` },
          })}
        >
          <Input
            ref={inputRef}
            minRows={1}
            maxRows={8}
            autoFocus={autoFocus}
            placeholder={placeholder}
            aria-label={followUp ? 'Ask a follow-up' : 'Message Convertlyft about this site'}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
          />
          <Stack direction="row" sx={{ alignItems: 'center', mt: { xs: 0, sm: 1 }, gap: 0.75 }}>
            {siteName ? (
              <ScopePill icon={<LanguageRoundedIcon sx={PILL_GLYPH} />}>{siteName}</ScopePill>
            ) : null}
            {pageLabel ? (
              <ScopePill icon={<ArticleOutlinedIcon sx={PILL_GLYPH} />}>{`looking at ${pageLabel}`}</ScopePill>
            ) : null}
            <Box sx={{ flexGrow: 1 }} />
            {focused ? (
              <Typography
                variant="caption"
                sx={{ color: 'text.faint', fontSize: 11, display: { xs: 'none', sm: 'block' } }}
              >
                Enter to send · Shift+Enter for a new line
              </Typography>
            ) : null}
            <ThreadPrimitive.If running>
              <ComposerPrimitive.Cancel asChild>
                <IconButton
                  size="small"
                  title={stopHint}
                  aria-label={stopHint}
                  sx={{
                    width: 44,
                    height: 44,
                    borderRadius: '50%',
                    bgcolor: 'text.primary',
                    color: 'background.paper',
                    '&:hover': { bgcolor: 'text.secondary' },
                  }}
                >
                  <StopRoundedIcon sx={{ fontSize: 20 }} />
                </IconButton>
              </ComposerPrimitive.Cancel>
            </ThreadPrimitive.If>
            <ThreadPrimitive.If running={false}>
              <ComposerPrimitive.Send asChild>
                <IconButton
                  size="small"
                  aria-label="Send"
                  sx={{
                    width: 44,
                    height: 44,
                    // A FILLED CIRCLE IN BOTH STATES, AND A DECIDED ONE. It
                    // used to grey out into the field with nothing to send — a
                    // grey arrow in a grey square — so round 3 kept it filled
                    // at `opacity: 0.4`. Judged blind again: washed-out blue on
                    // paper is what a DISABLED control looks like, on a desktop
                    // and at 390px alike. It takes the ink Stop already takes,
                    // so the one seat is one control in two states, and its
                    // resting dim is raised to 0.7: quieter than armed, never
                    // drained.
                    borderRadius: '50%',
                    bgcolor: 'text.primary',
                    color: 'background.paper',
                    '&:hover': { bgcolor: 'text.secondary' },
                    '&:disabled': { bgcolor: 'text.primary', color: 'background.paper', opacity: 0.7 },
                  }}
                >
                  <ArrowUpwardRoundedIcon sx={{ fontSize: 20 }} />
                </IconButton>
              </ComposerPrimitive.Send>
            </ThreadPrimitive.If>
          </Stack>
        </Box>
      </ComposerPrimitive.Root>

      {/* Starters, only while the conversation is empty — once it has begun
          they would be furniture. A workspace-derived one carries the surface
          the server checks against what was ever measured; the padding carries
          none, because the readings behind those four run on any workspace.
          One column on a phone, TWO from `sm` up — a wrapping row left the
          empty screen a ragged single file down the left of a wide page — and
          44px tall either way. */}
      <ThreadPrimitive.Empty>
        <Box
          sx={{
            pt: 0.5,
            gap: 1,
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' },
            alignItems: 'stretch',
          }}
        >
          {fourStarters(suggestions).map((suggestion) => (
            <ButtonBase
              key={suggestion.text}
              disabled={disabled || busy}
              onClick={() => onSuggest(suggestion.text, suggestion.surface ?? null)}
              sx={{
                width: '100%',
                minHeight: 44,
                px: 1.75,
                py: 1,
                justifyContent: 'flex-start',
                textAlign: 'left',
                // The body face, at reading size: these are questions, not
                // identifiers, and the theme's chip is the identifier face.
                fontFamily: 'inherit',
                fontSize: 15,
                lineHeight: '20px',
                color: 'text.primary',
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: '12px',
                transition: 'background-color 150ms ease-out',
                '&:hover': { bgcolor: 'action.hover' },
                '&.Mui-disabled': { color: 'text.disabled' },
              }}
            >
              {suggestion.text}
            </ButtonBase>
          ))}
        </Box>
      </ThreadPrimitive.Empty>

      {/* Gated, not silently 401'd. */}
      {disabled ? (
        <Typography variant="caption" sx={{ color: 'text.secondary', textAlign: 'center' }}>
          {disabledReason}
        </Typography>
      ) : null}
    </Stack>
  );
}

AskComposer.propTypes = {
  autoFocus: PropTypes.bool,
  busy: PropTypes.bool,
  disabled: PropTypes.bool,
  disabledReason: PropTypes.string,
  followUp: PropTypes.bool,
  onSuggest: PropTypes.func.isRequired,
  placeholder: PropTypes.string,
  pageLabel: PropTypes.string,
  siteName: PropTypes.string,
  stopLine: PropTypes.string,
  suggestions: PropTypes.array,
};
