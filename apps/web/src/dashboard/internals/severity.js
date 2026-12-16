// Brand color semantics — single owner. Green = win, amber = leak/warn, red =
// broken. Amber text is #b45309 or the site's --leak hsl(45, 91%, 25%) in
// light (voice.md, amended 2026-08-23) and hsl(45, 90%, 55%) in dark.
// That dark value is the PRODUCT UI one; the digest email documents #e8a33d
// for the same role and the two have not been converged — see voice.md
// before copying either across that boundary.
// #f59e0b stays large graphic fills only, never text.
// Label + color always travel together — never color alone.
import { alpha } from '@mui/material/styles';
import { CSS_VAR_PREFIX } from '../../shared-theme/themePrimitives';

// Palette paths, not values: the theme carries a light AND a dark value for
// each, and with `cssVariables` on, theme.palette.mode is the DEFAULT scheme at
// runtime, not the live one — so a colour picked in JS cannot follow the
// toggle. Naming the variable lets CSS resolve it per scheme instead.
// Ratios (both schemes, every ground): apps/web/tests/severity.test.ts.
export const SEVERITY_TOKENS = {
  broken: { ink: 'error-main', wash: 'severity-brokenWash', line: 'severity-brokenLine' },
  warn: { ink: 'severity-warnInk', wash: 'severity-warnWash', line: 'severity-warnLine' },
  win: { ink: 'success-main', wash: 'severity-winWash', line: 'severity-winLine' },
  info: { ink: 'text-secondary', wash: 'severity-infoWash', line: 'severity-infoLine' },
};

const cssVar = (path) => `var(--${CSS_VAR_PREFIX}-palette-${path})`;
const token = (key) =>
  Object.fromEntries(Object.entries(SEVERITY_TOKENS[key]).map(([slot, path]) => [slot, cssVar(path)]));

// `.color` stays a plain light-scheme hex on purpose: it is read raw by SVG
// stroke/fill attributes and passed to alpha(), which throws on a var() string.
// It is NOT an ink — it is a light-scheme value and paints the same in both
// schemes (#16a34a is 3.30:1 on paper). Anything that ends up in a CSS
// `color`/`borderColor` must use `.ink`; a test scans the tree for that.
export const SEVERITIES = {
  broken: { label: 'Fix', color: '#dc2626', ...token('broken') },
  warn: { label: 'Watch', color: '#b45309', ...token('warn') },
  win: { label: 'OK', color: '#16a34a', ...token('win') },
  info: { label: 'Note', color: '#64748b', ...token('info') },
};

export const SEVERITY_ORDER = ['broken', 'warn', 'win', 'info'];

// Reverse lookup. A call site may hand tinted() the severity key, the legacy
// hex, or the scheme-aware ink token — all three name the same severity, so a
// lookup table feeding BOTH a chip and an `sx` colour cannot be mis-swept.
const BY_VALUE = new Map(
  Object.entries(SEVERITIES).flatMap(([key, s]) => [
    [key, key],
    [s.color.toLowerCase(), key],
    [s.ink.toLowerCase(), key],
  ]),
);

// The label is a child element, and shared-theme's `color="default"` Chip
// variant gives it its own `color: text.secondary`. A child with an explicit
// declaration never inherits the root's, so sx `color` alone leaves every chip
// grey — hence the two child rules, matching the theme's semantic variants.
const chip = (color, bgcolor, line) => ({
  bgcolor,
  color,
  fontWeight: 600,
  // The theme root already reserves `1px solid transparent`, so naming a
  // colour here costs no layout and makes the box identical to every other
  // chip. It is load-bearing, not decoration: light win and dark broken are
  // luminance-trapped — their ink leaves so little headroom that NO wash can
  // be both AA and visible (best fill 1.05:1 and 1.01:1 against a recessed
  // ground). On those two the hairline is the only thing carrying the edge.
  border: line ? `1px solid ${line}` : 0,
  '& .MuiChip-label': { color: 'inherit' },
  '& .MuiChip-icon': { color: 'inherit' },
});

// Soft-tinted chip styling. Takes a severity key ('warn') or, as before, the
// raw semantic hex; anything else keeps the old self-tint behaviour.
export const tinted = (color) => {
  const s = SEVERITIES[BY_VALUE.get(String(color).toLowerCase())];
  return s ? chip(s.ink, s.wash, s.line) : chip(color, alpha(color, 0.13));
};

/**
 * LARGE GRAPHIC FILLS ONLY — never text, never a chip label, never a border
 * around text. voice.md is unamended on this point: `#f59e0b` is the fill-tier
 * amber and `#b45309` (or the site's --leak) is the text tier. The name says
 * FILL so it cannot be reached for by mistake, and a test fails the build if it
 * ever turns up in a `color:` or `borderColor:`.
 *
 * It is a literal, not a `var()` like `.ink`/`.wash`, because its one caller is
 * a canvas gradient and `ctx.fillStyle` cannot resolve a CSS custom property —
 * canvas has no cascade to read it from. The cost is that it does not follow
 * the colour scheme, which is fine for a saturated overlay carrying its own
 * legend and would never be acceptable for a label.
 */
export const WARN_GRAPHIC_FILL = '#f59e0b';

// The audit dictionary's severities (critical/warning/info) in this file's
// colours, so the issue views never pick their own.
export const ISSUE_SEVERITY = {
  critical: SEVERITIES.broken,
  warning: SEVERITIES.warn,
  info: SEVERITIES.info,
};
