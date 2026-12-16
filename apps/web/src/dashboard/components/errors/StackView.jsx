import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import {
  ANONYMOUS,
  BREADCRUMBS_NONE,
  BREADCRUMBS_TITLE,
  MINIFIED,
  STACK_NONE,
  STACK_TITLE,
  crumbKind,
  crumbWhen,
  frameReason,
  requestLine,
} from '../../internals/errorsDetailCopy';

// Where one error breaks, and what happened just before (Task 19; spec §9.2, §14 "stacks with source").
// The frames are the latest event's, already resolved against a source map by the server
// (packages/db/src/error-detail.ts): where one resolved, the original file, line and the few lines of
// source around it; where none did, the minified frame and the server's own reason — "No source map for
// this file", or "Not checked…" when the look-up ran out of time. The breadcrumbs are the brief's (the
// last 10, scrubbed), so the page shows exactly what an agent handed the brief is shown.

const mono = { fontFamily: 'monospace', overflowWrap: 'anywhere' };
const at = (file, line, col) => [file, line, col].filter((v) => v !== undefined && v !== null && v !== '').join(':');

function SourceLines({ orig }) {
  const ctx = orig.context;
  if (!ctx || !Array.isArray(ctx.lines) || ctx.lines.length === 0) return null;
  return (
    <Box component="pre" tabIndex={0} sx={{ ...mono, fontSize: 12, m: 0, mt: 0.5, p: 1, bgcolor: 'action.hover', borderRadius: 1, overflowX: 'auto', whiteSpace: 'pre' }}>
      {ctx.lines.map((text, i) => {
        const n = ctx.start + i;
        const here = n === orig.line;
        return (
          <Box key={n} component="span" sx={{ display: 'block', fontWeight: here ? 700 : 400 }} data-here={here ? 'true' : undefined}>
            {`${String(n).padStart(4, ' ')} ${here ? '›' : ' '} ${text}`}
          </Box>
        );
      })}
    </Box>
  );
}
SourceLines.propTypes = { orig: PropTypes.object.isRequired };

function Frame({ frame }) {
  const orig = frame.orig;
  return (
    <Box component="li" sx={{ py: 1, borderTop: '1px solid', borderColor: 'divider', listStyle: 'none', opacity: frame.in_app ? 1 : 0.8 }}>
      {orig ? (
        <>
          <Typography variant="body2" sx={{ ...mono, fontWeight: frame.in_app ? 600 : 400 }}>
            {orig.name ?? frame.fn ?? ANONYMOUS} — {at(orig.source, orig.line, orig.column)}
          </Typography>
          <SourceLines orig={orig} />
          <Typography variant="caption" sx={{ ...mono, color: 'text.secondary', display: 'block' }}>
            {MINIFIED}: {at(frame.file, frame.line, frame.col)}
          </Typography>
        </>
      ) : (
        <>
          <Typography variant="body2" sx={{ ...mono, fontWeight: frame.in_app ? 600 : 400 }}>
            {frame.fn ?? ANONYMOUS} — {at(frame.file, frame.line, frame.col)}
          </Typography>
          {frame.sym_reason && (
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
              {frameReason(frame.sym_reason)}
            </Typography>
          )}
        </>
      )}
    </Box>
  );
}
Frame.propTypes = { frame: PropTypes.object.isRequired };

export default function StackView({ kind, latestEvent }) {
  const frames = latestEvent?.frames ?? [];
  const crumbs = latestEvent?.breadcrumbs ?? [];
  return (
    <Box component="section" data-section="stack">
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 700, mb: 1 }}>
        {STACK_TITLE}
      </Typography>
      {kind !== 'exception' && latestEvent?.url ? (
        <Typography variant="body2" sx={mono}>
          {requestLine(kind, latestEvent.requestStatus, latestEvent.url)}
        </Typography>
      ) : frames.length > 0 ? (
        <Box component="ol" sx={{ p: 0, m: 0 }}>
          {frames.map((f, i) => (
            // eslint-disable-next-line react/no-array-index-key -- frames have no id, and their order is the stack.
            <Frame key={i} frame={f} />
          ))}
        </Box>
      ) : (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {STACK_NONE}
        </Typography>
      )}
      <Typography component="h4" variant="subtitle2" sx={{ mt: 2, mb: 0.5 }}>
        {BREADCRUMBS_TITLE}
      </Typography>
      {crumbs.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {BREADCRUMBS_NONE}
        </Typography>
      ) : (
        <Stack component="ol" spacing={0.5} sx={{ p: 0, m: 0, listStyle: 'none' }}>
          {crumbs.map((c, i) => (
            // eslint-disable-next-line react/no-array-index-key -- the trail is ordered and carries no id.
            <Stack component="li" key={i} direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0, sm: 1.5 }}>
              <Typography variant="caption" sx={{ color: 'text.secondary', minWidth: 104, flex: 'none' }}>
                {crumbWhen(c.at)}
              </Typography>
              <Typography variant="caption" sx={{ fontWeight: 600, minWidth: 88, flex: 'none' }}>
                {crumbKind(c.kind)}
              </Typography>
              <Typography variant="caption" sx={mono}>
                {c.text}
              </Typography>
            </Stack>
          ))}
        </Stack>
      )}
    </Box>
  );
}

StackView.propTypes = {
  kind: PropTypes.string,
  latestEvent: PropTypes.object,
};
