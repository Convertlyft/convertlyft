import * as React from 'react';

import { buttonBaseClasses } from '@mui/material/ButtonBase';
import { dividerClasses } from '@mui/material/Divider';
import { menuItemClasses } from '@mui/material/MenuItem';
import { selectClasses } from '@mui/material/Select';
import { tabClasses } from '@mui/material/Tab';
import { linkClasses } from '@mui/material/Link';
import UnfoldMoreRoundedIcon from '@mui/icons-material/UnfoldMoreRounded';

// Daylight CI grammar — hairline dividers, radius 6, paper surfaces; the
// active state is either ink-weight (nav links) or brand fill (toggles).
// All colors ride (theme.vars || theme).palette.* so both schemes follow.

/* eslint-disable import/prefer-default-export */
export const navigationCustomizations = {
  MuiMenuItem: {
    styleOverrides: {
      root: ({ theme }) => ({
        borderRadius: (theme.vars || theme).shape.borderRadius,
        padding: '6px 8px',
        fontSize: '13.5px',
        [`&.${menuItemClasses.focusVisible}`]: {
          backgroundColor: 'transparent',
        },
        [`&.${menuItemClasses.selected}`]: {
          backgroundColor: (theme.vars || theme).palette.action.selected,
          color: (theme.vars || theme).palette.text.primary,
          fontWeight: 600,
          [`&.${menuItemClasses.focusVisible}`]: {
            backgroundColor: (theme.vars || theme).palette.action.selected,
          },
        },
      }),
    },
  },
  MuiMenu: {
    styleOverrides: {
      list: {
        gap: '0px',
        [`&.${dividerClasses.root}`]: {
          margin: '0 -8px',
        },
      },
      paper: ({ theme }) => ({
        marginTop: '4px',
        borderRadius: (theme.vars || theme).shape.borderRadius,
        border: `1px solid ${(theme.vars || theme).palette.divider}`,
        backgroundImage: 'none',
        background: (theme.vars || theme).palette.background.paper,
        boxShadow: (theme.vars || theme).palette.baseShadow, // run-lift
        [`& .${buttonBaseClasses.root}`]: {
          '&.Mui-selected': {
            backgroundColor: (theme.vars || theme).palette.action.selected,
          },
        },
      }),
    },
  },
  MuiSelect: {
    defaultProps: {
      IconComponent: React.forwardRef((props, ref) => (
        <UnfoldMoreRoundedIcon fontSize="small" {...props} ref={ref} />
      )),
    },
    styleOverrides: {
      root: ({ theme }) => ({
        borderRadius: (theme.vars || theme).shape.borderRadius,
        border: `1px solid ${(theme.vars || theme).palette.divider}`,
        backgroundColor: (theme.vars || theme).palette.background.paper,
        boxShadow: 'none',
        '&:hover': {
          borderColor: (theme.vars || theme).palette.text.faint,
          backgroundColor: (theme.vars || theme).palette.background.paper,
        },
        [`&.${selectClasses.focused}`]: {
          outline: `2px solid ${(theme.vars || theme).palette.primary.light}`,
          outlineOffset: '1px',
          borderColor: (theme.vars || theme).palette.primary.light,
        },
        '&:before, &:after': {
          display: 'none',
        },
      }),
      select: {
        display: 'flex',
        alignItems: 'center',
      },
    },
  },
  MuiLink: {
    defaultProps: {
      underline: 'none',
    },
    styleOverrides: {
      root: ({ theme }) => ({
        color: (theme.vars || theme).palette.text.primary,
        fontWeight: 500,
        position: 'relative',
        textDecoration: 'none',
        width: 'fit-content',
        '&::before': {
          content: '""',
          position: 'absolute',
          width: '100%',
          height: '1px',
          bottom: 0,
          left: 0,
          backgroundColor: (theme.vars || theme).palette.text.secondary,
          opacity: 0.3,
          transition: 'width 0.3s ease, opacity 0.3s ease',
        },
        '&:hover::before': {
          width: 0,
        },
        // CVL-580 L4: a jump link in an "On this page" nav (Settings' "Team · This site · …") is 44px on a phone (was
        // 25); its underline stays under the words. Only there: a Link button in a sentence or a row (a page name in
        // Traffic) keeps its size, or it would wrap apart.
        [theme.breakpoints.down('sm')]: {
          [`nav[aria-label="On this page"] &.${linkClasses.button}`]: { minHeight: 44, display: 'inline-flex', alignItems: 'center', '&::before': { bottom: 'calc(50% - 0.8em)' } },
        },
        '&:focus-visible': {
          outline: `2px solid ${(theme.vars || theme).palette.primary.light}`,
          outlineOffset: '4px',
          borderRadius: '2px',
        },
      }),
    },
  },
  MuiDrawer: {
    styleOverrides: {
      paper: ({ theme }) => ({
        backgroundColor: (theme.vars || theme).palette.background.default,
        borderColor: (theme.vars || theme).palette.divider,
      }),
    },
  },
  MuiPaginationItem: {
    styleOverrides: {
      root: ({ theme }) => ({
        borderRadius: (theme.vars || theme).shape.borderRadius,
        fontVariantNumeric: 'tabular-nums',
        '&.Mui-selected': {
          color: (theme.vars || theme).palette.primary.contrastText,
          backgroundColor: (theme.vars || theme).palette.primary.main, // toggle grammar
          '&:hover': {
            backgroundColor: (theme.vars || theme).palette.primary.dark,
          },
        },
      }),
    },
  },
  MuiTabs: {
    styleOverrides: {
      root: { minHeight: 'fit-content' },
      indicator: ({ theme }) => ({
        backgroundColor: (theme.vars || theme).palette.text.primary, // nav "cur" — ink
      }),
    },
  },
  MuiTab: {
    styleOverrides: {
      root: ({ theme }) => ({
        padding: '6px 8px',
        marginBottom: '8px',
        textTransform: 'none',
        fontSize: '13.5px',
        fontWeight: 500,
        minWidth: 'fit-content',
        minHeight: 'fit-content',
        [theme.breakpoints.down('sm')]: { minHeight: 44 }, // CVL-580 L4: a thumb's 44px on a phone, every tab (was 31)
        color: (theme.vars || theme).palette.text.secondary,
        borderRadius: (theme.vars || theme).shape.borderRadius,
        border: '1px solid',
        borderColor: 'transparent',
        ':hover': {
          color: (theme.vars || theme).palette.text.primary,
          backgroundColor: (theme.vars || theme).palette.action.hover,
          borderColor: (theme.vars || theme).palette.divider,
        },
        [`&.${tabClasses.selected}`]: {
          color: (theme.vars || theme).palette.text.primary,
          fontWeight: 600,
        },
      }),
    },
  },
  MuiStepConnector: {
    styleOverrides: {
      line: ({ theme }) => ({
        borderTop: '1px solid',
        borderColor: (theme.vars || theme).palette.divider,
        flex: 1,
        borderRadius: '99px',
      }),
    },
  },
  MuiStepIcon: {
    styleOverrides: {
      root: ({ theme }) => ({
        color: 'transparent',
        border: `1px solid ${(theme.vars || theme).palette.text.faint}`,
        width: 12,
        height: 12,
        borderRadius: '50%',
        '& text': {
          display: 'none',
        },
        '&.Mui-active': {
          border: 'none',
          color: (theme.vars || theme).palette.primary.main,
        },
        '&.Mui-completed': {
          border: 'none',
          color: (theme.vars || theme).palette.success.main,
        },
        variants: [
          {
            props: { completed: true },
            style: {
              width: 12,
              height: 12,
            },
          },
        ],
      }),
    },
  },
  MuiStepLabel: {
    styleOverrides: {
      label: {
        '&.Mui-completed': {
          opacity: 0.6,
        },
      },
    },
  },
};
