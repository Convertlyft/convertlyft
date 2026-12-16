import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { PAGE_TYPE_NAMES, PICK_TYPE, changeTypeFor, underParent } from '../../internals/pageTypesCopy';
import { TYPE_ORDER } from '../../internals/pageTypesPage';

/**
 * A PAGE'S TYPE, CHANGED IN PLACE (PT9): the Page types room's table and the SEO grid's drawer. A
 * button that shows the type and opens one menu of the 16 owner names, the current one marked (so
 * the menu opens on it); picking another sets it — Confirmed, set by you or a teammate. The button's
 * name starts with the word it shows and says which page it is for (the Needs you lane's Other…
 * pattern), so it is never ambiguous read aloud. A seat without the Tasks right sees the name only:
 * no control that would be refused. A page that needs you (`first`: its two readings) lists those two
 * first, then a divider, then the other fourteen.
 *
 * PT24: the site's own types (`custom`) are listed right under the built-in type each sits under,
 * with "Under …" beneath the name. A page of one of them (`customId`, `customName`) shows its name;
 * picking it calls onPick(parent, how, its id), and picking a built-in type calls onPick(type, how, null).
 */
export default function TypeEditMenu({ path, type, mayAct, onPick, fullWidth = false, first = null, custom = [], customId = null, customName = null }) {
  const [anchor, setAnchor] = React.useState(null);
  const id = `pt-edit-${React.useId()}`;
  const name = customName || (type ? PAGE_TYPE_NAMES[type] ?? type : null);
  if (!mayAct) return <Typography variant="body2">{name ?? '—'}</Typography>;
  const lead = (first ?? []).filter((t) => TYPE_ORDER.includes(t));
  const pick = (e, t, c) => {
    setAnchor(null);
    if (t !== type || c !== customId) onPick(t, { keyboard: e.detail === 0 }, c);
  };
  const item = (t) => [
    <MenuItem key={t} selected={t === type && !customId} onClick={(e) => pick(e, t, null)}>
      {PAGE_TYPE_NAMES[t]}
    </MenuItem>,
    ...custom.filter((c) => c.parent === t).map((c) => (
      <MenuItem key={c.id} selected={c.id === customId} onClick={(e) => pick(e, t, c.id)} sx={{ pl: 4 }}>
        <ListItemText
          primary={c.name}
          secondary={underParent(t)}
          slotProps={{ primary: { sx: { overflowWrap: 'anywhere' } }, secondary: { sx: { fontSize: 12 } } }}
          sx={{ my: 0 }}
        />
      </MenuItem>
    )),
  ];
  return (
    <>
      <Button
        size="small"
        variant="outlined"
        color="inherit"
        fullWidth={fullWidth}
        endIcon={<ExpandMoreIcon />}
        aria-label={changeTypeFor(path, type, customName)}
        aria-haspopup="menu"
        aria-controls={anchor ? id : undefined}
        aria-expanded={anchor ? 'true' : undefined}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={{ justifyContent: 'space-between', textTransform: 'none', fontWeight: 600, minHeight: { xs: 44, sm: 32 }, overflowWrap: 'anywhere', textAlign: 'left' }}
      >
        {name ?? PICK_TYPE}
      </Button>
      <Menu id={id} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {[
          ...lead.flatMap((t) => item(t)),
          ...(lead.length ? [<Divider key="pt-edit-divider" />] : []),
          ...TYPE_ORDER.filter((t) => !lead.includes(t)).flatMap((t) => item(t)),
        ]}
      </Menu>
    </>
  );
}

TypeEditMenu.propTypes = {
  /** PT24: the site's own types, each { id, name, parent }. */
  custom: PropTypes.arrayOf(PropTypes.shape({ id: PropTypes.string, name: PropTypes.string, parent: PropTypes.string })),
  customId: PropTypes.string,
  customName: PropTypes.string,
  /** A Needs-you page's two readings, listed first. */
  first: PropTypes.arrayOf(PropTypes.string),
  fullWidth: PropTypes.bool,
  mayAct: PropTypes.bool,
  onPick: PropTypes.func.isRequired,
  path: PropTypes.string.isRequired,
  type: PropTypes.string,
};
