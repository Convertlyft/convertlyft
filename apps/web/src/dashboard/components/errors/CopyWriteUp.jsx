import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded';
import { CONNECT_BASE } from '../../internals/channels-logic';
import { NO_TITLE } from '../../internals/errorsCopy';
import {
  COPIED_SHORT,
  COPY_BLOCKED,
  COPY_UNREAD,
  COPY_WRITE_UP,
  COPYING,
  OPEN_THE_ERROR,
  copyLabel,
  copyRenderingKey,
  writeClipboard,
} from '../../internals/errorsList';
import { OpenIssue } from './IssueList';

// A row's "Copy write-up" (Errors list redesign, brief.json change 8; spec §10, §11): one press hands the
// error over, where it took opening the error and waiting for its page. The write-up is the one the error's
// own page copies: GET /connect/errors/issue builds it (free, no model) and its copy door names it
// (`copyRenderingKey`). It is fetched when pressed, and the clipboard is handed the fetch while the press
// still counts, so Safari does not drop it. Pressed, it reads "Copied" for 4 s; the room's toast says where
// to paste it. If the browser refuses, or the write-up could not be read, the row says so and links to
// the error's page, where it can be copied by hand.

const VISUALLY_HIDDEN = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };
const DONE_MS = 4000;

/** The write-up for one issue, as GET /connect/errors/issue words it for this window. */
export async function fetchWriteUp({ ws, fingerprint, from, to }, fetcher = globalThis.fetch) {
  const q = `ws=${ws}&fingerprint=${encodeURIComponent(fingerprint)}${from && to ? `&from=${from}&to=${to}` : ''}`;
  const res = await fetcher(`${CONNECT_BASE}/connect/errors/issue?${q}`);
  if (!res.ok) throw Object.assign(new Error('unread'), { unread: true });
  const detail = await res.json();
  const key = copyRenderingKey(detail);
  const text = key ? detail?.renderings?.[key] : null;
  if (typeof text !== 'string' || !text) throw Object.assign(new Error('unread'), { unread: true });
  return text;
}

/** The button's place while the room is still asking whether this seat may act, so no row reflows. */
export function CopySlot() {
  return <Box aria-hidden="true" data-copy-slot sx={{ width: { xs: 40, sm: 132 }, height: { xs: 40, sm: 30 } }} />;
}

export default function CopyWriteUp({ it, ws, from, to, onCopied }) {
  const [state, setState] = React.useState('idle'); // idle | busy | done | blocked | unread
  const timer = React.useRef(null);
  const open = React.useContext(OpenIssue);
  React.useEffect(() => () => clearTimeout(timer.current), []);
  const title = it.title || NO_TITLE;

  const press = async () => {
    setState('busy');
    const text = fetchWriteUp({ ws, fingerprint: it.fingerprint, from, to });
    try {
      await writeClipboard(text);
      setState('done');
      onCopied?.();
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setState('idle'), DONE_MS);
    } catch (e) {
      const unread = await text.then(() => false, () => true);
      setState(unread || e?.unread ? 'unread' : 'blocked');
    }
  };

  const done = state === 'done';
  const failed = state === 'blocked' || state === 'unread';
  let word = COPY_WRITE_UP;
  if (state === 'busy') word = COPYING;
  else if (done) word = COPIED_SHORT;
  return (
    <Box sx={{ textAlign: 'right' }}>
      <Button
        size="small"
        variant="text"
        onClick={press}
        disabled={state === 'busy'}
        aria-busy={state === 'busy' ? 'true' : undefined}
        aria-label={done ? `Copied the write-up for ${title}` : copyLabel(title)}
        startIcon={done ? <CheckRoundedIcon /> : <ContentCopyRoundedIcon />}
        sx={(theme) => ({
          whiteSpace: 'nowrap',
          ...(done ? { color: 'text.primary' } : {}),
          // Phone: a 40 x 40 icon button pinned top right of the row, the same name read aloud.
          [theme.breakpoints.down('sm')]: {
            minWidth: 40, width: 40, height: 40, borderRadius: '20px', p: 0,
            '& .MuiButton-startIcon': { m: 0 },
            '& .copy-word': VISUALLY_HIDDEN,
          },
        })}
      >
        <span className="copy-word">{word}</span>
      </Button>
      {failed && (
        <Typography variant="caption" role="status" sx={{ display: 'block', color: 'text.secondary', mt: 0.5, textAlign: 'left' }}>
          {state === 'unread' ? COPY_UNREAD : COPY_BLOCKED}{' '}
          {open ? <Link href={open.href(it.fingerprint)}>{OPEN_THE_ERROR}</Link> : null}
        </Typography>
      )}
    </Box>
  );
}

CopyWriteUp.propTypes = {
  from: PropTypes.string,
  it: PropTypes.object.isRequired,
  onCopied: PropTypes.func,
  to: PropTypes.string,
  ws: PropTypes.string.isRequired,
};
