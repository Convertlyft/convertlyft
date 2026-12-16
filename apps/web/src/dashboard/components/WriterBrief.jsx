import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { connectCall } from '../internals/connect-call';
import { ActionButton } from '../seo/room/action';
import { StateCard, TableSkeleton } from '../seo/room/kit';
import { pathOf } from '../seo/room/format';
import BriefFacts from '../seo/room/screens/BriefFacts';
import { itemLabel, optionsOf } from '../seo/room/screens/BriefDrawer';
import { briefCopy, writeBrief } from '../seo/room/briefCopy';
import { RESULTS, SEO_ACTION as A, SEO_BRIEFS as BW } from '../../../../../packages/db/src/owner-words';

// CVL-388 S28-b — THE ONE BRIEF AN INVITED WRITER READS: #/writer-brief/<brief id>, signed in, no seat on the site
// (GET /connect/brief-access/brief, an allow-list of the brief). The owner's brief page, minus the site's own numbers
// (BriefFacts writer: no "Why this page", no "What to keep") and minus every way into the rest of the site.

export default function WriterBrief({ briefId, signedInAs, onSignOut }) {
  const [state, setState] = React.useState({ loading: true, b: null, missing: false, failed: false });
  const [tick, setTick] = React.useState(0);
  const [picked, setPicked] = React.useState(null);
  const [refused, setRefused] = React.useState(false);
  React.useEffect(() => {
    let live = true;
    connectCall(`/connect/brief-access/brief?id=${encodeURIComponent(briefId)}`).then((r) => {
      if (!live) return;
      setState({ loading: false, b: r.status === 200 ? r.body.brief : null, missing: r.status === 404, failed: r.status !== 200 && r.status !== 404 });
    });
    return () => { live = false; };
  }, [briefId, tick]);

  const b = state.b;
  const s = b?.suggestions ?? {};
  const titles = optionsOf(s.titleOptions, s.title);
  const chosen = titles.includes(picked) ? picked : titles[0] ?? null;
  const ready = b?.suggestionsStatus === 'ready';
  // #1839 review: only a complete, on-target brief is a plan to write from (S1b: nothing empty is offered as one).
  const notReady = b && (b.state !== 'complete' || b.relevance?.offTarget === true);
  // Short, as the owner's Copy brief: the press says Copying… then ✓ Copied; a refused copy says what to do instead.
  const copy = ready ? (
    <ActionButton kind="short" variant="contained" label={BW.copyBrief} busyLabel={A.copying} doneLabel={A.copied}
      run={() => writeBrief(briefCopy({ ...b, suggestions: { ...s, titleOptions: [chosen, ...titles.filter((t) => t !== chosen)].filter(Boolean) } }, BW, RESULTS.unknown.many, itemLabel))
        .then(() => { setRefused(false); return true; }, () => { setRefused(true); return false; })} />
  ) : null;

  return (
    <Box component="main" sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: { xs: 2, md: 4 }, py: 1.5, borderBottom: 1, borderColor: 'divider' }}>
        <Typography component="a" href="/" sx={{ fontWeight: 700, fontSize: 20, color: 'primary.main', textDecoration: 'none', flexGrow: 1 }}>convertlyft</Typography>
        {signedInAs ? <Typography variant="body2" sx={{ color: 'text.secondary', display: { xs: 'none', sm: 'block' } }}>{signedInAs}</Typography> : null}
        {onSignOut ? <Button size="small" onClick={onSignOut}>Sign out</Button> : null}
      </Stack>
      <Box sx={{ px: { xs: 2, md: 4 }, py: 3, maxWidth: 1400, mx: 'auto' }}>
        {state.loading ? <TableSkeleton rows={6} /> : state.missing ? (
          <StateCard kind="empty" title="This brief isn't shared with you" text="The invite may have been withdrawn. Ask the person who invited you." />
        ) : state.failed ? (
          <StateCard kind="failed" title="This brief did not load" text="Our service did not answer." action={<Button variant="contained" onClick={() => setTick((t) => t + 1)}>Retry</Button>} />
        ) : notReady ? (
          <StateCard kind="empty" title="This brief isn't ready yet" text="Ask the person who invited you." />
        ) : (
          <>
            <Stack direction="row" spacing={2} sx={{ alignItems: 'center', mb: 0.5 }}>
              <Typography component="h1" variant="h5" sx={{ flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                {BW.briefHeading} · {b.page ? pathOf(b.page) : `${BW.newPage} for “${b.keyword}”`}
              </Typography>
              {copy}
            </Stack>
            {refused ? <Typography role="alert" variant="body2" sx={{ color: 'error.main', mb: 1 }}>{BW.copyFailed} {BW.copyNext}</Typography> : null}
            <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>
              Shared with you to write. You see this brief only. The search to win: “{b.keyword}”.
            </Typography>
            <BriefFacts b={b} writer titles={ready ? titles : []} title={chosen} onTitle={setPicked} metas={ready ? optionsOf(s.metaOptions, s.meta) : []} />
          </>
        )}
      </Box>
    </Box>
  );
}
WriterBrief.propTypes = { briefId: PropTypes.string.isRequired, signedInAs: PropTypes.string, onSignOut: PropTypes.func };
