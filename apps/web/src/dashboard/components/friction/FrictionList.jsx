import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Snackbar from '@mui/material/Snackbar';
import Typography from '@mui/material/Typography';
import { footer, listCaption, nextCount } from '../../internals/frictionPage';
import FrictionRow from './FrictionRow';

/**
 * C: "Pages where people got stuck" — one row per page, most visits hit first,
 * twelve first, and a footer that states the list's size (the server stops at
 * the rows asked for; "Show 50 more" asks for more). A real <table> at a desk;
 * at 390 each row is a block and the header line is for screen readers only.
 */

const COPIED = 'Copied. Paste it into your site builder’s search, or send it to whoever fixes your site.';
const SR_ONLY = { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };

/** A column name: a header cell at a desk; at 390 it is for screen readers only, and the cells say what they are. */
const head = (mdWidth, extra = {}) => ({
  p: 0,
  py: { md: 1 },
  textAlign: 'left',
  fontWeight: 400,
  typography: 'caption',
  color: 'text.secondary',
  border: 0,
  width: { xs: '1px', md: mdWidth },
  height: { xs: '1px', md: 'auto' },
  position: { xs: 'absolute', md: 'static' },
  overflow: { xs: 'hidden', md: 'visible' },
  clip: { xs: 'rect(0 0 0 0)', md: 'auto' },
  whiteSpace: 'nowrap',
  ...extra,
});

export default function FrictionList({ ws, list, kind, onKind, want, onMore }) {
  const pages = list?.pages ?? [];
  const total = Number(list?.total) || 0;
  const [open, setOpen] = React.useState(() => new Set());
  const [copied, setCopied] = React.useState(false);
  const shown = pages.slice(0, Math.min(want, pages.length));
  const foot = footer(shown.length, total);
  const siblings = shown.map((p) => p.path);
  const toggle = (path) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const copy = (sig) => {
    navigator.clipboard?.writeText(sig).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <Card component="section" variant="outlined" aria-label="Pages where people got stuck" sx={{ mt: 2, p: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1, px: { xs: 2, md: 2.5 }, pt: 2, pb: 1.5 }}>
        <div>
          <Typography component="h3" variant="subtitle2">
            Pages where people got stuck
          </Typography>
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
            {listCaption(kind)}
          </Typography>
        </div>
        {kind && (
          <Button size="small" onClick={() => onKind?.(null)} sx={{ flexShrink: 0 }}>
            Show both
          </Button>
        )}
      </Box>
      <Box component="table" sx={{ width: '100%', borderCollapse: 'collapse', tableLayout: { md: 'fixed' }, position: 'relative', display: { xs: 'block', md: 'table' } }}>
        <Box component="thead" sx={{ display: { xs: 'block', md: 'table-header-group' }, bgcolor: { md: 'action.hover' } }}>
          <Box component="tr" sx={{ display: { xs: 'block', md: 'table-row' } }}>
            <Box component="th" scope="col" sx={head('auto', { pl: { md: 2.5 } })}>
              Page
            </Box>
            <Box component="th" scope="col" sx={head(320)}>
              What was clicked
            </Box>
            <Box component="th" scope="col" sx={head(96, { textAlign: 'right', pr: { md: 1.5 } })}>
              Visits hit
            </Box>
            {/* CVL-614 #1: Watch, All like this and the fold-out are 229px with the cell's 12px padding; at 140 they spilled
                over Visits hit (248 leaves them inside the cell with room beside the number). */}
            <Box component="th" scope="col" sx={head(140, { width: { xs: '1px', md: 140, lg: 248 } })}>
              <Box component="span" sx={SR_ONLY}>
                Watch and details
              </Box>
            </Box>
          </Box>
        </Box>
        <Box component="tbody" sx={{ display: { xs: 'block', md: 'table-row-group' } }}>
          {shown.map((page, i) => (
            <FrictionRow
              key={page.path ?? i}
              index={i}
              ws={ws}
              page={page}
              kind={kind}
              siblings={siblings}
              open={open.has(page.path)}
              onToggle={() => toggle(page.path)}
              onCopy={copy}
            />
          ))}
        </Box>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5, px: { xs: 2, md: 2.5 }, py: 1.5, borderTop: 1, borderColor: 'divider' }}>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          {foot.text}
        </Typography>
        {foot.more && (
          <Button size="small" onClick={() => onMore?.(nextCount(shown.length, total))} sx={{ minHeight: 32 }}>
            {foot.more}
          </Button>
        )}
      </Box>
      <Snackbar open={copied} autoHideDuration={4000} onClose={() => setCopied(false)} message={COPIED} />
    </Card>
  );
}

FrictionList.propTypes = {
  kind: PropTypes.string,
  list: PropTypes.shape({ pages: PropTypes.array, total: PropTypes.number }),
  onKind: PropTypes.func,
  onMore: PropTypes.func,
  want: PropTypes.number.isRequired,
  ws: PropTypes.string,
};
