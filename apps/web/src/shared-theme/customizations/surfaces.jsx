// Daylight CI grammar — every surface is a flat paper card: 1px hairline,
// radius 6, no elevation. Accordions follow the site's FAQ: each item its
// own card with an 8px gap (site.css .faq details).

/* eslint-disable import/prefer-default-export */
export const surfacesCustomizations = {
  // CVL-580 L4: a fold-out's summary line (<details><summary>, e.g. "Show each connection") is 44px on a phone (was
  // 21). Accordion summaries are 48px already.
  MuiCssBaseline: {
    styleOverrides: (theme) => ({
      [theme.breakpoints.down('sm')]: { summary: { minHeight: 44, paddingBlock: 12, boxSizing: 'border-box' } },
    }),
  },
  MuiAccordion: {
    defaultProps: {
      elevation: 0,
      disableGutters: true,
    },
    styleOverrides: {
      root: ({ theme }) => ({
        overflow: 'clip',
        backgroundColor: (theme.vars || theme).palette.background.paper,
        border: `1px solid ${(theme.vars || theme).palette.divider}`,
        borderRadius: (theme.vars || theme).shape.borderRadius,
        boxShadow: 'none',
        marginBottom: 8,
        ':before': {
          backgroundColor: 'transparent',
        },
      }),
    },
  },
  MuiAccordionSummary: {
    styleOverrides: {
      root: ({ theme }) => ({
        border: 'none',
        borderRadius: (theme.vars || theme).shape.borderRadius,
        padding: '0 16px',
        fontSize: '14.5px', // site: .faq summary
        fontWeight: 600,
        '&:hover': {
          backgroundColor: (theme.vars || theme).palette.background.inset,
        },
        '&:focus-visible': { backgroundColor: 'transparent' },
      }),
      content: {
        fontSize: '14.5px',
        fontWeight: 600,
      },
    },
  },
  MuiAccordionDetails: {
    styleOverrides: {
      root: ({ theme }) => ({
        border: 'none',
        fontSize: '14px',
        color: (theme.vars || theme).palette.text.secondary,
      }),
    },
  },
  MuiPaper: {
    defaultProps: {
      elevation: 0,
    },
  },
  MuiCard: {
    styleOverrides: {
      root: ({ theme }) => ({
        padding: 20, // site: .card
        gap: 16,
        transition: 'background 120ms ease, border-color 120ms ease',
        backgroundColor: (theme.vars || theme).palette.background.paper,
        borderRadius: (theme.vars || theme).shape.borderRadius,
        border: `1px solid ${(theme.vars || theme).palette.divider}`,
        boxShadow: 'none',
      }),
    },
  },
  MuiCardContent: {
    styleOverrides: {
      root: {
        padding: 0,
        '&:last-child': { paddingBottom: 0 },
      },
    },
  },
  MuiCardHeader: {
    styleOverrides: {
      root: {
        padding: 0,
      },
    },
  },
  MuiCardActions: {
    styleOverrides: {
      root: {
        padding: 0,
      },
    },
  },
};
