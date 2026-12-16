import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { groupApps } from '../../internals/connect-your-ai';
import { tokenListRead } from '../../internals/developer-tokens';

// One row per site you belong to (CVL-388 S29): which AI apps are connected to it, or
// "Not connected yet" with a button that opens this page for that site. Each site has
// its own address, so each is connected on its own.
// ponytail: one /api/tokens read per site; batch into one read if an owner ever has dozens.

export default function SiteRows({ ws, workspaces, onWsChange, reload }) {
  const [reads, setReads] = React.useState({});
  const ids = (workspaces ?? []).map((w) => w.id).join(',');
  React.useEffect(() => {
    let live = true;
    setReads({});
    for (const w of workspaces ?? []) {
      connectCall(`/api/tokens?ws=${w.id}`).then((res) => {
        if (live) setReads((r) => ({ ...r, [w.id]: tokenListRead(res) }));
      });
    }
    return () => { live = false; };
  }, [ids, reload]);

  if (!workspaces || workspaces.length < 2) return null;
  return (
    <Stack component="ul" spacing={1} aria-label="Your sites" sx={{ listStyle: 'none', p: 0, m: 0, mb: 2 }}>
      {workspaces.map((w) => {
        const read = reads[w.id];
        const apps = read?.state === 'ready' ? groupApps(read.tokens).map((a) => a.app) : null;
        const line = !read ? 'Reading…' : apps === null ? 'Could not read its AI apps' : apps.length ? `Connected: ${apps.join(', ')}` : 'Not connected yet';
        const here = w.id === ws;
        return (
          <Stack key={w.id} component="li" direction="row" sx={{ gap: 1.5, alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{w.name}</Typography>
            {/* CVL-614 #15: on a phone the status takes its own line under the name, so "Reading…" turning into
                "Connected: Claude, Cursor" no longer wraps the row and pushes the room down. */}
            <Typography variant="body2" sx={{ color: 'text.secondary', flex: '1 1 auto', flexBasis: { xs: '100%', sm: 'auto' }, order: { xs: 2, sm: 0 } }}>{line}</Typography>
            {here ? (
              <Typography variant="caption" sx={{ color: 'text.secondary', order: { xs: 1, sm: 0 }, ml: { xs: 'auto', sm: 0 } }}>Shown below</Typography>
            ) : (
              <Button size="small" variant="outlined" onClick={() => onWsChange(w.id)} sx={{ order: { xs: 1, sm: 0 }, ml: { xs: 'auto', sm: 0 } }}>{apps?.length ? 'Open' : 'Connect'}</Button>
            )}
          </Stack>
        );
      })}
    </Stack>
  );
}

SiteRows.propTypes = {
  ws: PropTypes.string,
  workspaces: PropTypes.array,
  onWsChange: PropTypes.func.isRequired,
  reload: PropTypes.number,
};
