import { alpha } from '@mui/material/styles';
import { gray, green, orange, red } from '../themePrimitives';

// Daylight CI grammar — alerts are semantic text-on-wash pairs (win / leak /
// broken), flat, radius 6, with a minimal 3px left accent (site.css .finding).
// Amber follows voice law: text-grade amber only; #f59e0b never as text.

const accent = (color) => ({
  color,
  '& .MuiAlert-icon': { color },
  borderLeft: `3px solid ${color}`,
});

/* eslint-disable import/prefer-default-export */
export const feedbackCustomizations = {
  MuiAlert: {
    styleOverrides: {
      root: ({ theme }) => ({
        borderRadius: (theme.vars || theme).shape.borderRadius,
        border: 'none',
        boxShadow: 'none',
        fontSize: '13.5px',
        variants: [
          {
            props: { severity: 'success' },
            style: {
              ...accent((theme.vars || theme).palette.success.main),
              backgroundColor: green[100], // site: --win-bg
              ...theme.applyStyles('dark', {
                backgroundColor: alpha(green[900], 0.5),
              }),
            },
          },
          {
            props: { severity: 'warning' },
            style: {
              ...accent((theme.vars || theme).palette.warning.main),
              backgroundColor: orange[100], // site: --leak-bg
              ...theme.applyStyles('dark', {
                backgroundColor: alpha(orange[900], 0.5),
              }),
            },
          },
          {
            props: { severity: 'error' },
            style: {
              ...accent((theme.vars || theme).palette.error.main),
              backgroundColor: red[100], // site: --broken-bg
              ...theme.applyStyles('dark', {
                backgroundColor: alpha(red[900], 0.5),
              }),
            },
          },
          {
            // Info stays neutral — brand blue is reserved for the CTA.
            props: { severity: 'info' },
            style: {
              color: (theme.vars || theme).palette.text.primary,
              backgroundColor: (theme.vars || theme).palette.background.inset,
              borderLeft: `3px solid ${(theme.vars || theme).palette.divider}`,
              '& .MuiAlert-icon': {
                color: (theme.vars || theme).palette.text.secondary,
              },
            },
          },
        ],
      }),
    },
  },
  MuiDialog: {
    styleOverrides: {
      root: ({ theme }) => ({
        '& .MuiDialog-paper': {
          borderRadius: (theme.vars || theme).shape.borderRadius,
          border: `1px solid ${(theme.vars || theme).palette.divider}`,
          backgroundColor: (theme.vars || theme).palette.background.paper,
          backgroundImage: 'none',
          boxShadow: (theme.vars || theme).palette.baseShadow, // run-lift
        },
      }),
    },
  },
  MuiLinearProgress: {
    styleOverrides: {
      root: ({ theme }) => ({
        height: 8,
        borderRadius: 4, // site: --r-sm — bars
        backgroundColor: gray[100], // site: --line-soft track
        ...theme.applyStyles('dark', {
          backgroundColor: alpha(gray[700], 0.4),
        }),
      }),
    },
  },
};
