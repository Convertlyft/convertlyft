import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { formatRoute } from '../../internals/route';
import { EMAIL_NEXT_STEP_LABEL } from '../../../../../../packages/db/src/digest-email-copy';
import {
  findingBlocks, footerLine, funnelLine, notCheckedLine, quietLimit, quietLine, recountLead, recountedAt, subjectLine,
} from '../../internals/digestsPage';
import DigestErrorGroup from './DigestErrorGroup';
import { Block, TextToggle } from './DigestBits';

/**
 * One open day (Digests redesign, app audit 2026-09-30): the subject as it landed, then the findings in
 * the order of the row's chips, each in the email's own words with its one link, the limit beside it,
 * and the email's numbers behind a disclosure; then what was watched.
 */

const CAPTION = { color: 'text.secondary', display: 'block' };

export const routeHref = (ws, action) => formatRoute({ page: action.page, ws, params: action.params }, {});

function Finding({ block, ws }) {
  const [numbers, setNumbers] = React.useState(false);
  const { rendered, action, limit } = block;
  return (
    <Block sev={block.sev} word={block.word}>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        {rendered.headline}{' '}
        {action && (
          <Link href={routeHref(ws, action)} variant="body2" sx={{ whiteSpace: 'nowrap' }}>
            {action.label}
          </Link>
        )}
      </Typography>
      {limit && <Typography variant="caption" sx={CAPTION}>{limit}</Typography>}
      <TextToggle open={numbers} onClick={() => setNumbers((v) => !v)} chevron>
        The numbers behind this
      </TextToggle>
      {numbers && (
        <Box component="ul" sx={{ m: 0, mt: 0.5, py: '2px', pl: 1.5, listStyle: 'none', borderLeft: 2, borderColor: 'divider', '& li + li': { mt: 0.5 } }}>
          {rendered.detail.map((line) => (
            <Typography key={line} component="li" variant="caption" sx={CAPTION}>{line}</Typography>
          ))}
          <Typography component="li" variant="caption" sx={CAPTION}>
            <Box component="b" sx={{ fontWeight: 600, color: 'text.primary' }}>{EMAIL_NEXT_STEP_LABEL}</Box> {rendered.next_step}
          </Typography>
        </Box>
      )}
    </Block>
  );
}
Finding.propTypes = { block: PropTypes.object.isRequired, ws: PropTypes.string };

function Footer({ day, withFunnel }) {
  const w = day.watched ?? {};
  const numbers = footerLine(w, day.date);
  const funnel = withFunnel ? funnelLine(w) : null;
  if (!numbers && !funnel) return null;
  return (
    <Typography variant="caption" component="p" sx={{ ...CAPTION, mb: 0, mt: '14px !important', pt: 1.25, borderTop: 1, borderColor: 'divider' }}>
      {numbers && <span style={{ display: 'block' }}>{numbers}</span>}
      {funnel && <span style={{ display: 'block' }}>{funnel}</span>}
    </Typography>
  );
}
Footer.propTypes = { day: PropTypes.object.isRequired, withFunnel: PropTypes.bool };

export default function DigestDayBody({ day, ws, site }) {
  const blocks = findingBlocks(day);
  const quiet = !(day.findings?.length > 0);
  const w = day.watched ?? {};
  const limit = quiet ? quietLimit(w) : null;
  const notChecked = notCheckedLine(day);
  return (
    <Box sx={{ '& > * + *': { mt: 1.75 } }}>
      <Typography variant="caption" component="p" sx={{ ...CAPTION, m: 0 }}>
        {recountedAt(day) ? recountLead(day) : subjectLine(day, site)}
      </Typography>
      {quiet && <Typography variant="body2">{quietLine(day)}</Typography>}
      {limit && <Typography variant="body2" sx={{ color: 'text.secondary', mt: '6px !important' }}>{limit}</Typography>}
      {blocks.map((b, i) =>
        b.kind === 'errors' ? (
          <DigestErrorGroup key="errors" day={day} ws={ws} />
        ) : (
          <Finding key={`${b.finding.type}-${i}`} block={b} ws={ws} />
        ),
      )}
      {notChecked && <Typography variant="body2">{notChecked}</Typography>}
      <Footer day={day} withFunnel={!quiet || w.transitions_checked > 0} />
    </Box>
  );
}

DigestDayBody.propTypes = { day: PropTypes.object.isRequired, ws: PropTypes.string, site: PropTypes.string };
