import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Collapse from '@mui/material/Collapse';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded';
import ExpandLessRoundedIcon from '@mui/icons-material/ExpandLessRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import TypeChip from './TypeChip';
import TypeEditMenu from './TypeEditMenu';
import WhyLine from './WhyLine';
import {
  ALL_TYPES, GROUP_BY_FOLDER, NOT_SORTED_SHORT, NOT_SORTED_TITLE, NO_PAGES_HERE, PAGE_TYPE_NAMES, PAGE_TYPE_PURPOSE,
  NOT_SORTED_PURPOSE, everyPageOf, uncountedNote, mightBeOne, mostVisitedOf, pagesWord, showMore, showingOf, underParent, visitsWord,
} from '../../internals/pageTypesCopy';
import { groupByFolder, setByLine } from '../../internals/pageTypesPage';

/**
 * ONE CARD'S PAGES (PT8): every page of the type, and the Needs-you pages that might be it, most
 * visited first. Each row: the address with its why line (page facts) under it, the status chip and
 * who set it, the visits (measured, 30 days; hidden when the window had none), and the type — a
 * menu of the 16 for a seat with the Tasks right (TypeEditMenu, PT9), the type's name otherwise. "Group by folder" groups the
 * rows by the first segment of their address, each group collapsible with its count. A page of 25
 * at a time, as the Errors room lists. `top` (PT12) is drawn under the purpose line: the Product pages
 * and Category pages tables carry their top list there.
 *
 * PT24: `custom` (the site's own types) goes to each row's menu; `customType` is the one this table is
 * of (its name as the title, "Under …" as the purpose line), `type` then its parent.
 */
const PAGE = 25;

function Row({ row, showVisits, mayAct, team, onSet, note = null, custom = [] }) {
  const who = setByLine(row, team);
  return (
    <Box
      component="li"
      data-path={row.path}
      sx={{
        listStyle: 'none', py: 1.25, borderTop: '1px solid', borderColor: 'divider', display: 'grid', columnGap: 2, rowGap: 0.75,
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: showVisits ? 'minmax(0, 1fr) 96px 200px' : 'minmax(0, 1fr) 200px' },
        alignItems: 'start',
      }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{row.path}</Typography>
        {row.status === 'not_sorted'
          ? <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0 }}>{NOT_SORTED_SHORT[row.reason] ?? ''}</Typography>
          : <WhyLine facts={row.facts ?? []} />}
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center', columnGap: 1, flexWrap: 'wrap', mt: 0.5 }}>
          <TypeChip status={row.status} />
          {who && <Typography variant="caption" sx={{ color: 'text.secondary' }}>{who}</Typography>}
          {note && <Typography variant="caption" sx={{ color: 'text.secondary' }}>{note}</Typography>}
        </Stack>
      </Box>
      {showVisits && (
        <Typography variant="body2" sx={{ textAlign: { sm: 'right' } }}>{visitsWord(row.visits ?? 0)}</Typography>
      )}
      <Box>
        {/* PT9: one menu of the 16 names, for a seat with the Tasks right; the name alone otherwise. */}
        <TypeEditMenu
          path={row.path} type={row.type} mayAct={mayAct} fullWidth
          onPick={(t, how, c) => onSet(row, t, { ...how, custom: c ? custom.find((x) => x.id === c) ?? null : null })}
          first={row.status === 'needs_you' ? row.candidates : null}
          custom={custom} customId={row.customType?.id ?? null} customName={row.customType?.name ?? null}
        />
      </Box>
    </Box>
  );
}
Row.propTypes = { custom: PropTypes.array, mayAct: PropTypes.bool, note: PropTypes.string, onSet: PropTypes.func, row: PropTypes.object.isRequired, showVisits: PropTypes.bool, team: PropTypes.object };

/** A list of rows, a page at a time. */
function Rows({ rows, noteFor, ...props }) {
  const [shown, setShown] = React.useState(PAGE);
  return (
    <>
      <Box component="ul" sx={{ p: 0, m: 0 }}>
        {rows.slice(0, shown).map((r) => <Row key={r.path} row={r} note={noteFor?.(r) ?? null} {...props} />)}
      </Box>
      {rows.length > shown && (
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center', columnGap: 1, flexWrap: 'wrap', py: 1, borderTop: '1px solid', borderColor: 'divider' }}>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>{showingOf(shown, rows.length)}</Typography>
          <Button size="small" onClick={() => setShown(shown + PAGE)} sx={{ minHeight: { xs: 40, sm: 0 } }}>{showMore(Math.min(PAGE, rows.length - shown))}</Button>
        </Stack>
      )}
    </>
  );
}
Rows.propTypes = { noteFor: PropTypes.func, rows: PropTypes.array.isRequired };

function Folder({ group, ...props }) {
  const [open, setOpen] = React.useState(true);
  const id = `pt-folder-${group.key}`;
  return (
    <Box component="section" sx={{ mt: 1 }}>
      <Button
        size="small"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={id}
        startIcon={open ? <ExpandLessRoundedIcon /> : <ExpandMoreRoundedIcon />}
        sx={{ minHeight: { xs: 44, sm: 0 }, ml: -1, textTransform: 'none' }}
      >
        <Box component="span" sx={{ fontWeight: 700, color: 'text.primary' }}>{group.label}</Box>
        <Box component="span" sx={{ color: 'text.secondary', ml: 1 }}>{pagesWord(group.n)}</Box>
      </Button>
      <Collapse in={open} id={id}>
        <Rows rows={group.rows} {...props} />
      </Collapse>
    </Box>
  );
}
Folder.propTypes = { group: PropTypes.object.isRequired };

export default function TypeTable({
  type, rows, total, pages, needsYou = 0, showVisits, mayAct, team, grouped, onGroup, onSet, onBack, focusTitle = false, top = null, uncounted = null,
  custom = [], customType = null,
}) {
  const titleRef = React.useRef(null);
  // Opened from a card: focus lands on the table's title, so a keyboard reader starts here.
  React.useEffect(() => { if (focusTitle) titleRef.current?.focus(); }, [focusTitle]);
  const unsorted = type === 'not_sorted';
  const name = unsorted ? NOT_SORTED_TITLE : customType ? customType.name : PAGE_TYPE_NAMES[type] ?? type;
  // Round 2: an Estimated page the top list leaves out says so under its chip, until it is confirmed.
  const noteFor = (row) => (row.status === 'estimated' && uncounted?.has(row.path) ? uncountedNote(type) : null);
  const props = { showVisits, mayAct, team, onSet, noteFor, custom };
  return (
    <Box component="section" aria-labelledby="pt-table-title" sx={{ mt: 2 }}>
      {onBack && (
        <Button size="small" startIcon={<ArrowBackRoundedIcon />} onClick={onBack} sx={{ ml: -1, minHeight: { xs: 44, sm: 0 } }}>{ALL_TYPES}</Button>
      )}
      <Stack direction="row" useFlexGap sx={{ alignItems: 'baseline', columnGap: 1, flexWrap: 'wrap', mt: 1 }}>
        <Typography id="pt-table-title" ref={titleRef} component="h3" variant="subtitle1" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }} tabIndex={-1}>{name}</Typography>
        {/* The card's own count, then the Needs-you pages the table also lists: the two never disagree. */}
        <Typography variant="subtitle1" component="span" sx={{ color: 'text.secondary' }}>
          {pagesWord(pages ?? total ?? rows.length)}
          {needsYou > 0 ? ` · ${mightBeOne(needsYou)}` : ''}
        </Typography>
      </Stack>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {unsorted ? NOT_SORTED_PURPOSE : customType ? underParent(customType.parent) : PAGE_TYPE_PURPOSE[type]}
      </Typography>
      {top}
      {/* The pages themselves: the top list's Estimated line moves focus here (PT12). */}
      <Box component="section" id="pt-table-pages" tabIndex={-1} aria-label={customType ? `Every page: ${customType.name}` : everyPageOf(type)} sx={{ mt: 1, scrollMarginTop: 72 }}>
        <FormControlLabel
          control={<Switch size="small" checked={Boolean(grouped)} onChange={(e) => onGroup?.(e.target.checked)} />}
          label={GROUP_BY_FOLDER}
        />
        {total > rows.length && <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>{mostVisitedOf(rows.length, total)}</Typography>}
        {rows.length === 0 && <Typography variant="body2" sx={{ mt: 1 }}>{NO_PAGES_HERE}</Typography>}
        {rows.length > 0 && (grouped
          ? groupByFolder(rows).map((g) => <Folder key={g.key} group={g} {...props} />)
          : <Rows rows={rows} {...props} />)}
      </Box>
    </Box>
  );
}

TypeTable.propTypes = {
  custom: PropTypes.array,
  customType: PropTypes.object,
  focusTitle: PropTypes.bool,
  grouped: PropTypes.bool,
  mayAct: PropTypes.bool,
  needsYou: PropTypes.number,
  onBack: PropTypes.func,
  onGroup: PropTypes.func,
  onSet: PropTypes.func,
  pages: PropTypes.number,
  rows: PropTypes.array.isRequired,
  showVisits: PropTypes.bool,
  team: PropTypes.object,
  top: PropTypes.node,
  uncounted: PropTypes.instanceOf(Set),
  total: PropTypes.number,
  type: PropTypes.string.isRequired,
};
