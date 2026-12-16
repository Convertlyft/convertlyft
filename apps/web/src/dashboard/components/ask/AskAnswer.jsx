import * as React from 'react';
import { EVIDENCE_WORDS as SHARED_EVIDENCE_WORDS } from '../../internals/evidence';
import PropTypes from 'prop-types';
import { useMessagePartText, useSmooth } from '@assistant-ui/react';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { blocksFrom } from '../../../../answer-blocks.mjs';
import { AskLinkContext, useAsk, useTurn } from './AskContext';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';

// The answer, as blocks.
//
// ONE PARSER, TWO EMITTERS (DESIGN v2 D8). `answer-blocks.mjs` reads the
// line grammar — `## `/`### ` headings, `- ` items, `**bold**` — off the
// server's ordered parts; this file draws the blocks it returns, and the
// public share page emits HTML from the same blocks. Nothing here interprets
// text: a run is printed as the characters it holds, so a hostile page title
// in the model's prose is a hostile page title in a <p>, not markup.
//
// EVERY FIGURE IS A CITE RUN. The model cannot type a numeral (the gate in
// apps/connect-server/lib/ask-gate.ts withholds an answer that tries); each
// number on the page is a value the server rendered. HOW it was come by —
// measured, indexed, or estimated by a model — is said in the card the figure
// opens and again on its Readings row, not a second time inside the run: a
// four-word chip in the middle of a sentence broke the line it was part of.
// The receipt is one click away in the Readings pane, never gone.

/** How the number was come by, in the owner's words. Same vocabulary the
 *  findings surfaces use, so one word never means two things across the app. */
export const EVIDENCE_WORDS = {
  // The closed three come from `internals/evidence.js`. They used to be typed
  // here, and this copy said `indexed` meant "read from our records for this
  // site" while two other copies said "read from what the search index
  // reports" — one class, two meanings, depending which room you were in.
  ...SHARED_EVIDENCE_WORDS,
  // SAID PLAINLY, because the whole point of this class is that the reader
  // should trust it less. Not "advanced query" or any other flattering word: a
  // figure from here answers a question nobody wrote a reader for, and the
  // definition behind it was chosen by the assistant rather than by us.
  // `exploratory` is this surface's own — nothing else can produce it.
  exploratory: 'explored on request — not a checked reading',
};

/** The room a reading can be looked at in full. Tools with no page of their own
 *  (recall, remember, connections, install_verify, github_access) get none. */
function roomForTool(tool) {
  if (!tool) return null;
  if (tool === 'cvl_kpi') return { page: 'home', name: 'Home' };
  if (tool === 'cvl_sessions_summary') return { page: 'sessions', name: ROOMS.sessions.menu };
  if (tool === 'cvl_issues_list' || tool === 'cvl_issue_detail') return { page: 'errors', name: 'Errors' };
  if (tool === 'cvl_funnels_list') return { page: 'funnels', name: 'Funnels' };
  if (tool === 'cvl_replays_list') return { page: 'replays', name: 'Replays' };
  if (tool.startsWith('cvl_seo_')) return { page: 'seo', name: 'SEO' };
  if (tool === 'cvl_todos_list' || tool === 'cvl_proposals_list') return { page: 'insights', name: ROOMS.insights.menu };
  return null;
}

/** Where a reading can be looked at in full, on the site the answer is about (no ws would open the default site). */
export function pageForTool(tool, ws) {
  const room = roomForTool(tool);
  return room && { hash: `#/${room.page}?ws=${encodeURIComponent(ws ?? '')}`, name: room.name };
}

/** The DOM id of a reading's row in the Readings pane. */
export const readingRowId = (turnId, citeId) => `ask-reading-${turnId}-${citeId}`;

/** The runs a reveal of `n` characters has reached. A figure appears whole
 *  the moment its first character is due — half a number is a wrong number. */
function cutParts(parts, n) {
  const out = [];
  let seen = 0;
  for (const part of parts) {
    if (seen >= n) break;
    const len = String(part.s ?? '').length;
    if (part.t === 'cite' || seen + len <= n) out.push(part);
    else out.push({ t: 'text', s: String(part.s).slice(0, n - seen) });
    seen += len;
  }
  return out;
}

const mono = (t) => t.typography.fontFamilyMono;

/** The figure, its evidence chip, and the card behind it. */
function CiteChip({ run, citation, turnId }) {
  const links = React.useContext(AskLinkContext);
  const ask = useAsk();
  // WHICH FIGURE THIS CARD BELONGS TO IS SAID ON THE FIGURE. The underline
  // held `divider` whatever was on screen, so in a paragraph carrying four
  // figures an open card was joined to its number by nothing at all.
  const [cardOpen, setCardOpen] = React.useState(false);
  const evidence = citation?.evidence ?? null;
  const page = pageForTool(citation?.tool, ask?.ws);
  const scrollToRow = () => {
    window.dispatchEvent(new CustomEvent('cvl-ask-reading', { detail: { turnId, id: run.id } }));
  };
  const card = citation ? (
    <Box sx={{ p: 0.5, maxWidth: 300 }}>
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
        {citation.label}
      </Typography>
      <Typography sx={(t) => ({ fontFamily: mono(t), fontSize: 15, fontWeight: 600, fontVariantNumeric: 'tabular-nums' })}>
        {citation.value}
        {citation.unit === 'percent' ? '%' : citation.unit === 'ms' ? ' ms' : ''}
      </Typography>
      {evidence ? (
        <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: 'text.secondary' }}>
          {EVIDENCE_WORDS[evidence] ?? evidence}
        </Typography>
      ) : null}
      {citation.window ? (
        <Typography variant="caption" sx={(t) => ({ display: 'block', color: 'text.secondary', fontFamily: mono(t), fontSize: 11 })}>
          {citation.window}
        </Typography>
      ) : null}
      {page ? (
        <Typography
          component="a"
          href={links.hrefFor(page.hash)}
          target={links.target}
          variant="caption"
          sx={{ display: 'inline-block', mt: 0.75, color: 'primary.main', fontWeight: 600, textDecoration: 'none', '&:hover': { textDecoration: 'underline' } }}
        >
          {`Open in ${page.name} →`}
        </Typography>
      ) : null}
    </Box>
  ) : null;

  // A RUN, NOT A BADGE. The figure is set at the paragraph's own size on the
  // paragraph's own baseline, and the only mark it carries is an underline —
  // which takes no space, so the line's leading is unchanged and the full stop
  // after a figure stays against its last digit.
  const chip = (
    <Box
      component="button"
      type="button"
      onClick={scrollToRow}
      aria-label={citation ? `${citation.label}: ${run.s}. Show this reading` : `${run.s}. Show this reading`}
      sx={(t) => ({
        display: 'inline',
        m: 0,
        p: 0,
        font: 'inherit',
        color: 'text.primary',
        bgcolor: 'transparent',
        border: 'none',
        cursor: 'pointer',
        verticalAlign: 'baseline',
        lineHeight: 'inherit',
        // R4 — ORDINARY TEXT, NOT CODE. A monospace, tabular figure in the
        // middle of a sentence reads as a log line, and an answer built out of
        // them reads as a machine talking to itself. The underline stays: the
        // figure is still a link to the reading it came from, and that promise
        // is the one thing about it that must stay visible.
        fontSize: '1em',
        fontWeight: 600,
        textDecoration: 'underline',
        textDecorationThickness: '1px',
        textUnderlineOffset: '3px',
        textDecorationColor: cardOpen ? (t.vars || t).palette.primary.main : (t.vars || t).palette.divider,
        '&:hover, &:focus-visible': {
          textDecorationColor: (t.vars || t).palette.primary.main,
          outline: 'none',
        },
        '&:focus-visible': { borderRadius: '4px', boxShadow: `0 0 0 2px ${(t.vars || t).palette.primary.main}` },
      })}
    >
      {run.s}
    </Box>
  );
  if (!card) return chip;
  // ANCHORED TO THE FIGURE IT EXPLAINS, AND OPENED IN THE GUTTER. It opened
  // above the run first, which put it ~180px up the page over the question
  // bubble; then below it, which — judged blind, round 6 — dropped it straight
  // onto the following bullet and swallowed that bullet's bold lead-in. Below
  // a figure is the rest of the sentence the figure is in, so there is no
  // room there to take. The prose has a margin: the readings column at lg and
  // the page's own at every width. The card opens into it (`right-start`),
  // falls back to the other margin, and only then to the room above.
  //
  // AND IT IS A CARD, NOT A STICKER. A 1px `divider` outline with no depth
  // read as something pasted flat on the page. The edge is the FIRST LAYER of
  // a real soft shadow now — so `background.paper` is still edged in dark,
  // where a shadow cannot be seen, without being a hairline rectangle in
  // light.
  return (
    <Tooltip
      title={card}
      placement="right-start"
      arrow
      enterDelay={150}
      onOpen={() => setCardOpen(true)}
      onClose={() => setCardOpen(false)}
      slotProps={{
        popper: {
          modifiers: [
            { name: 'offset', options: { offset: [0, 8] } },
            {
              name: 'flip',
              enabled: true,
              options: { fallbackPlacements: ['left-start', 'top'], padding: 8 },
            },
          ],
        },
        arrow: {
          sx: { color: 'background.paper', '&::before': { border: '1px solid', borderColor: 'divider' } },
        },
        tooltip: {
          sx: (t) => ({
            bgcolor: 'background.paper',
            color: 'text.primary',
            borderRadius: '8px',
            boxShadow: `0 0 0 1px ${(t.vars || t).palette.divider}, ${(t.vars || t).shadows[8]}`,
            p: 1.25,
          }),
        },
      }}
    >
      {chip}
    </Tooltip>
  );
}

CiteChip.propTypes = { citation: PropTypes.object, run: PropTypes.object.isRequired, turnId: PropTypes.string };

function Runs({ runs, byId, turnId }) {
  return runs.map((run, i) => {
    if (run.t === 'cite') return <CiteChip key={i} run={run} citation={byId.get(run.id) ?? null} turnId={turnId} />;
    if (run.t === 'b') {
      return (
        <Box key={i} component="strong" sx={{ fontWeight: 650 }}>
          {run.s}
        </Box>
      );
    }
    return <React.Fragment key={i}>{run.s}</React.Fragment>;
  });
}

const PROSE = { fontSize: 16, lineHeight: '26px' };

/** THE FIRST PARAGRAPH CARRIES THE ANSWER, so it is set one step up. Every
 *  block at one size and one weight is a grey slab with a single way in. */
const LEAD = { fontSize: 18, lineHeight: '28px', fontWeight: 500 };

/** The separator a break replaces. "**Checkout**: 12 people left" becomes two
 *  lines, not a line beginning with a colon. */
function afterLead(runs) {
  const first = runs[0];
  if (!first || first.t !== 'text') return runs;
  const trimmed = first.s.replace(/^[\s:–—-]+/, '');
  return trimmed === '' ? runs.slice(1) : [{ ...first, s: trimmed }, ...runs.slice(1)];
}

/**
 * The blocks, drawn. Consecutive list items share one <ul>. Used by the
 * assistant message (below, with the reveal) and by the anonymous guide chat,
 * which streams its own answers and needs no assistant-ui state.
 */
export function AnswerBlocks({ parts, answer, citations, turnId }) {
  const byId = React.useMemo(() => new Map((citations ?? []).map((c) => [c.id, c])), [citations]);
  const blocks = React.useMemo(() => blocksFrom(parts, answer), [parts, answer]);
  const groups = React.useMemo(() => {
    const out = [];
    for (const block of blocks) {
      const last = out[out.length - 1];
      if (block.type === 'li' && last?.type === 'ul') last.items.push(block);
      else if (block.type === 'li') out.push({ type: 'ul', items: [block] });
      else out.push(block);
    }
    return out;
  }, [blocks]);
  // The first paragraph, wherever it falls — an answer that opens on a heading
  // still has one, and it is still the sentence that carries the finding.
  const leadIndex = React.useMemo(() => groups.findIndex((b) => b.type === 'p'), [groups]);
  return (
    <Box component="span" sx={{ display: 'block' }}>
      {groups.map((block, i) => {
        if (block.type === 'ul') {
          return (
            <Box key={i} component="ul" sx={{ my: 0.75, pl: 3 }}>
              {block.items.map((item, j) => {
                // A bold run at the head of an item is the item's own name.
                // It becomes the line, and the explanation sits under it.
                const named = item.runs[0]?.t === 'b' ? item.runs[0] : null;
                const rest = named ? afterLead(item.runs.slice(1)) : item.runs;
                // THE GAP BELONGS BETWEEN ITEMS, NOT INSIDE ONE. A lead and
                // its own explanation used to be held apart by the same space
                // that separated one item from the next, so three bullets read
                // as six loose lines. The lead is bound to the line under it,
                // and the air moved to the join between items.
                return (
                  <Typography
                    key={j}
                    component="li"
                    sx={{ ...PROSE, pl: 0.5, mb: j === block.items.length - 1 ? 0 : '26px' }}
                  >
                    {named ? (
                      <Box component="strong" sx={{ display: 'block', fontWeight: 650, mb: 0 }}>
                        {named.s}
                      </Box>
                    ) : null}
                    <Runs runs={rest} byId={byId} turnId={turnId} />
                  </Typography>
                );
              })}
            </Box>
          );
        }
        if (block.type === 'h2' || block.type === 'h3') {
          const h2 = block.type === 'h2';
          return (
            <Typography
              key={i}
              component={h2 ? 'h3' : 'h4'}
              sx={{ fontSize: h2 ? 18 : 16, lineHeight: h2 ? '28px' : '24px', fontWeight: 650, letterSpacing: '-0.01em', mt: i === 0 ? 0 : 2, mb: 0.75 }}
            >
              <Runs runs={block.runs} byId={byId} turnId={turnId} />
            </Typography>
          );
        }
        return (
          <Typography
            key={i}
            component="p"
            sx={{ ...(i === leadIndex ? LEAD : PROSE), whiteSpace: 'pre-wrap', mb: 1 }}
          >
            <Runs runs={block.runs} byId={byId} turnId={turnId} />
          </Typography>
        );
      })}
    </Box>
  );
}

AnswerBlocks.propTypes = {
  answer: PropTypes.string,
  citations: PropTypes.array,
  parts: PropTypes.array,
  turnId: PropTypes.string,
};

/**
 * The assistant message's text part: the prose revealed as it streams, cut
 * across the same parts so every figure lands whole. A refusal empties the
 * message's content, so this unmounts and the reveal stops with it.
 */
export default function AskAnswer() {
  const turn = useTurn();
  const part = useMessagePartText();
  const { text } = useSmooth(part, { drainMs: 400 });
  const parts = turn?.parts ?? [];
  const revealed = React.useMemo(() => {
    if (!parts.length) return { parts: [], answer: text };
    const total = parts.reduce((n, p) => n + String(p.s ?? '').length, 0);
    return { parts: text.length >= total ? parts : cutParts(parts, text.length), answer: text };
  }, [parts, text]);
  return <AnswerBlocks parts={revealed.parts} answer={revealed.answer} citations={turn?.citations} turnId={turn?.id} />;
}
