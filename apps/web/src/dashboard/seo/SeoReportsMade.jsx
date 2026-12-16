import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import EmptyState from '../internals/components/EmptyState';
import { LiveState } from '../internals/useLiveJson';
import {
  MADE_INTRO, MADE_NOT_OWNER, MADE_OPEN_COUNTS, MADE_PDF_LINE, SHARE_CARD_ID, SHARE_CREATE_ID, madeEmpty, madeRowView, mergeMade,
  readReportsMade,
} from './reports-made';
import { shareAction, shareFailureLine } from './share-links';

/**
 * REPORTS MADE (SEO wave 5, unit C) — open-seo's list of reports, ours read
 * from the share links the workspace has made (reports-made.js). Each row: the
 * crawl it opens, when it was made, its template, whether it still opens, and
 * for the owner on a live link, Open, Copy link and Revoke. Revoke asks first,
 * then goes through the share card's own POST /seo/shares {action:'revoke'}.
 * A member reads the same rows with no button at all and one sentence on who
 * can act.
 */

function MadeRow({ row, onCopy, onRevoke, busy }) {
  const actions = row.url || row.canRevoke;
  return (
    <Box component="li" sx={{ listStyle: 'none', py: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} sx={{ alignItems: { md: 'center' } }}>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
            <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{row.title}</Typography>
            <Chip size="small" variant="outlined" label={row.status.text} />
          </Stack>
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5, overflowWrap: 'anywhere' }}>
            {`${row.made} · ${row.template}. ${row.details}`}
          </Typography>
        </Box>
        {actions ? (
          <Stack direction="row" spacing={1} sx={{ flexShrink: 0, flexWrap: 'wrap', rowGap: 0.5 }}>
            {row.url ? <Button size="small" href={row.url} target="_blank" rel="noopener noreferrer">Open</Button> : null}
            {row.url ? <Button size="small" onClick={() => onCopy(row.url)}>Copy link</Button> : null}
            {row.canRevoke ? <Button size="small" color="error" disabled={busy} onClick={() => onRevoke(row.id)}>Revoke link</Button> : null}
          </Stack>
        ) : null}
      </Stack>
    </Box>
  );
}

MadeRow.propTypes = {
  row: PropTypes.object.isRequired,
  onCopy: PropTypes.func.isRequired,
  onRevoke: PropTypes.func.isRequired,
  busy: PropTypes.bool,
};

/** The card for one state of the read. Pure: every press is a prop. */
export function ReportsMadeView({ read, origin, canCreate, busy, line = null, onMore, onCopy, onRevoke, onCreateFirst }) {
  const canManage = read.canManage === true;
  let body;
  if (read.state === 'loading') {
    body = <LiveState error={false} loading what="the reports made" shape="section" />;
  } else if (read.state !== 'ready') {
    body = (
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
        {read.state === 'no-seat'
          ? 'Your seat in this workspace cannot read the reports made here.'
          : 'The reports made in this workspace could not be read just now.'}
      </Typography>
    );
  } else if (read.reports.length === 0) {
    const empty = madeEmpty({ canManage, canCreate });
    body = (
      <Box sx={{ mt: 1.5 }}>
        <EmptyState
          action={empty.action ? <Button variant="outlined" onClick={onCreateFirst}>{empty.action}</Button> : undefined}
        >
          {empty.line}
        </EmptyState>
      </Box>
    );
  } else {
    body = (
      <>
        <Box component="ul" aria-label="Reports made" sx={{ p: 0, m: 0, mt: 1.5 }}>
          {read.reports.map((report) => (
            <MadeRow
              key={report.id}
              row={madeRowView(report, { origin, canManage })}
              onCopy={onCopy}
              onRevoke={onRevoke}
              busy={busy}
            />
          ))}
        </Box>
        {read.next ? (
          <Button size="small" disabled={busy} onClick={onMore} sx={{ mt: 1 }}>Show older links</Button>
        ) : null}
      </>
    );
  }
  return (
    <Card variant="outlined" component="section" aria-labelledby="seo-reports-made-title">
      <CardContent>
        <Typography id="seo-reports-made-title" variant="subtitle1" component="h3">Reports made</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{MADE_INTRO}</Typography>
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>
          {canManage ? `${MADE_PDF_LINE} ${MADE_OPEN_COUNTS}` : MADE_PDF_LINE}
        </Typography>
        {read.state === 'ready' && !canManage ? (
          <Typography variant="body2" sx={{ mt: 1 }}>{MADE_NOT_OWNER}</Typography>
        ) : null}
        {body}
        {line ? <Alert severity={line.severity} sx={{ mt: 1.5 }}>{line.text}</Alert> : null}
      </CardContent>
    </Card>
  );
}

ReportsMadeView.propTypes = {
  /** readReportsMade()'s answer, or { state: 'loading' }. */
  read: PropTypes.object.isRequired,
  origin: PropTypes.string.isRequired,
  /** A finished crawl of the whole site is on screen: the share card can make a link. */
  canCreate: PropTypes.bool,
  busy: PropTypes.bool,
  line: PropTypes.object,
  onMore: PropTypes.func.isRequired,
  onCopy: PropTypes.func.isRequired,
  onRevoke: PropTypes.func.isRequired,
  onCreateFirst: PropTypes.func.isRequired,
};

/** Asks before a revoke: a client holding the link loses it for good. */
function RevokeConfirm({ open, busy, onCancel, onConfirm }) {
  return (
    <Dialog open={open} onClose={onCancel} aria-labelledby="seo-revoke-title">
      <DialogTitle id="seo-revoke-title">Revoke this link?</DialogTitle>
      <DialogContent>
        <DialogContentText>
          Anyone who has it will open nothing from now on. This cannot be undone: to share the report again, make a new link.
        </DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" onClick={onCancel}>Keep it</Button>
        <Button variant="contained" color="error" disabled={busy} onClick={onConfirm}>Revoke link</Button>
      </DialogActions>
    </Dialog>
  );
}

RevokeConfirm.propTypes = {
  open: PropTypes.bool.isRequired,
  busy: PropTypes.bool,
  onCancel: PropTypes.func.isRequired,
  onConfirm: PropTypes.func.isRequired,
};

/**
 * The list's state. `version` changes when the share card makes a link, so
 * the list re-reads.
 */
export default function SeoReportsMade({ ws, version = 0, canCreate = false }) {
  const [read, setRead] = React.useState({ state: 'loading', reports: [], next: null, canManage: false });
  const [busy, setBusy] = React.useState(false);
  const [line, setLine] = React.useState(null);
  const [revoking, setRevoking] = React.useState(null);
  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  React.useEffect(() => {
    let cancelled = false;
    readReportsMade(ws).then((next) => { if (!cancelled) setRead(next); });
    return () => { cancelled = true; };
  }, [ws, version]);

  const more = async () => {
    setBusy(true);
    const older = await readReportsMade(ws, read.next);
    setBusy(false);
    if (older.state !== 'ready') {
      setLine({ severity: 'warning', text: 'The older links could not be read just now.' });
      return;
    }
    setRead((shown) => ({ ...shown, reports: mergeMade(shown.reports, older.reports), next: older.next }));
  };
  const copy = async (url) => {
    try {
      await navigator.clipboard.writeText(url);
      setLine({ severity: 'success', text: 'Copied.' });
    } catch {
      setLine({ severity: 'info', text: `Copy the address by hand: ${url}` });
    }
  };
  const revoke = async () => {
    setBusy(true);
    setLine(null);
    const { status, body } = await shareAction(ws, { action: 'revoke', id: revoking });
    setBusy(false);
    setRevoking(null);
    if (status < 200 || status >= 300) {
      setLine({ severity: 'warning', text: shareFailureLine(status, body) });
      return;
    }
    setLine({ severity: 'success', text: 'Revoked. That link opens nothing now.' });
    setRead(await readReportsMade(ws));
  };
  const createFirst = () => {
    if (typeof document === 'undefined') return;
    const button = document.getElementById(SHARE_CREATE_ID);
    const card = document.getElementById(SHARE_CARD_ID);
    const target = button && !button.disabled ? button : card?.querySelector('input:not([disabled]), button:not([disabled])');
    target?.scrollIntoView({ block: 'center' });
    target?.focus();
  };

  return (
    <>
      <ReportsMadeView
        read={read}
        origin={origin}
        canCreate={canCreate}
        busy={busy}
        line={line}
        onMore={more}
        onCopy={copy}
        onRevoke={setRevoking}
        onCreateFirst={createFirst}
      />
      <RevokeConfirm open={revoking !== null} busy={busy} onCancel={() => setRevoking(null)} onConfirm={revoke} />
    </>
  );
}

SeoReportsMade.propTypes = {
  ws: PropTypes.string.isRequired,
  version: PropTypes.number,
  canCreate: PropTypes.bool,
};
