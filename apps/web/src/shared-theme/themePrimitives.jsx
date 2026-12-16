import { createTheme, alpha } from '@mui/material/styles';

const defaultTheme = createTheme();

// MUI's cssVariables prefix. Exported because internals/severity.js names
// palette variables by hand (`var(--template-palette-…)`) to reach the live
// colour scheme; if this string and AppTheme's ever drifted apart, every
// severity chip would silently fall back to no colour at all.
export const CSS_VAR_PREFIX = 'template';

// Daylight CI system — light scheme tokens are law, sourced verbatim from
// Home Page/site/site.css (direction contract seed 924875f2). Slots marked
// "site:" carry the site token's hsl() string unchanged.
export const brand = {
  50: 'hsl(210, 100%, 95%)', // site: --brand-50
  100: 'hsl(210, 100%, 90%)', // site: --brand-100
  200: 'hsl(210, 100%, 80%)',
  300: 'hsl(210, 100%, 65%)',
  400: 'hsl(210, 98%, 48%)', // site: --brand-400
  500: 'hsl(210, 98%, 42%)', // site: --brand-500 — primary CTA fill
  600: 'hsl(210, 98%, 34%)', // site: --brand-600 — CTA hover
  700: 'hsl(210, 100%, 26%)',
  800: 'hsl(210, 100%, 21%)',
  900: 'hsl(210, 100%, 16%)',
};

export const gray = {
  50: 'hsl(220, 35%, 97%)', // site: --paper — recessed surface
  100: 'hsl(220, 15%, 92%)', // site: --line-soft
  200: 'hsl(220, 15%, 86%)', // site: --line — the hairline
  300: 'hsl(220, 15%, 75%)',
  400: 'hsl(220, 10%, 56%)',
  500: 'hsl(220, 10%, 46%)', // site: --faint
  600: 'hsl(220, 12%, 36%)', // site: --mute
  700: 'hsl(220, 18%, 24%)',
  800: 'hsl(220, 24%, 16%)',
  900: 'hsl(220, 30%, 10%)', // site: --ink
};

export const green = {
  50: 'hsl(120, 80%, 98%)',
  100: 'hsl(120, 45%, 93%)', // site: --win-bg — wash
  200: 'hsl(120, 75%, 87%)',
  300: 'hsl(120, 61%, 77%)',
  400: 'hsl(120, 44%, 53%)',
  500: 'hsl(120, 59%, 30%)', // site: --win
  600: 'hsl(120, 70%, 25%)',
  700: 'hsl(120, 75%, 16%)',
  800: 'hsl(120, 84%, 10%)',
  900: 'hsl(120, 87%, 6%)',
};

export const orange = {
  50: 'hsl(45, 100%, 97%)',
  100: 'hsl(45, 95%, 92%)', // site: --leak-bg — wash
  200: 'hsl(45, 94%, 80%)',
  300: 'hsl(45, 90%, 65%)',
  400: 'hsl(45, 90%, 45%)', // site: --leak-bar — large fills tier
  500: 'hsl(45, 90%, 35%)',
  600: 'hsl(45, 91%, 25%)', // site: --leak — text-grade amber
  700: 'hsl(45, 94%, 20%)',
  800: 'hsl(45, 95%, 16%)',
  900: 'hsl(45, 93%, 12%)',
};

export const red = {
  50: 'hsl(0, 100%, 97%)',
  100: 'hsl(0, 80%, 95%)', // site: --broken-bg — wash
  200: 'hsl(0, 94%, 80%)',
  300: 'hsl(0, 90%, 65%)',
  400: 'hsl(0, 90%, 40%)',
  500: 'hsl(0, 90%, 30%)', // site: --broken
  600: 'hsl(0, 91%, 25%)',
  700: 'hsl(0, 94%, 18%)',
  800: 'hsl(0, 95%, 12%)',
  900: 'hsl(0, 93%, 6%)',
};

export const colorSchemes = {
  light: {
    palette: {
      primary: {
        light: brand[400], // site: --brand-400
        main: brand[500], // site: --brand-500
        dark: brand[600], // site: --brand-600
        contrastText: '#fff',
      },
      info: {
        light: brand[100],
        main: brand[300],
        dark: brand[600],
        contrastText: gray[50],
      },
      warning: {
        light: '#f59e0b', // large graphic fills only — never text (voice law)
        main: '#b45309', // text, chips, dots (voice law)
        dark: orange[700],
        contrastText: '#fff',
      },
      error: {
        light: red[300],
        main: red[500], // site: --broken
        dark: red[700],
      },
      success: {
        light: green[300],
        main: green[500], // site: --win
        dark: green[700],
      },
      grey: {
        ...gray,
      },
      divider: gray[200], // site: --line — full-strength hairline, no alpha
      background: {
        default: 'hsl(210, 20%, 99%)', // site: --bg — near-white canvas
        paper: '#fff', // site: --white — raised surface
        inset: 'hsl(220, 35%, 97%)', // site: --paper — recessed surface (custom token)
      },
      // Severity chip tier (custom token) — the site's own --broken-bg /
      // --win-bg wash plus a hairline, named here so MuiChip and
      // internals/severity.js read ONE value per scheme. Every ratio below is
      // pinned by apps/web/tests/severity.test.ts against paper, inset AND
      // canvas: the washes are opaque, so the guarantee does not move with
      // whatever the chip is sitting on.
      severity: {
        // Amber ink is the site's --leak text-grade amber, not warning.main.
        // voice.md was amended (2026-08-23) to permit it precisely so the
        // amber chip could carry a real wash: #b45309 has only 5.02:1 on white
        // to spend, which capped the fill at 1.097:1 against paper.
        warnInk: orange[600], // site: --leak
        brokenWash: red[100], // site: --broken-bg · error.main on it: 7.96:1
        warnWash: orange[200], // warnInk on it: 4.92:1, fill 1.256:1 vs paper
        winWash: green[100], // site: --win-bg · success.main on it: 4.80:1
        infoWash: gray[100], // text.secondary on it: 5.93:1
        brokenLine: red[300],
        warnLine: orange[300],
        winLine: green[300],
        infoLine: gray[300],
      },
      text: {
        primary: 'hsl(220, 30%, 10%)', // site: --ink
        secondary: 'hsl(220, 12%, 36%)', // site: --mute
        faint: 'hsl(220, 10%, 46%)', // site: --faint (custom tier)
        warning: '#b45309',
      },
      action: {
        hover: alpha(gray[200], 0.2),
        selected: `${alpha(gray[200], 0.3)}`,
      },
      baseShadow: '0 1px 2px rgba(16,24,40,.04), 0 8px 24px rgba(16,24,40,.06)', // run-lift
    },
  },
  // Dark scheme — derived from the same Daylight CI token system, not inverted.
  // Grounds keep the hsl(220,…) cool cast; depth is carried by ground shift
  // (inset 5% < default 7% < paper 10%). Contrast ratios verified vs paper
  // (the lightest ground): primary 15.3:1 · secondary 8.5:1 · faint 5.9:1 —
  // all AA for body text on every ground.
  dark: {
    palette: {
      primary: {
        light: brand[300], // [removed when published: a note that named a real site or a private business detail]
        main: 'hsl(210, 98%, 55%)', // brand hue lifted for dark — 5.3:1 on paper
        dark: brand[400], // site: --brand-400 — hover deepens; ink on it 4.62:1 (brand-500 was 3.68:1)
        contrastText: 'hsl(220, 30%, 7%)', // ink-on-blue 5.6:1 (white would be 3.4:1)
      },
      info: {
        light: brand[200],
        main: brand[300], // 7.0:1 on paper
        dark: brand[500],
        contrastText: 'hsl(220, 30%, 7%)',
      },
      warning: {
        light: '#f59e0b', // large graphic fills only — never text (voice law)
        main: 'hsl(45, 90%, 55%)', // lifted text-grade amber — 10.5:1 on paper
        dark: orange[400],
        contrastText: 'hsl(220, 30%, 7%)',
      },
      error: {
        light: red[300],
        main: 'hsl(0, 90%, 60%)', // lifted for dark — 4.8:1 on paper
        dark: red[400],
      },
      success: {
        light: green[300],
        main: green[400], // 7.4:1 on paper
        dark: green[500], // site: --win
      },
      grey: {
        ...gray,
      },
      divider: 'hsl(220, 12%, 20%)', // hairline from the same family, full strength
      background: {
        default: 'hsl(220, 25%, 7%)', // canvas
        paper: 'hsl(220, 20%, 10%)', // raised surface
        inset: 'hsl(220, 30%, 5%)', // recessed surface (custom token)
      },
      // Dark severity chip tier (custom token). The previous alpha(x900, 0.5)
      // landed within 1.00–1.13:1 of paper — measured, a chip with no fill at
      // all on the green. Opaque, so the ratio holds on paper, inset and
      // canvas alike rather than moving with whatever sits behind the chip.
      severity: {
        warnInk: 'hsl(45, 90%, 55%)', // unchanged from warning.main — the
        // voice.md amendment moved the LIGHT amber only; dark already had a
        // text-grade value of its own.
        brokenWash: red[900], // error.main on it: 5.30:1
        warnWash: orange[800], // warnInk on it: 6.24:1
        winWash: green[800], // success.main on it: 6.14:1
        infoWash: gray[800], // text.secondary on it: 7.29:1
        brokenLine: red[700],
        warnLine: orange[700],
        winLine: green[700],
        infoLine: gray[700],
      },
      text: {
        primary: 'hsl(220, 30%, 94%)', // near-white, cool cast
        secondary: 'hsl(220, 15%, 72%)',
        faint: 'hsl(220, 12%, 60%)', // custom tier
        warning: 'hsl(45, 90%, 55%)',
      },
      action: {
        // same two-step alpha ladder as light, one scale step deeper
        hover: alpha(gray[600], 0.2),
        selected: alpha(gray[600], 0.3),
      },
      // Run-lift kept, not 'none': the 7%→10% ground shift alone reads faint,
      // so a soft deep-slate halo reinforces elevation without light-mode glow.
      baseShadow: '0 1px 2px hsla(220, 40%, 2%, 0.55), 0 8px 24px hsla(220, 40%, 2%, 0.45)',
    },
  },
};

export const typography = {
  fontFamily: '"Schibsted Grotesk", ui-sans-serif, system-ui, "Segoe UI", Arial, sans-serif',
  // Custom field — data/log surfaces pull this for the mono voice (S3).
  fontFamilyMono: '"JetBrains Mono", ui-monospace, "SF Mono", "Cascadia Mono", Menlo, monospace',
  h1: {
    fontSize: defaultTheme.typography.pxToRem(40),
    fontWeight: 650,
    lineHeight: 1.08,
    letterSpacing: '-0.03em',
  },
  h2: {
    fontSize: defaultTheme.typography.pxToRem(26),
    fontWeight: 650,
    lineHeight: 1.18,
    letterSpacing: '-0.02em',
  },
  h3: {
    fontSize: defaultTheme.typography.pxToRem(15),
    fontWeight: 600,
    lineHeight: 1.4,
  },
  h4: {
    fontSize: defaultTheme.typography.pxToRem(24),
    fontWeight: 650,
    lineHeight: 1.2,
  },
  h5: {
    fontSize: defaultTheme.typography.pxToRem(20),
    fontWeight: 600,
    lineHeight: 1.3,
  },
  h6: {
    fontSize: defaultTheme.typography.pxToRem(16),
    fontWeight: 600,
    lineHeight: 1.4,
  },
  subtitle1: {
    fontSize: defaultTheme.typography.pxToRem(17.5), // the site's lede
    lineHeight: 1.5,
  },
  subtitle2: {
    fontSize: defaultTheme.typography.pxToRem(14),
    fontWeight: 500,
    lineHeight: 1.5,
  },
  body1: {
    fontSize: defaultTheme.typography.pxToRem(15),
    lineHeight: 1.55,
  },
  body2: {
    fontSize: defaultTheme.typography.pxToRem(14),
    fontWeight: 400,
    lineHeight: 1.5,
  },
  caption: {
    fontSize: defaultTheme.typography.pxToRem(12),
    fontWeight: 400,
    lineHeight: 1.4,
  },
};

export const shape = {
  borderRadius: 6, // site: --r — the world's corner
};

// Full 25-slot ladder (MUI requires it); everything flat except the single
// run-lift at elevation 1, wired through the per-scheme baseShadow CSS var.
const defaultShadows = [
  'none',
  'var(--template-palette-baseShadow)',
  ...Array(23).fill('none'),
];

export const shadows = defaultShadows;
