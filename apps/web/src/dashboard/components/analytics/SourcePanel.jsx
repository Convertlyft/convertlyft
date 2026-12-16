import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import DetailPanel from '../../blocks/DetailPanel';
import { C, LOOK_C } from '../../../shared-theme/lookC';
import { useLiveJson } from '../../internals/useLiveJson';
import { fullNumber } from '../../internals/liveFormat';
import { landingRows, EXPECTED_FLOOR } from '../../internals/sourcesModel';
import { RESULTS, SHELL } from '../../../../../../packages/db/src/owner-words';

const TONE = { up: C.up, down: C.down };

/**
 * CVL-388 S15a: one source opened — its landing pages against that source's own average result rate
 * (internals/sourcesModel.js), from /sources, read only while the panel is open. A page is compared only
 * where at least EXPECTED_FLOOR results were expected; "Watch visits" opens the source's visits.
 */
export default function SourcePanel({ code, row, url, sessionsHref, siteType = null, onClose }) {
  const w = RESULTS[siteType] ?? RESULTS.unknown; // the site's own result word, as Home says it
  const { data, error } = useLiveJson(code && url ? url : null);
  const source = data?.sources?.find((s) => s.source === code) ?? null;
  const rows = source ? landingRows(data.pages, source) : [];
  // Recordings filters by the stored channel: the AI row opens the AI-answer links (the larger of the two).
  const watch = code ? sessionsHref(code === 'ai_tools' ? 'llm_referral' : code) : null;
  return (
    <DetailPanel open={Boolean(code)} title={row?.name ?? ''} onClose={onClose}>
      <Box data-panel="source" sx={{ display: 'grid', gap: 1.5 }}>
        {row ? (
          <Box sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary' }}>
            {`${fullNumber(row.visits)} visits · ${fullNumber(row.conversions)} ${w.many} · ${row.rate}. Pages are compared with this average where at least ${EXPECTED_FLOOR} ${w.many} were expected.`}
          </Box>
        ) : null}
        {watch ? <Link href={watch} underline="hover" sx={{ minHeight: LOOK_C.tap, display: 'inline-flex', alignItems: 'center' }}>{SHELL.watchVisits}</Link> : null}
        {error ? <Box sx={{ fontSize: LOOK_C.type.body }}>Couldn’t load this source’s pages. Nothing you did caused it.</Box> : null}
        {!error && !data ? [0, 1, 2].map((i) => <Skeleton key={i} variant="rounded" height={44} />) : null}
        {data && rows.length === 0 ? <Box sx={{ fontSize: LOOK_C.type.body, color: 'text.secondary' }}>No landing pages from this source in these days.</Box> : null}
        {rows.length > 0 ? (
          <Box component="ul" aria-label="Landing pages" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.5 }}>
            {rows.map((r) => (
              <Box component="li" key={r.path} sx={{ py: 1, borderBottom: `${LOOK_C.line} solid`, borderColor: 'divider' }}>
                <Box sx={{ fontSize: LOOK_C.type.body, overflowWrap: 'anywhere' }}>{r.path}</Box>
                <Box sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary' }}>
                  {`${fullNumber(r.visits)} visits · ${fullNumber(r.conversions)} ${w.many} · `}
                  <Box component="span" sx={{ color: TONE[r.vs.kind] ?? 'text.secondary' }}>{r.vs.text}</Box>
                </Box>
              </Box>
            ))}
          </Box>
        ) : null}
      </Box>
    </DetailPanel>
  );
}

SourcePanel.propTypes = {
  code: PropTypes.string,
  row: PropTypes.object,
  url: PropTypes.string,
  sessionsHref: PropTypes.func.isRequired,
  siteType: PropTypes.string,
  onClose: PropTypes.func.isRequired,
};
