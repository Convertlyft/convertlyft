import { menuItemClasses } from '@mui/material/MenuItem';
import { pickerDayClasses, yearCalendarClasses } from '@mui/x-date-pickers';

// Daylight CI grammar — the calendar popper is a paper card (hairline,
// radius 6, run-lift); day/month/year cells speak mono (data voice) and the
// selected cell is the brand fill (toggle grammar). Palette vars carry both
// schemes.

const selectedFill = (theme) => ({
  color: (theme.vars || theme).palette.primary.contrastText,
  backgroundColor: (theme.vars || theme).palette.primary.main,
  fontWeight: theme.typography.fontWeightMedium,
  '&:hover': {
    backgroundColor: (theme.vars || theme).palette.primary.dark,
  },
});

const focusRing = (theme) => ({
  outline: `2px solid ${(theme.vars || theme).palette.primary.light}`,
  outlineOffset: '2px',
  backgroundColor: 'transparent',
});

/* eslint-disable import/prefer-default-export */
export const datePickersCustomizations = {
  MuiPickerPopper: {
    styleOverrides: {
      paper: ({ theme }) => ({
        marginTop: 4,
        borderRadius: (theme.vars || theme).shape.borderRadius,
        border: `1px solid ${(theme.vars || theme).palette.divider}`,
        backgroundImage: 'none',
        background: (theme.vars || theme).palette.background.paper,
        boxShadow: (theme.vars || theme).palette.baseShadow, // run-lift
        [`& .${menuItemClasses.root}`]: {
          borderRadius: (theme.vars || theme).shape.borderRadius,
          margin: '0 6px',
        },
      }),
    },
  },
  MuiPickersArrowSwitcher: {
    styleOverrides: {
      spacer: { width: 16 },
      button: ({ theme }) => ({
        backgroundColor: 'transparent',
        color: (theme.vars || theme).palette.text.faint,
        '&:hover': {
          color: (theme.vars || theme).palette.text.primary,
        },
      }),
    },
  },
  MuiPickersCalendarHeader: {
    styleOverrides: {
      switchViewButton: {
        padding: 0,
        border: 'none',
      },
      label: {
        fontSize: '14.5px',
        fontWeight: 600,
      },
    },
  },
  MuiDayCalendar: {
    // site: .klabel — mono eyebrow for the weekday header row.
    styleOverrides: {
      weekDayLabel: ({ theme }) => ({
        fontFamily: theme.typography.fontFamilyMono,
        fontSize: '11px',
        fontWeight: 500,
        color: (theme.vars || theme).palette.text.faint,
      }),
    },
  },
  MuiMonthCalendar: {
    styleOverrides: {
      button: ({ theme }) => ({
        fontFamily: theme.typography.fontFamilyMono,
        fontSize: '12.5px',
        color: (theme.vars || theme).palette.text.secondary,
        padding: theme.spacing(0.5),
        borderRadius: (theme.vars || theme).shape.borderRadius,
        '&:hover': {
          backgroundColor: (theme.vars || theme).palette.action.hover,
        },
        [`&.${yearCalendarClasses.selected}`]: selectedFill(theme),
        '&:focus': {
          ...focusRing(theme),
          [`&.${yearCalendarClasses.selected}`]: selectedFill(theme),
        },
      }),
    },
  },
  MuiYearCalendar: {
    styleOverrides: {
      button: ({ theme }) => ({
        fontFamily: theme.typography.fontFamilyMono,
        fontSize: '12.5px',
        fontVariantNumeric: 'tabular-nums',
        color: (theme.vars || theme).palette.text.secondary,
        padding: theme.spacing(0.5),
        borderRadius: (theme.vars || theme).shape.borderRadius,
        height: 'fit-content',
        '&:hover': {
          backgroundColor: (theme.vars || theme).palette.action.hover,
        },
        [`&.${yearCalendarClasses.selected}`]: selectedFill(theme),
        '&:focus': {
          ...focusRing(theme),
          [`&.${yearCalendarClasses.selected}`]: selectedFill(theme),
        },
      }),
    },
  },
  MuiPickerDay: {
    styleOverrides: {
      root: ({ theme }) => ({
        fontFamily: theme.typography.fontFamilyMono,
        fontSize: '13px',
        fontVariantNumeric: 'tabular-nums',
        color: (theme.vars || theme).palette.text.secondary,
        padding: theme.spacing(0.5),
        borderRadius: (theme.vars || theme).shape.borderRadius,
        '&:hover': {
          backgroundColor: (theme.vars || theme).palette.action.hover,
        },
        [`&.${pickerDayClasses.selected}`]: selectedFill(theme),
        '&:focus': {
          ...focusRing(theme),
          [`&.${pickerDayClasses.selected}`]: selectedFill(theme),
        },
      }),
    },
  },
};
