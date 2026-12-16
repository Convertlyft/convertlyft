import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import { blocksFrom } from '../../../../answer-blocks.mjs';

// CVL-770 (app UX review, 3 Nov, pitch-critical): the pane showed an answer's list markup as written ("- **Traffic.**
// 61 people…"). The full view's one parser (answer-blocks.mjs, DESIGN v2 D8: a lead line, `- ` items, `**bold**`,
// `##` headings, nothing else) reads it here too, drawn as React elements, never innerHTML. The pane's answer is the
// server's text with its figures already in it (ask_turns.answer), so it has text runs only, no cite runs.

function Runs({ runs }) {
  return runs.map((r, i) => (r.t === 'b' ? <strong key={i}>{r.s}</strong> : <React.Fragment key={i}>{r.s}</React.Fragment>));
}
Runs.propTypes = { runs: PropTypes.array.isRequired };

export default function AskPaneAnswer({ text }) {
  const groups = React.useMemo(() => {
    const out = [];
    for (const block of blocksFrom([], text)) {
      const last = out[out.length - 1];
      if (block.type === 'li' && last?.type === 'ul') last.items.push(block);
      else out.push(block.type === 'li' ? { type: 'ul', items: [block] } : block);
    }
    return out;
  }, [text]);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, whiteSpace: 'normal' }}>
      {groups.map((g, i) => {
        if (g.type === 'ul') {
          return (
            <Box key={i} component="ul" sx={{ m: 0, pl: 2.5, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
              {g.items.map((item, j) => <li key={j}><Runs runs={item.runs} /></li>)}
            </Box>
          );
        }
        if (g.type === 'h2' || g.type === 'h3') {
          return <Box key={i} component={g.type === 'h2' ? 'h3' : 'h4'} sx={{ m: 0, fontSize: 'inherit', fontWeight: 650 }}><Runs runs={g.runs} /></Box>;
        }
        return <Box key={i} component="p" sx={{ m: 0 }}><Runs runs={g.runs} /></Box>;
      })}
    </Box>
  );
}

AskPaneAnswer.propTypes = { text: PropTypes.string.isRequired };
