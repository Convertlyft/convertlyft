import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { alpha } from '@mui/material/styles';
import { TAP_SX } from '../../action';
import { SEO_ACTION as A } from '../../../../../../../../packages/db/src/owner-words';

/**
 * CVL-482 3.2 (owner Q3, 2026-10-24) — Rankings' competitor columns: at most 5 (the read picks them: pins first, then
 * the highest-scored automatic picks, or the owner's swap kept in the URL as `cols`), the best position in each row
 * highlighted, every position a link to the page that ranked there, and the rest of the tracked list under the table.
 */

/** The best (lowest) position in a row, yours included; null when nothing in it was found. */
export function bestOf(row) {
  const all = [row.pending ? null : row.position, ...Object.values(row.rivals ?? {})].filter((p) => Number.isFinite(p) && p > 0);
  return all.length ? Math.min(...all) : null;
}

/** The columns after swapping `site` in: it takes the last column's place; the others keep theirs. */
export function swapColumns(columns, site) {
  if (!columns.length) return [site];
  return [...columns.slice(0, -1).filter((d) => d !== site), site].slice(0, columns.length);
}

/** A site name or path that may wrap: it breaks after a dot, a hyphen or a slash, never inside a word. */
export function Breakable({ text }) {
  const parts = String(text).split(/(?<=[./-])/);
  return <>{parts.map((p, i) => <React.Fragment key={i}>{p}{i < parts.length - 1 ? <wbr /> : null}</React.Fragment>)}</>;
}
Breakable.propTypes = { text: PropTypes.string.isRequired };

/** Only a web address becomes a link (the page comes from a search result: never javascript:, data: or a path). */
const WEB = /^https?:\/\//i;

/** A position: a link to the page that ranked there (a new tab, so the table stays), highlighted when it is the best.
 *  On a phone it is plain text: the card is the 44 px target there (it opens the search's page). */
export function Position({ value, url = null, best = false }) {
  const phone = useMediaQuery((t) => t.breakpoints.down('sm'));
  const shown = url && WEB.test(url) && !phone
    ? <Box component="a" href={url} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()} sx={{ color: 'inherit' }}>{value}</Box>
    : value;
  return (
    <Box component="span" data-best={best ? 'true' : undefined} title={best ? A.bestPosition : undefined}
      sx={best ? { display: 'inline-block', px: 0.75, borderRadius: 1, fontWeight: 700, bgcolor: (t) => alpha(t.palette.success.main, 0.16), color: 'success.dark' } : undefined}>
      {shown}
    </Box>
  );
}
Position.propTypes = { value: PropTypes.node.isRequired, url: PropTypes.string, best: PropTypes.bool };

/* [removed when published: a note that named a real site or a private business detail]
 *  columns change at once (URL), with Undo in the toast. */
export function AlsoTracked({ sites, columns, onSwap }) {
  const [anchor, setAnchor] = React.useState(null);
  if (!sites.length) return null;
  const last = columns[columns.length - 1];
  return (
    <Stack direction="row" useFlexGap data-also-tracked="" sx={{ flexWrap: 'wrap', alignItems: 'center', gap: 1, px: 2, py: 1, borderTop: '1px solid', borderColor: 'divider' }}>
      <Typography variant="body2" sx={{ color: 'text.secondary', minWidth: 0, overflowWrap: 'anywhere', flex: '1 1 240px' }}>
        {A.alsoTracked}: {sites.map((s) => s.domain).join(', ')}
      </Typography>
      {columns.length ? (
        <>
          <Button size="small" variant="outlined" data-action-kind="instant" aria-haspopup="menu" onClick={(e) => setAnchor(e.currentTarget)} sx={TAP_SX}>{A.swapIn}</Button>
          <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
            {sites.map((s) => (
              <MenuItem key={s.domain} onClick={() => { setAnchor(null); onSwap(s.domain); }} sx={{ '&&': { minHeight: 44 }, whiteSpace: 'normal', overflowWrap: 'anywhere', maxWidth: 'calc(100vw - 32px)' }}>
                {A.swapFor.replace('{site}', s.domain).replace('{column}', last)}
              </MenuItem>
            ))}
          </Menu>
        </>
      ) : null}
    </Stack>
  );
}
AlsoTracked.propTypes = { sites: PropTypes.array.isRequired, columns: PropTypes.array.isRequired, onSwap: PropTypes.func.isRequired };
