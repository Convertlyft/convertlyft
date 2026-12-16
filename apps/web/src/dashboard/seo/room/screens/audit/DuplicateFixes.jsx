// CVL-461 S32 — Site audit's "one page at several addresses" card: each duplicate group as one fix.
// CVL-787 (owner, 4 Nov: "looks broken"): the count and at most 3 one-line groups; the rest, and each group's addresses
// with its fix, open with the room's More / Less. Tracking tags hidden; a long path cut with "…", the full address its title.
import * as React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SEO_ACTION as A } from '../../../../../../../../packages/db/src/owner-words';
import { ContentCard } from '../../kit';
import { GROUPS_FIRST, addressCount, countLine, distinctPaths, duplicateFixesShown, fixLine, othersLine, pathTitle, shownAddress, shownPath, taggedLine } from './duplicate-words';

const ONE_LINE = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/** A path on one line, cut with "…" when long; `title` is the full address. `rest` stays whole beside it. */
function AddressLine({ path, title, rest, variant = 'body2' }) {
  return (
    <Stack direction="row" spacing={0.75} sx={{ minWidth: 0, alignItems: 'baseline' }}>
      <Typography variant={variant} title={title} sx={{ ...ONE_LINE, color: variant === 'caption' ? 'text.secondary' : undefined }}>{path}</Typography>
      {rest ? <Typography variant={variant} sx={{ color: 'text.secondary', flexShrink: 0, whiteSpace: 'nowrap' }}>{rest}</Typography> : null}
    </Stack>
  );
}

export default function DuplicateFixes({ summary }) {
  const [open, setOpen] = React.useState(false);
  const fixes = duplicateFixesShown(summary);
  if (!fixes) return null;
  return (
    <ContentCard label="One page at several addresses">
      <Stack spacing={1} sx={{ p: 2, minWidth: 0 }}>
        <Typography variant="subtitle2">One page at several addresses</Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>{countLine(fixes)}</Typography>
        {(open ? fixes : fixes.slice(0, GROUPS_FIRST)).map((f) => (
          <Stack key={f.members[0]} data-dup-group="" spacing={0.25} sx={{ minWidth: 0 }}>
            <AddressLine path={shownPath(shownAddress(f))} title={shownAddress(f)} rest={othersLine(f)} />
            {open ? (
              <>
                <Typography variant="caption">{fixLine(f)}{f.by === 'reader' ? ' (checked by our page reader)' : ''}</Typography>
                {distinctPaths(f.members).map(({ path, urls }) => <AddressLine key={path} path={path} title={pathTitle(urls)} rest={taggedLine(urls)} variant="caption" />)}
                {f.more ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>and {f.more} more</Typography> : null}
              </>
            ) : null}
          </Stack>
        ))}
        <Box>
          <Button size="small" data-card-more="" aria-expanded={open} onClick={() => setOpen(!open)} sx={{ px: 1, ml: -1 }}>
            {open ? A.cardLess : A.cardMore.replace('{n}', String(addressCount(fixes)))}
          </Button>
        </Box>
      </Stack>
    </ContentCard>
  );
}
