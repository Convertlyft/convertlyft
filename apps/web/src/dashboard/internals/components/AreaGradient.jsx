import PropTypes from 'prop-types';

/**
 * The vertical fade under an x-charts area series. One copy: StatCard and
 * SessionsChart each carried an identical `<defs><linearGradient>` that
 * differed only in its top stop opacity, so the two drifted apart the moment
 * one of them was tuned.
 *
 * `color` is written straight onto `stop-color`. That is on purpose and it is
 * the whole reason this lives here rather than being inlined: the colour handed
 * in must be a palette VARIABLE — `(theme.vars || theme).palette.primary.main`,
 * i.e. `var(--template-palette-primary-main)` — not a value read out of
 * `theme.palette`. Under `cssVariables` (AppTheme) `theme.palette` resolves to
 * the DEFAULT scheme once, at render, and never follows the toggle; a
 * `stop-color="var(…)"` does follow it. Measured in Chromium by the repo's own
 * playwright, 2026-08-24, and pinned by apps/web/tests/stat-card-scheme.test.ts.
 */
export default function AreaGradient({ color, id, opacity = 0.3 }) {
  return (
    <defs>
      <linearGradient id={id} x1="50%" y1="0%" x2="50%" y2="100%">
        <stop offset="0%" stopColor={color} stopOpacity={opacity} />
        <stop offset="100%" stopColor={color} stopOpacity={0} />
      </linearGradient>
    </defs>
  );
}

AreaGradient.propTypes = {
  color: PropTypes.string.isRequired,
  id: PropTypes.string.isRequired,
  opacity: PropTypes.number,
};
