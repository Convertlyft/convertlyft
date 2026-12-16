import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { EVIDENCE_WORDS, readingRowId } from './AskAnswer';
import { WIDE_SLAB } from './AskContext';

// WHAT AN ANSWER IS MADE OF — the readings column, split out of AskMessage.jsx
// at the repo's 500-line ceiling (R4 / D8a, 2026-09-24), along the seam that
// was already there: everything here is the EVIDENCE half of a turn, and
// nothing in it knows what a message is.
//
// It renders in two places and they are the same component: a sticky column
// beside the prose in a thread wide enough for both, and the second of two
// tabs in one that is not. The tab strip itself belongs to the message, since
// it switches between the two halves.

const mono = (theme) => theme.typography.fontFamilyMono;

/** The shared context of a set of readings, stated once when every row agrees. */
function commonContext(rows) {
  const one = (pick) => {
    const values = [...new Set(rows.map(pick).filter(Boolean))];
    return values.length === 1 ? values[0] : null;
  };
  return { window: one((r) => r.window ?? null), evidence: one((r) => r.evidence), tool: one((r) => r.tool) };
}

/** A reading's value is a FIGURE when it reads as one: a number, with the
 *  separators, decimal and sign a rendered figure carries. Everything else is
 *  TEXT — "not sending", "checkout · step 3" — and text has to be allowed to
 *  wrap.
 *
 *  THIS EXISTS BECAUSE THE FIXED SLOT WAS A BUG. Round 6 gave the value an
 *  84px column with `whiteSpace: 'nowrap'`, so that the rail would have a
 *  column of figures to read down. Judged blind in round 7 the rail printed
 *  "not sending y" — a text value cut off mid-word by its own slot. A clipped
 *  fact in the evidence panel destroys the credibility the panel exists to
 *  build, so the slot is INVERTED, not kept: a figure still gets its
 *  right-aligned tabular column, and a sentence gets a line of its own. */
function isFigure(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  return /^[-+]?[\d,]+(\.\d+)?$/.test(String(value ?? '').trim());
}

/** The legend's line: under the header, above the rows it describes, and one
 *  line — it rode the header's own baseline in a wrapping row, where on a
 *  320px pane it broke and left an orphaned fragment above everything. */
const LEGEND_LINE = {
  display: 'block',
  px: 0.75,
  pb: 0.5,
  color: 'text.secondary',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

/** One reading: its name on the left, and what it read on the right — or, when
 *  what it read is a sentence rather than a figure, on the line below. No rule
 *  between rows: the rhythm is the height, and a hairline every 26px is a
 *  second one arguing with it. */
function ReadingRow({ c, shared, flash, turnId }) {
  const own = [
    shared.window ? null : c.window,
    shared.evidence ? null : EVIDENCE_WORDS[c.evidence] ?? c.evidence,
  ].filter(Boolean);
  const label = `${c.label}${own.length ? ` · ${own.join(' · ')}` : ''}`;
  const value = `${c.value}${c.unit === 'percent' ? '%' : c.unit === 'ms' ? ' ms' : ''}`;
  return (
    <Box
      id={readingRowId(turnId, c.id)}
      sx={{
        // The pane has no frame to be inset from any more; the small pad is
        // there so the flash of a jumped-to row is not flush with the label.
        px: 0.75,
        minHeight: 26,
        // A GRID, NOT A FLEX ROW, because a text value needs a second line to
        // fall to and a flex row has nowhere to put one. The value column is
        // `auto`, so it takes exactly the figure it holds and collapses to
        // nothing when the value has gone to its own line.
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) auto',
        columnGap: 1,
        // Centred, not on the baseline: a clamped label is an overflow box,
        // and an overflow box's baseline is its bottom edge — which would
        // drop every label a few pixels below the figure beside it.
        alignItems: 'center',
        bgcolor: flash ? 'action.selected' : 'transparent',
        transition: 'background-color 600ms ease-out',
      }}
    >
      {/* A ROW THAT NAMES A RECORD IS A WAY IN (2026-08-31). The href is built
          server-side in `ask-links.ts` and is null for a figure, which is the
          [removed when published: a note that named a real site or a private business detail]
          exactly as it always did for those. Where there IS a record, the
          label becomes the way to open it, because the alternative measured on
          production was Ask telling the owner in prose to go and find a filter
          that does not exist. */}
      <Typography
        variant="caption"
        component={c.href ? 'a' : 'span'}
        href={c.href || undefined}
        title={label}
        sx={{
          color: 'text.secondary',
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          ...(c.href
            ? {
                textDecoration: 'none',
                cursor: 'pointer',
                '&:hover': { color: 'text.primary', textDecoration: 'underline' },
              }
            : {}),
        }}
      >
        {label}
      </Typography>
      {isFigure(c.value) ? (
        <Typography
          variant="caption"
          sx={(t) => ({
            textAlign: 'right',
            fontFamily: mono(t),
            fontVariantNumeric: 'tabular-nums',
            color: 'text.primary',
          })}
        >
          {value}
        </Typography>
      ) : (
        /* A SENTENCE GETS THE WHOLE MEASURE, on the line under its own label.
           In the round-6 slot it was cut mid-word — the rail printed "not
           sending y" — and a fact clipped in the evidence panel is worse than
           no panel. */
        <Typography
          variant="caption"
          sx={{ gridColumn: '1 / -1', color: 'text.primary', overflowWrap: 'anywhere' }}
        >
          {value}
        </Typography>
      )}
    </Box>
  );
}

ReadingRow.propTypes = {
  c: PropTypes.object.isRequired,
  flash: PropTypes.bool,
  shared: PropTypes.object.isRequired,
  turnId: PropTypes.string,
};

/**
 * THE RECEIPT. On a wide screen a pane beside the answer, always open; below
 * 1200px a disclosure the action bar's "N readings" pill opens. A figure
 * clicked in the prose scrolls to its row here and lights it.
 *
 * ONE RHYTHM. Rows are still grouped by the reading that produced them, and
 * each group still says its shared context once — but the caption says the
 * WINDOW and the EVIDENCE only. The tool's identifier used to lead it, and an
 * owner reading `cvl_kpi` in a column of findings is reading our debugger.
 * Under the caption the rows are bare: label left, figure right, one height,
 * no rule between them.
 *
 * AND IT IS A MARGIN NOTE, NOT A SLAB. Round 3 gave it a border, a tinted
 * fill and `flexGrow: 1` so it would run the height of the prose beside it and
 * close the void a short pane left. Judged blind, three critics counted the
 * result independently: 300–400px of empty box under the last reading, because
 * a two-reading answer cannot fill a grid row a twelve-paragraph answer sets.
 * A note in a margin has no frame and no ground — it hugs its rows, starts at
 * the top of the pair, and sticks there while the prose scrolls past it.

 *
 * ONE LEGEND WHEN EVERY GROUP AGREES. The window and the evidence sentence are
 * printed once beside the "N readings" header when no group disagrees with
 * another — the same fold the share page does in `readingsHtml`
 * (staging/api/s/[token].mjs) — and per-group captions are dropped with it.
 */
function Readings({ citations, turnId, open, onOpen }) {
  const [flash, setFlash] = React.useState(null);
  const rows = React.useMemo(() => {
    const seen = new Map();
    for (const c of citations ?? []) if (!seen.has(c.id)) seen.set(c.id, c);
    return [...seen.values()];
  }, [citations]);
  const groups = React.useMemo(() => {
    const byTool = new Map();
    for (const c of rows) {
      const key = c.tool ?? '';
      if (!byTool.has(key)) byTool.set(key, []);
      byTool.get(key).push(c);
    }
    return [...byTool.entries()].map(([tool, list]) => ({ tool, rows: list, shared: commonContext(list) }));
  }, [rows]);
  // Each group's shared sentence, and — when every group says the same one —
  // the single legend that replaces all of them.
  const captions = React.useMemo(
    () =>
      groups.map((g) =>
        [g.shared.window, g.shared.evidence ? EVIDENCE_WORDS[g.shared.evidence] ?? g.shared.evidence : null]
          .filter(Boolean)
          .join(' · '),
      ),
    [groups],
  );
  const legend = captions.length && new Set(captions).size === 1 ? captions[0] : '';

  React.useEffect(() => {
    const onJump = (e) => {
      if (e.detail?.turnId !== turnId) return;
      onOpen();
      setFlash(e.detail.id);
      window.setTimeout(() => {
        document.getElementById(readingRowId(turnId, e.detail.id))?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }, 0);
      window.setTimeout(() => setFlash(null), 1400);
    };
    window.addEventListener('cvl-ask-reading', onJump);
    return () => window.removeEventListener('cvl-ask-reading', onJump);
  }, [onOpen, turnId]);

  if (!rows.length) return null;
  return (
    <Box
      sx={{
        display: open ? 'block' : 'none',
        [WIDE_SLAB]: {
          display: 'block',
          gridColumn: 2,
          gridRow: '1 / span 2',
          alignSelf: 'start',
          position: 'sticky',
          top: 8,
          mt: 0,
        },
        // It hugs its rows and holds its place: the note starts level with the
        // first line of the answer and follows it down, rather than stretching
        // to the height of a grid row it cannot fill.
        //
        // AND THAT IS THE WIDE SLAB'S BEHAVIOUR ALONE. In a thread too narrow
        // for two columns there is no column beside the prose to be a margin
        // note IN — the pane is a disclosure in the flow under the answer — so
        // sticking it detached it from the rows it belongs to and left it
        // bleeding out as a clipped rounded edge behind the docked composer.
        // Judged blind, round 6: the phone lost on it. Narrow, it sits in
        // normal flow.
        mt: 1,
      }}
      aria-label="Readings"
    >
      <Typography variant="caption" sx={(t) => ({ display: 'block', px: 0.75, pb: 0.25, color: 'text.secondary', fontFamily: mono(t), fontSize: 11, letterSpacing: '0.04em', textTransform: 'uppercase' })}>
        {rows.length === 1 ? '1 reading' : `${rows.length} readings`}
      </Typography>
      {/* THE LEGEND IS ONE DATED LINE, UNDER THE HEADER AND OVER THE ROWS IT
          DESCRIBES. It shared the header's baseline in a wrapping row, so on
          the 320px pane "last 7 days · counted from this site's own events"
          broke after the header and left an orphaned fragment sitting ABOVE
          everything it was qualifying. */}
      {legend ? (
        <Typography variant="caption" title={legend} sx={LEGEND_LINE}>
          {legend}
        </Typography>
      ) : null}
      <Box>
        {groups.map((g, gi) => (
          <Box
            key={g.tool || gi}
            sx={{ py: 0.75, borderTop: gi === 0 ? 'none' : '1px solid', borderColor: 'divider' }}
          >
            {legend || !captions[gi] ? null : (
              <Typography variant="caption" sx={{ display: 'block', px: 0.75, pb: 0.25, color: 'text.secondary' }}>
                {captions[gi]}
              </Typography>
            )}
            {g.rows.map((c) => (
              <ReadingRow key={c.id} c={c} shared={g.shared} flash={flash === c.id} turnId={turnId} />
            ))}
          </Box>
        ))}
      </Box>
    </Box>
  );
}

Readings.propTypes = {
  citations: PropTypes.array,
  onOpen: PropTypes.func.isRequired,
  open: PropTypes.bool.isRequired,
  turnId: PropTypes.string,
};

export default Readings;
