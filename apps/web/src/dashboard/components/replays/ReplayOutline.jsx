import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { readText } from '../../internals/replay-frames';

/**
 * The OUTLINE stage — a structure-only recording, drawn as the layout it holds
 * (Replays redesign, brief change 9; was ReplayStructureStage).
 *
 * Such a recording keeps where things sat and where people clicked, never the
 * words or the look, so text is a grey BAR whose width is its length. Only the
 * page body is drawn: no <head>, meta, link or script rows. Boxes carry no tag
 * or class labels — only plain words for landmarks a person would name (Header,
 * Menu, Main, Form, Button, Link, Picture, Field, Footer). The block a tap
 * landed on is ringed and scrolled into view inside this box, never the page.
 * Nothing here can become markup: every node renders as plain text inside divs.
 */

/** Deeper than this and an outline stops being readable, so it says so. */
const RENDER_MAX_DEPTH = 14;
const SKIP = new Set(['head', 'script', 'noscript', 'style', 'template', 'link', 'meta', 'title', 'svg', 'iframe', 'next-route-announcer']);
const LAND = {
  header: 'Header', nav: 'Menu', main: 'Main', form: 'Form', button: 'Button', a: 'Link',
  img: 'Picture', picture: 'Picture', input: 'Field', select: 'Field', textarea: 'Field', footer: 'Footer',
};

/** The tree as it will be drawn: body only, empty boxes dropped. Pure, so it is memoised per frame. */
function prune(node, depth = 0) {
  if (!node) return null;
  if (node.t === 'text') {
    const text = readText(node.v);
    if (text.masked) return text.length ? { bar: text.length } : null;
    return text.text.trim() ? { text: text.text } : null;
  }
  if (SKIP.has(node.tag) || node.skipped) return null;
  const land = LAND[node.tag] ?? null;
  const pic = node.masked_media ? { w: Math.min(node.w ?? 80, 300), h: Math.min(node.h ?? 40, 140) } : null;
  const field = node.input_type !== undefined;
  const all = node.c ?? [];
  if (depth >= RENDER_MAX_DEPTH && all.length) return { i: node.i, land, deep: all.length };
  const kids = all.map((c) => prune(c, depth + 1)).filter(Boolean);
  if (!kids.length && !land && !pic && !field) return null;
  return { i: node.i, land, pic, field, valueLen: node.value_len ?? 0, kids };
}

const bodyOf = (tree) => (tree?.tag === 'body' ? tree : (tree?.c ?? []).find((n) => n.tag === 'body') ?? tree);

function Box2({ n, frame }) {
  if (n.bar) {
    return (
      <Box
        component="span"
        title="Words not recorded"
        sx={{ display: 'inline-block', maxWidth: '100%', height: '0.7em', width: `${Math.min(n.bar, 60) * 0.42}em`, mr: 0.5, borderRadius: '2px', verticalAlign: 'middle', bgcolor: 'text.primary', opacity: 0.22 }}
      />
    );
  }
  if (n.text !== undefined) return <span>{n.text}</span>;
  const on = frame.cursor?.node === n.i;
  const typing = frame.typing?.node === n.i;
  const filled = n.field ? frame.fills.get(n.i) ?? n.valueLen : 0;
  return (
    <Box
      data-on={on ? 'true' : undefined}
      sx={{
        pl: 1,
        py: '1px',
        borderLeft: '2px solid',
        borderLeftStyle: typing ? 'dashed' : 'solid',
        borderLeftColor: typing ? 'text.primary' : 'divider',
        ...(on ? { bgcolor: 'action.selected', outline: '2px solid', outlineColor: 'text.primary', outlineOffset: '-1px', borderRadius: '4px' } : {}),
      }}
    >
      {n.land && <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>{n.land}</Typography>}
      {n.pic && <Box component="span" sx={{ display: 'block', maxWidth: '100%', width: n.pic.w, height: n.pic.h, borderRadius: '6px', bgcolor: 'text.primary', opacity: 0.08 }} />}
      {n.field && (
        <Box component="span" sx={{ display: 'inline-block', minWidth: '8em', px: 0.75, border: '1px solid', borderColor: 'divider', borderRadius: 1, letterSpacing: 2, opacity: typing ? 1 : 0.6 }}>
          {filled > 0 ? '•'.repeat(Math.min(filled, 32)) : ' '}
        </Box>
      )}
      {n.deep ? (
        <Typography component="span" variant="caption" sx={{ color: 'text.disabled' }}>… more inside, not drawn</Typography>
      ) : (
        (n.kids ?? []).map((k, j) => <Box2 key={k.i ?? `t${j}`} n={k} frame={frame} />)
      )}
    </Box>
  );
}
Box2.propTypes = { frame: PropTypes.object.isRequired, n: PropTypes.object.isRequired };

export default function ReplayOutline({ frame }) {
  const box = React.useRef(null);
  // The drawn tree only changes when the page does: a new baseline or a patch folded in.
  const view = React.useMemo(() => prune(bodyOf(frame.tree)), [frame.baseline_at, frame.patches_applied]); // eslint-disable-line react-hooks/exhaustive-deps
  const on = frame.cursor?.node ?? null;
  React.useEffect(() => {
    const el = box.current?.querySelector('[data-on="true"]');
    if (el && box.current) box.current.scrollTop = Math.max(0, el.offsetTop - box.current.offsetTop - 48);
  }, [on]);
  return (
    <Box
      ref={box}
      role="group"
      aria-label="Outline of the page"
      sx={{
        position: 'relative',
        maxHeight: { xs: 420, sm: 'clamp(240px, calc(100vh - 500px), 520px)' },
        overflow: 'auto',
        p: '8px 8px 8px 4px',
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: '6px',
        bgcolor: 'background.default',
        fontSize: 12,
        lineHeight: 1.6,
      }}
    >
      {view ? (
        <Box2 n={view} frame={frame} />
      ) : (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>No picture of the page had arrived yet at this moment.</Typography>
      )}
    </Box>
  );
}

ReplayOutline.propTypes = { frame: PropTypes.object.isRequired };
