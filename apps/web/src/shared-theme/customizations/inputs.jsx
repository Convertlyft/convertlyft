import { outlinedInputClasses } from '@mui/material/OutlinedInput';
import { svgIconClasses } from '@mui/material/SvgIcon';
import { toggleButtonGroupClasses } from '@mui/material/ToggleButtonGroup';
import { toggleButtonClasses } from '@mui/material/ToggleButton';
import CheckBoxOutlineBlankRoundedIcon from '@mui/icons-material/CheckBoxOutlineBlankRounded';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import RemoveRoundedIcon from '@mui/icons-material/RemoveRounded';
import { red } from '../themePrimitives';

// Daylight CI grammar (site.css .btn / .inputrow / .toggle). One CTA voice:
// brand fill + cta lift; everything else is paper + hairline. No uppercase.
const ctaShadow = '0 1px 2px rgba(2, 106, 212, 0.25)'; // site: .btn.brand lift

/* eslint-disable import/prefer-default-export */
export const inputsCustomizations = {
  MuiButtonBase: {
    defaultProps: {
      disableTouchRipple: true,
      disableRipple: true,
    },
    styleOverrides: {
      root: ({ theme }) => ({
        boxSizing: 'border-box',
        transition: 'background 120ms ease, border-color 120ms ease, color 120ms ease',
        '&:focus-visible': {
          outline: `2px solid ${(theme.vars || theme).palette.primary.light}`,
          outlineOffset: '2px',
        },
      }),
    },
  },
  MuiButton: {
    styleOverrides: {
      root: ({ theme }) => ({
        boxShadow: 'none',
        borderRadius: (theme.vars || theme).shape.borderRadius,
        textTransform: 'none',
        fontSize: '14.5px',
        fontWeight: 600,
        lineHeight: 1.3,
        padding: '12px 24px',
        transition: 'background 120ms ease, border-color 120ms ease, color 120ms ease',
        // CVL-580: a thumb's 44px on a phone, every button (DESIGN.md 4.5, LOOK_C.tap). Small buttons were 30-32px
        // there, and rooms had started adding minHeight: 44 one button at a time.
        [theme.breakpoints.down('sm')]: { minHeight: 44 },
        variants: [
          {
            props: { size: 'small' },
            style: {
              padding: '7px 14px', // site: .btn.small
              fontSize: '12.5px',
            },
          },
          {
            // The single CTA voice — brand fill, contrastText (white in light,
            // ink in dark: forced white was 3.37:1 there), cta lift.
            props: { variant: 'contained' },
            style: {
              color: (theme.vars || theme).palette.primary.contrastText,
              backgroundColor: (theme.vars || theme).palette.primary.main,
              border: '1px solid transparent',
              boxShadow: ctaShadow,
              '&:hover': {
                backgroundColor: (theme.vars || theme).palette.primary.dark,
                boxShadow: ctaShadow,
              },
              '&:active': {
                backgroundColor: (theme.vars || theme).palette.primary.dark,
              },
            },
          },
          {
            // site: .btn.ghost — paper fill, hairline, mute 500 → ink on hover.
            props: { variant: 'outlined' },
            style: {
              color: (theme.vars || theme).palette.text.secondary,
              fontWeight: 500,
              border: '1px solid',
              borderColor: (theme.vars || theme).palette.divider,
              backgroundColor: (theme.vars || theme).palette.background.paper,
              '&:hover': {
                color: (theme.vars || theme).palette.text.primary,
                borderColor: (theme.vars || theme).palette.text.faint,
                backgroundColor: (theme.vars || theme).palette.background.paper,
              },
              '&:active': {
                backgroundColor: (theme.vars || theme).palette.background.inset,
              },
            },
          },
          {
            // THE THIRD TIER (CVL-580): a text button reads as a link, in the site's text-link blue (DESIGN.md
            // "Text links: brand-500 … the standard demotion path"). It was mute grey 500 with no border or
            // underline, so "Open", "Back", "Make your own" and "See all" looked like labels, not buttons.
            // One system: contained = the one primary (blue fill), outlined = secondary (white, hairline),
            // text = tertiary (blue words). color="inherit" / "error" keep MUI's own colour for that prop.
            props: { variant: 'text' },
            style: {
              fontWeight: 600,
              '&:hover': {
                backgroundColor: (theme.vars || theme).palette.action.hover,
                textDecoration: 'underline',
                textUnderlineOffset: '3px',
              },
              '&:active': {
                backgroundColor: (theme.vars || theme).palette.action.selected,
              },
            },
          },
          {
            props: { variant: 'text', color: 'primary' },
            style: {
              color: (theme.vars || theme).palette.primary.main,
              '&:hover': {
                color: (theme.vars || theme).palette.primary.main,
              },
            },
          },
          {
            // color="inherit" is the quiet dismiss ("Not now", "Cancel"): it keeps the grey it always had.
            props: { variant: 'text', color: 'inherit' },
            style: {
              color: (theme.vars || theme).palette.text.secondary,
              fontWeight: 500,
              '&:hover': {
                color: (theme.vars || theme).palette.text.primary,
              },
            },
          },
          // CVL-580, owner Q29: an action that removes or cuts something off (Delete, Remove, Revoke, Disconnect…) is
          // RED in every tier, set by color="error" on the button and painted here, once. Colour only: no new confirm.
          // White on error.main (light) / red-400 (dark) and on their hovers is AA (brand-fill-contrast.test.ts).
          {
            props: { variant: 'contained', color: 'error' },
            style: {
              color: '#fff',
              backgroundColor: (theme.vars || theme).palette.error.main,
              boxShadow: 'none',
              '&:hover': { backgroundColor: (theme.vars || theme).palette.error.dark, boxShadow: 'none' },
              '&:active': { backgroundColor: (theme.vars || theme).palette.error.dark },
              ...theme.applyStyles('dark', {
                backgroundColor: (theme.vars || theme).palette.error.dark,
                '&:hover': { backgroundColor: red[500] },
                '&:active': { backgroundColor: red[500] },
              }),
            },
          },
          {
            props: { variant: 'outlined', color: 'error' },
            style: {
              color: (theme.vars || theme).palette.error.main,
              borderColor: (theme.vars || theme).palette.error.main,
              '&:hover': { color: (theme.vars || theme).palette.error.main, borderColor: (theme.vars || theme).palette.error.main },
            },
          },
          {
            props: { variant: 'text', color: 'error' },
            style: {
              color: (theme.vars || theme).palette.error.main,
              '&:hover': { color: (theme.vars || theme).palette.error.main },
            },
          },
        ],
      }),
    },
  },
  MuiIconButton: {
    styleOverrides: {
      root: ({ theme }) => ({
        boxShadow: 'none',
        borderRadius: (theme.vars || theme).shape.borderRadius,
        color: (theme.vars || theme).palette.text.secondary,
        border: '1px solid',
        borderColor: (theme.vars || theme).palette.divider,
        backgroundColor: (theme.vars || theme).palette.background.paper,
        '&:hover': {
          color: (theme.vars || theme).palette.text.primary,
          borderColor: (theme.vars || theme).palette.text.faint,
          backgroundColor: (theme.vars || theme).palette.background.paper,
        },
        '&:active': {
          backgroundColor: (theme.vars || theme).palette.background.inset,
        },
        variants: [
          {
            // CVL-580 Q29: a remove / delete icon button is red too (color="error").
            props: { color: 'error' },
            style: {
              color: (theme.vars || theme).palette.error.main,
              '&:hover': { color: (theme.vars || theme).palette.error.main },
            },
          },
          {
            props: { size: 'small' },
            style: {
              width: '2.25rem',
              height: '2.25rem',
              padding: '0.25rem',
              [`& .${svgIconClasses.root}`]: { fontSize: '1rem' },
              // CVL-580: 44px on a phone, the phone app bar's included (owner Q35: it shows the C mark only, so they fit).
              [theme.breakpoints.down('sm')]: { width: 44, height: 44 },
            },
          },
          {
            props: { size: 'medium' },
            style: {
              width: '2.5rem',
              height: '2.5rem',
              [theme.breakpoints.down('sm')]: { width: 44, height: 44 }, // CVL-580: 44px on a phone
            },
          },
        ],
      }),
    },
  },
  MuiToggleButtonGroup: {
    // site: .toggle — hairline capsule, selected segment = brand fill.
    styleOverrides: {
      root: ({ theme }) => ({
        borderRadius: (theme.vars || theme).shape.borderRadius,
        border: `1px solid ${(theme.vars || theme).palette.divider}`,
        backgroundColor: (theme.vars || theme).palette.background.paper,
        boxShadow: 'none',
        overflow: 'clip',
        [`& .${toggleButtonGroupClasses.grouped}`]: {
          border: 'none',
          borderRadius: 0,
          margin: 0,
        },
      }),
    },
  },
  MuiToggleButton: {
    styleOverrides: {
      root: ({ theme }) => ({
        padding: '9px 18px', // site: .toggle button
        [theme.breakpoints.down('sm')]: { minHeight: 44 }, // CVL-580: 44px on a phone
        textTransform: 'none',
        borderRadius: (theme.vars || theme).shape.borderRadius,
        fontSize: '13.5px',
        fontWeight: 600,
        color: (theme.vars || theme).palette.text.secondary,
        boxShadow: 'none',
        '&:hover': {
          backgroundColor: (theme.vars || theme).palette.action.hover,
        },
        [`&.${toggleButtonClasses.selected}`]: {
          color: (theme.vars || theme).palette.primary.contrastText,
          backgroundColor: (theme.vars || theme).palette.primary.main,
          '&:hover': {
            backgroundColor: (theme.vars || theme).palette.primary.dark,
          },
        },
      }),
    },
  },
  MuiCheckbox: {
    defaultProps: {
      disableRipple: true,
      icon: (
        <CheckBoxOutlineBlankRoundedIcon sx={{ color: 'hsla(210, 0%, 0%, 0.0)' }} />
      ),
      checkedIcon: <CheckRoundedIcon sx={{ height: 14, width: 14 }} />,
      indeterminateIcon: <RemoveRoundedIcon sx={{ height: 14, width: 14 }} />,
    },
    styleOverrides: {
      root: ({ theme }) => ({
        margin: 10,
        height: 16,
        width: 16,
        borderRadius: 4, // site: --r-sm — chips, badges, small controls
        border: '1px solid',
        borderColor: (theme.vars || theme).palette.divider,
        backgroundColor: (theme.vars || theme).palette.background.paper,
        transition: 'border-color 120ms ease, background 120ms ease',
        '&:hover': {
          borderColor: (theme.vars || theme).palette.primary.light,
        },
        '&.Mui-focusVisible': {
          outline: `2px solid ${(theme.vars || theme).palette.primary.light}`,
          outlineOffset: '2px',
          borderColor: (theme.vars || theme).palette.primary.light,
        },
        '&.Mui-checked': {
          color: '#fff',
          backgroundColor: (theme.vars || theme).palette.primary.main,
          borderColor: (theme.vars || theme).palette.primary.main,
          boxShadow: 'none',
          '&:hover': {
            backgroundColor: (theme.vars || theme).palette.primary.dark,
          },
        },
      }),
    },
  },
  MuiInputBase: {
    styleOverrides: {
      root: {
        border: 'none',
      },
      input: ({ theme }) => ({
        '&::placeholder': {
          opacity: 1,
          color: (theme.vars || theme).palette.text.faint, // site: .field::placeholder
        },
      }),
    },
  },
  MuiOutlinedInput: {
    // site: .inputrow .field — mono voice, paper fill, 1.5px hairline.
    styleOverrides: {
      input: {
        padding: 0,
      },
      root: ({ theme }) => ({
        padding: '11px 13px',
        fontFamily: theme.typography.fontFamilyMono,
        fontSize: '14px',
        color: (theme.vars || theme).palette.text.primary,
        borderRadius: (theme.vars || theme).shape.borderRadius,
        border: `1.5px solid ${(theme.vars || theme).palette.divider}`,
        backgroundColor: (theme.vars || theme).palette.background.paper,
        transition: 'border-color 120ms ease',
        '&:hover': {
          borderColor: (theme.vars || theme).palette.text.faint,
        },
        [`&.${outlinedInputClasses.focused}`]: {
          outline: `2px solid ${(theme.vars || theme).palette.primary.light}`,
          outlineOffset: '1px',
          borderColor: (theme.vars || theme).palette.primary.light,
        },
        variants: [
          {
            props: { size: 'small' },
            style: {
              padding: '7px 10px',
              fontSize: '13px',
            },
          },
        ],
      }),
      notchedOutline: {
        border: 'none',
      },
    },
  },
  MuiInputAdornment: {
    styleOverrides: {
      root: ({ theme }) => ({
        color: (theme.vars || theme).palette.text.faint,
      }),
    },
  },
  MuiFormLabel: {
    // site: .klabel — the command-line eyebrow grammar for field labels.
    styleOverrides: {
      root: ({ theme }) => ({
        fontFamily: theme.typography.fontFamilyMono,
        fontSize: '11.5px',
        fontWeight: 500,
        letterSpacing: '0.02em',
        color: (theme.vars || theme).palette.text.secondary,
        marginBottom: 8,
      }),
    },
  },
};
