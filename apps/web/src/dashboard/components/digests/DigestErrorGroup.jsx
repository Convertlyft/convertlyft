import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { formatRoute } from '../../internals/route';
import { errorGroup } from '../../internals/digestsPage';
import { Block, TextToggle } from './DigestBits';

/**
 * A day's new errors as ONE group (Digests redesign, app audit 2026-09-30): the day's count and what
 * kind they were, the three that reached the most people — each opening THAT error — and the rest one
 * click away in place. An error regrouped since the email has no page of its own, so it gets no link,
 * and the group says why. People are never summed across errors: one person can hit several.
 */
export default function DigestErrorGroup({ day, ws }) {
  const [all, setAll] = React.useState(false);
  const g = errorGroup(day, { all });
  const caption = { color: 'text.secondary', display: 'block' };
  return (
    <Block sev="broken" word="Broken">
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        {g.head}{' '}
        <Link href={formatRoute({ page: 'errors', ws }, {})} variant="body2" sx={{ whiteSpace: 'nowrap' }}>
          {g.see}
        </Link>
      </Typography>
      <Box component="ul" sx={{ maxWidth: 720, m: 0, mt: 1, p: 0, listStyle: 'none', borderTop: 1, borderColor: 'divider' }}>
        {g.rows.map((r) => (
          <Box
            component="li"
            key={r.key}
            sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr) auto 40px', md: 'minmax(0, 1fr) auto 44px' }, columnGap: { xs: 1.25, md: 2 }, alignItems: 'center', minHeight: 34, py: '2px', borderBottom: 1, borderColor: 'divider' }}
          >
            <Typography
              variant="caption"
              title={r.full}
              data-digest-name=""
              sx={(t) => ({
                fontFamily: t.typography.fontFamilyMono,
                minWidth: 0, fontSize: 12.5, overflow: 'hidden',
                // A phone has no hover title, so the name wraps to two lines there instead of an ellipsis.
                textOverflow: { md: 'ellipsis' }, whiteSpace: { md: 'nowrap' },
                display: { xs: '-webkit-box', md: 'block' }, WebkitLineClamp: { xs: 2 }, WebkitBoxOrient: { xs: 'vertical' }, overflowWrap: 'anywhere',
              })}
            >
              {r.name}
            </Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', textAlign: 'right', whiteSpace: 'nowrap', fontSize: 13 }}>{r.people}</Typography>
            {r.issue ? (
              <Link href={formatRoute({ page: 'errors', ws, params: { issue: r.issue } }, {})} variant="body2" aria-label={`Open ${r.name}`} sx={{ justifySelf: 'end', fontSize: 13 }}>
                Open
              </Link>
            ) : (
              <span />
            )}
          </Box>
        ))}
      </Box>
      {g.more && (
        <TextToggle open={all} onClick={() => setAll((v) => !v)}>
          {g.more}
        </TextToggle>
      )}
      {g.beyond && <Typography variant="caption" sx={caption}>{g.beyond}</Typography>}
      {g.window && <Typography variant="caption" sx={caption}>{g.window}</Typography>}
      {g.regrouped && <Typography variant="caption" sx={caption}>{g.regrouped}</Typography>}
    </Block>
  );
}

DigestErrorGroup.propTypes = { day: PropTypes.object.isRequired, ws: PropTypes.string };
