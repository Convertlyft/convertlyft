import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import MoreHorizRoundedIcon from '@mui/icons-material/MoreHorizRounded';
import { tinted } from '../../internals/severity';
import { ROLE_LABEL, canChangeOf, statusOf } from '../../internals/settingsPage';

// The Team rows: a table on a wide screen, a stacked list on a phone — the same
// people either way and nothing that scrolls sideways (the #356 phone-table
// rule). Columns are Person, Role, Can change and Status. Status says when a
// person joined (the "Member" chip that repeated the role is gone); an invite
// says its days left, or — the one amber thing on the page — the day it expired.
// The row that needs action carries it: Resend sits on the invite's own row.

function RowMenu({ email, items }) {
  const [anchor, setAnchor] = React.useState(null);
  if (items.length === 0) return null;
  return (
    <>
      <IconButton
        size="small"
        aria-label={`More actions for ${email}`}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={{ width: { xs: 44, md: 32 }, height: { xs: 44, md: 32 } }}
      >
        <MoreHorizRoundedIcon fontSize="small" />
      </IconButton>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {items.map((item) => (
          <MenuItem
            key={item.label}
            sx={item.danger ? { color: 'error.main' } : undefined}
            onClick={() => {
              setAnchor(null);
              item.run();
            }}
          >
            {item.label}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

RowMenu.propTypes = {
  email: PropTypes.string,
  items: PropTypes.arrayOf(PropTypes.shape({ label: PropTypes.string, run: PropTypes.func })).isRequired,
};

/** Resend on the row, and the rest behind "…". `acts` is what the viewer's seat may do here. */
function Actions({ row, acts }) {
  const a = acts(row);
  if (!a.resend && a.menu.length === 0) return null;
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', justifyContent: 'flex-end', flex: 'none' }}>
      {a.resend ? (
        <Button size="small" onClick={a.resend} aria-label={`Resend the invite to ${row.email}`} sx={{ minHeight: { xs: 44, md: 0 } }}>
          Resend
        </Button>
      ) : null}
      <RowMenu email={row.email} items={a.menu} />
    </Stack>
  );
}

Actions.propTypes = { acts: PropTypes.func.isRequired, row: PropTypes.object.isRequired };

function Status({ row, now }) {
  const s = statusOf(row, now);
  return s.warn ? (
    <Chip size="small" label={s.text} sx={tinted('warn')} />
  ) : (
    <Typography component="span" variant="body2" sx={{ color: 'text.secondary' }}>
      {s.text}
    </Typography>
  );
}

Status.propTypes = { now: PropTypes.number, row: PropTypes.object.isRequired };

function Person({ row, youId }) {
  const you = row.kind === 'person' && row.user_id === youId;
  return (
    <>
      {row.email}
      {you ? (
        <Box component="span" sx={{ color: 'text.secondary' }}>
          {' '}
          (you)
        </Box>
      ) : null}
    </>
  );
}

Person.propTypes = { row: PropTypes.object.isRequired, youId: PropTypes.string };

/** "8 of 9 rights", with what is held on hover (wide) or a tap (phone). */
function CanChange({ row, open, onToggle }) {
  const c = canChangeOf(row);
  if (!c.title) return c.text;
  if (!onToggle) {
    return (
      <Box component="span" title={c.title} sx={{ textDecoration: 'underline dotted', textUnderlineOffset: 3, cursor: 'help' }}>
        {c.text}
      </Box>
    );
  }
  return (
    <Link component="button" type="button" variant="caption" aria-expanded={open} onClick={onToggle} sx={{ verticalAlign: 'baseline' }}>
      {c.text}
    </Link>
  );
}

CanChange.propTypes = { onToggle: PropTypes.func, open: PropTypes.bool, row: PropTypes.object.isRequired };

export function TeamTable({ rows, youId, acts, now }) {
  return (
    // Proportional figures: the theme's tabular glyphs put a gap before a comma or a
    // dot ("Aug 14 , 2026", "gmail .com"), and nothing here is a column of numbers.
    <Table
      size="small"
      sx={{ tableLayout: 'fixed', '& td, & th': { px: 1.5, fontVariantNumeric: 'normal' }, '& td:first-of-type, & th:first-of-type': { pl: 2.5 } }}
    >
      <TableHead>
        <TableRow>
          <TableCell>Person</TableCell>
          <TableCell sx={{ width: 92 }}>Role</TableCell>
          <TableCell sx={{ width: 128 }}>Can change</TableCell>
          <TableCell sx={{ width: 200 }}>Status</TableCell>
          <TableCell sx={{ width: 120 }}>
            {/* Visually hidden. Pixel strings: in sx a bare 1 means 100%, which ran the page sideways. */}
            <Box component="span" sx={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>
              Actions
            </Box>
          </TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key} sx={{ '&:last-child td': { borderBottom: 0 } }}>
            <TableCell sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={row.email}>
              <Person row={row} youId={youId} />
            </TableCell>
            <TableCell>{ROLE_LABEL[row.role] ?? row.role}</TableCell>
            <TableCell>
              <CanChange row={row} />
            </TableCell>
            <TableCell>
              <Status row={row} now={now} />
            </TableCell>
            <TableCell align="right" sx={{ pr: 1.5 }}>
              <Actions row={row} acts={acts} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

TeamTable.propTypes = {
  acts: PropTypes.func.isRequired,
  now: PropTypes.number,
  rows: PropTypes.array.isRequired,
  youId: PropTypes.string,
};

export function TeamList({ rows, youId, acts, now }) {
  const [open, setOpen] = React.useState(null);
  return (
    <Box component="ul" aria-label="Team" sx={{ listStyle: 'none', m: 0, p: 0, fontVariantNumeric: 'normal', '& *': { fontVariantNumeric: 'normal' } }}>
      {rows.map((row) => {
        const c = canChangeOf(row);
        const toggle = () => setOpen(open === row.key ? null : row.key);
        const can = <CanChange row={row} open={open === row.key} onToggle={toggle} />;
        const status = <Status row={row} now={now} />;
        const actions = <Actions row={row} acts={acts} />;
        return (
          <Box component="li" key={row.key} sx={{ px: 2, py: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
              <Person row={row} youId={youId} />
            </Typography>
            <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.25 }}>
              {ROLE_LABEL[row.role] ?? row.role} · {can}
              {row.kind === 'person' ? <> · {statusOf(row, now).text}</> : null}
            </Typography>
            {open === row.key && c.title ? (
              <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>
                {c.title}
              </Typography>
            ) : null}
            {row.kind === 'invite' ? (
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', mt: 1 }}>
                {status}
                {actions}
              </Stack>
            ) : acts(row).menu.length ? (
              <Stack direction="row" sx={{ justifyContent: 'flex-end', mt: 0.5 }}>
                {actions}
              </Stack>
            ) : null}
          </Box>
        );
      })}
    </Box>
  );
}

TeamList.propTypes = TeamTable.propTypes;
