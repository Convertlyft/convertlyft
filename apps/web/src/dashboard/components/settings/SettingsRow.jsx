import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { useReducedMotion } from '../../internals/reduced-motion';

// The two shapes every Settings section is made of (redesign, app audit
// 2026-09-30): an outlined section with a plain heading and one sentence, and
// rows inside it — the label and one plain sentence on the left, the value or
// control on the right, split by a hairline. Below md the control drops under
// the sentence at full width (Linear's settings rows; Hotjar's sections).

export const GUTTER = { xs: 2, sm: 2.5 };

export function SettingsSection({ id, title, caption, action, children }) {
  return (
    <Card
      component="section"
      id={id}
      aria-labelledby={`${id}-h`}
      variant="outlined"
      sx={{ p: 0, scrollMarginTop: 16 }}
    >
      <Stack
        direction="row"
        sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, px: GUTTER, pt: 2 }}
      >
        <Typography component="h3" variant="subtitle2" id={`${id}-h`} sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
        {action}
      </Stack>
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', px: GUTTER, pt: 0.25, pb: 1.75 }}>
        {caption}
      </Typography>
      {children}
    </Card>
  );
}

SettingsSection.propTypes = {
  action: PropTypes.node,
  caption: PropTypes.node,
  children: PropTypes.node,
  id: PropTypes.string.isRequired,
  title: PropTypes.string.isRequired,
};

/** One setting. `id` names the label, which names the row (role="group"). */
export function SettingsRow({ id, label, help, children }) {
  return (
    <Box
      role="group"
      aria-labelledby={id}
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) 320px' },
        columnGap: 4,
        rowGap: 1.5,
        alignItems: 'start',
        px: GUTTER,
        py: 2,
        borderTop: '1px solid',
        borderColor: 'divider',
      }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Typography component="h4" variant="subtitle2" id={id}>
          {label}
        </Typography>
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.25, maxWidth: '64ch', lineHeight: 1.5 }}>
          {help}
        </Typography>
      </Box>
      <Box sx={{ minWidth: 0 }}>{children}</Box>
    </Box>
  );
}

SettingsRow.propTypes = {
  children: PropTypes.node,
  help: PropTypes.node,
  id: PropTypes.string.isRequired,
  label: PropTypes.string.isRequired,
};

/** A row's value while it loads: a line or two in the row's own shape, never the page placeholder. */
export function RowSkeleton({ lines = 2 }) {
  const animation = useReducedMotion() ? false : 'wave';
  return (
    <Box aria-busy="true">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} animation={animation} variant="text" width={i ? '55%' : '80%'} height={20} />
      ))}
    </Box>
  );
}

RowSkeleton.propTypes = { lines: PropTypes.number };

/** A short line in place of a value that could not be read. */
export function CantLoad({ children = "Can't load right now." }) {
  return (
    <Typography variant="body2" sx={{ color: 'text.secondary' }}>
      {children}
    </Typography>
  );
}

CantLoad.propTypes = { children: PropTypes.node };
