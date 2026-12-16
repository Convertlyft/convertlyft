/**
 * AN SEO TABLE ON A PHONE KEEPS ITS KEY COLUMN (wave 3, SEO-BENCHMARK gap 7).
 *
 * At 390 px a wide table scrolls inside its card (TableScroll), and before
 * this the column that says WHICH row it is — the page, the crawl, the
 * finding — scrolled away with the rest, leaving numbers with no name. Below
 * `sm` the first column now stays put while the others scroll under it. It is
 * capped at 140 px so the scrolling part keeps most of the box, and it wraps
 * instead of growing. From `sm` up the table is as it was.
 *
 * The cell carries the card's own fill (cards are `background.paper`), so the
 * columns sliding under it do not show through, and a hairline on its right
 * edge says where the pinned part ends.
 *
 * Pass it as the `sx` of an MUI Table: `sx={PIN_FIRST}`.
 */
export const PIN_FIRST = (theme) => {
  const palette = (theme.vars || theme).palette;
  return {
    [theme.breakpoints.down('sm')]: {
      '& tr > :first-of-type': {
        position: 'sticky',
        left: 0,
        zIndex: 1,
        backgroundColor: palette.background.paper,
        width: 140,
        minWidth: 140,
        maxWidth: 140,
        overflowWrap: 'anywhere',
        boxShadow: `inset -1px 0 0 ${palette.divider}`,
        // A column's own minimum width (a page address asks for 180 px) would undo the cap.
        '& > *': { minWidth: 0 },
      },
      // A sticky header row (the live crawl's) sits above the pinned body cells.
      '& thead tr > :first-of-type': { zIndex: 3 },
    },
  };
};

/** CVL-482 3.5: an SEO table's header is 12 px at least (the theme's head cell is 11.5 px), and on a phone its sort
 *  buttons are 44 px targets. `sx` of a TableHead. */
export const HEAD_12 = { '& .MuiTableCell-head, & .MuiTableCell-head *': { fontSize: 12 }, '& .MuiTableSortLabel-root': { minHeight: { xs: 44, sm: 'auto' } } };
/** CVL-482 3.5: a chip in an SEO table body is 12 px at least (the theme's small chip is 11 px), and on a phone a
 *  button in a cell is a 44 px target. `sx` of a TableBody. */
export const BODY_12 = { '& .MuiChip-label': { fontSize: 12 }, '& button': { minHeight: { xs: 44, sm: 'auto' } } };

/**
 * CVL-482 3.5: from `sm` up too, a table wider than its box keeps its first column in place while the rest scrolls
 * (PIN_FIRST does it below `sm`, capped at 140 px). `sx` of the TableHead and the TableBody.
 */
export const PIN_FIRST_WIDE = (theme) => {
  const palette = (theme.vars || theme).palette;
  return {
    [theme.breakpoints.up('sm')]: {
      '& tr > :first-of-type': { position: 'sticky', left: 0, zIndex: 1, backgroundColor: palette.background.paper, boxShadow: `inset -1px 0 0 ${palette.divider}` },
    },
  };
};
