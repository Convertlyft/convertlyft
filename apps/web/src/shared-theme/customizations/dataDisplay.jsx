import { alpha } from '@mui/material/styles';
import { svgIconClasses } from '@mui/material/SvgIcon';
import { typographyClasses } from '@mui/material/Typography';
import { buttonBaseClasses } from '@mui/material/ButtonBase';
import { chipClasses } from '@mui/material/Chip';
import { iconButtonClasses } from '@mui/material/IconButton';
import { gray } from '../themePrimitives';

// Daylight CI grammar. Chips are the site's .pill — mono 11px/600, radius 999,
// text-on-wash semantic pairs; variant="outlined" maps to the dashed "demo"
// look. Plain tables get the build-log frame: recessed mono header, soft
// hairline rows, 13.5px cells with tabular figures.

/* eslint-disable import/prefer-default-export */
export const dataDisplayCustomizations = {
  MuiList: {
    styleOverrides: {
      root: {
        padding: '8px',
        display: 'flex',
        flexDirection: 'column',
        gap: 0,
      },
    },
  },
  MuiListItem: {
    styleOverrides: {
      root: ({ theme }) => ({
        [`& .${svgIconClasses.root}`]: {
          width: '1rem',
          height: '1rem',
          color: (theme.vars || theme).palette.text.secondary,
        },
        [`& .${typographyClasses.root}`]: {
          fontWeight: 500,
        },
        [`& .${buttonBaseClasses.root}`]: {
          display: 'flex',
          gap: 8,
          padding: '2px 8px',
          borderRadius: (theme.vars || theme).shape.borderRadius,
          opacity: 0.7,
          '&.Mui-selected': {
            opacity: 1,
            backgroundColor: (theme.vars || theme).palette.action.selected,
            [`& .${svgIconClasses.root}`]: {
              color: (theme.vars || theme).palette.text.primary,
            },
            '&:focus-visible': {
              backgroundColor: (theme.vars || theme).palette.action.selected,
            },
            '&:hover': {
              backgroundColor: (theme.vars || theme).palette.action.selected,
            },
          },
          '&:focus-visible': {
            backgroundColor: 'transparent',
          },
        },
      }),
    },
  },
  MuiListItemText: {
    styleOverrides: {
      primary: ({ theme }) => ({
        fontSize: theme.typography.body2.fontSize,
        fontWeight: 500,
        lineHeight: theme.typography.body2.lineHeight,
      }),
      secondary: ({ theme }) => ({
        fontSize: theme.typography.caption.fontSize,
        lineHeight: theme.typography.caption.lineHeight,
      }),
    },
  },
  MuiListSubheader: {
    // site: .klabel — mono eyebrow over each nav group.
    styleOverrides: {
      root: ({ theme }) => ({
        backgroundColor: 'transparent',
        padding: '4px 8px',
        fontFamily: theme.typography.fontFamilyMono,
        fontSize: '11.5px',
        fontWeight: 500,
        letterSpacing: '0.02em',
        color: (theme.vars || theme).palette.text.faint,
        lineHeight: theme.typography.caption.lineHeight,
      }),
    },
  },
  MuiListItemIcon: {
    styleOverrides: {
      root: {
        minWidth: 0,
      },
    },
  },
  MuiChip: {
    defaultProps: {
      size: 'small',
    },
    styleOverrides: {
      root: ({ theme }) => ({
        // site: .pill — mono voice, hairline-less wash, full pill radius.
        fontFamily: theme.typography.fontFamilyMono,
        fontSize: '11px',
        fontWeight: 600,
        height: 'auto',
        border: '1px solid transparent',
        borderRadius: '999px',
        padding: '2px 9px',
        // CVL-580 L4: a chip you press (Live's filters) is a 44px tap on a phone (was 23): the drawn pill is 28px and an
        // unseen ::after reaches 8px past it (9px from the padding box, inside the 1px border), so a row of chips does
        // not grow. A label chip stays small.
        [`&.${chipClasses.clickable}`]: {
          [theme.breakpoints.down('sm')]: { minHeight: 28, position: 'relative', overflow: 'visible', '&::after': { content: '""', position: 'absolute', inset: '-9px -3px' } },
        },
        [`& .${chipClasses.label}`]: {
          fontWeight: 600,
          padding: 0,
        },
        [`& .${chipClasses.icon}`]: {
          marginLeft: 0,
          marginRight: 6,
        },
        variants: [
          {
            props: { color: 'default' },
            style: {
              borderColor: (theme.vars || theme).palette.divider,
              backgroundColor: (theme.vars || theme).palette.background.inset,
              color: (theme.vars || theme).palette.text.secondary,
              [`& .${chipClasses.label}`]: {
                color: (theme.vars || theme).palette.text.secondary,
              },
              [`& .${chipClasses.icon}`]: {
                color: (theme.vars || theme).palette.text.secondary,
              },
            },
          },
          {
            // site: .pill.pass — win on win-bg.
            props: { color: 'success' },
            style: {
              color: (theme.vars || theme).palette.success.main,
              backgroundColor: (theme.vars || theme).palette.severity.winWash,
              [`& .${chipClasses.label}`]: { color: 'inherit' },
              [`& .${chipClasses.icon}`]: { color: 'inherit' },
            },
          },
          {
            // site: .pill.gate — amber text tier on leak-bg (voice law).
            props: { color: 'warning' },
            style: {
              color: (theme.vars || theme).palette.warning.main,
              backgroundColor: (theme.vars || theme).palette.severity.warnWash,
              [`& .${chipClasses.label}`]: { color: 'inherit' },
              [`& .${chipClasses.icon}`]: { color: 'inherit' },
            },
          },
          {
            // site: .pill.fail — broken on broken-bg.
            props: { color: 'error' },
            style: {
              color: (theme.vars || theme).palette.error.main,
              backgroundColor: (theme.vars || theme).palette.severity.brokenWash,
              [`& .${chipClasses.label}`]: { color: 'inherit' },
              [`& .${chipClasses.icon}`]: { color: 'inherit' },
            },
          },
          {
            // site: .pill.demo — dashed hairline, no fill, mute 500.
            props: { variant: 'outlined' },
            style: {
              backgroundColor: 'transparent',
              border: '1px dashed',
              borderColor: (theme.vars || theme).palette.divider,
              color: (theme.vars || theme).palette.text.secondary,
              fontWeight: 500,
              [`& .${chipClasses.label}`]: {
                color: (theme.vars || theme).palette.text.secondary,
                fontWeight: 500,
              },
              [`& .${chipClasses.icon}`]: {
                color: (theme.vars || theme).palette.text.secondary,
              },
            },
          },
          {
            props: { size: 'small' },
            style: {
              [`& .${svgIconClasses.root}`]: {
                fontSize: '12px',
              },
            },
          },
        ],
      }),
    },
  },
  MuiTableCell: {
    // site: .legal-doc table + .steps — the build-log table frame.
    styleOverrides: {
      root: ({ theme, ownerState }) => ({
        fontSize: '13.5px',
        borderBottom: `1px solid ${gray[100]}`, // site: --line-soft
        // CVL-763 follow-up (UX review row 1): tabular figures widen `. , :` too ("59 , 526"), so only right-aligned
        // cells, where numbers line up in a column, keep them. Set at this level, never as a nested selector, so a
        // cell's own sx (fontVariantNumeric: 'normal') still wins.
        ...(ownerState?.align === 'right' ? { fontVariantNumeric: 'tabular-nums' } : {}),
        ...theme.applyStyles('dark', {
          borderBottom: `1px solid ${alpha(gray[700], 0.4)}`,
        }),
      }),
      head: ({ theme }) => ({
        backgroundColor: (theme.vars || theme).palette.background.inset,
        fontFamily: theme.typography.fontFamilyMono,
        fontSize: '11.5px',
        fontWeight: 500,
        letterSpacing: '0.02em',
        color: (theme.vars || theme).palette.text.secondary,
        borderBottom: `1px solid ${(theme.vars || theme).palette.divider}`,
      }),
    },
  },
  MuiTablePagination: {
    styleOverrides: {
      root: ({ theme }) => ({
        '& .MuiTablePagination-displayedRows': {
          fontFamily: theme.typography.fontFamilyMono,
          fontSize: '11.5px',
          fontVariantNumeric: 'tabular-nums',
          color: (theme.vars || theme).palette.text.faint,
        },
        '& .MuiTablePagination-selectLabel': {
          fontFamily: theme.typography.fontFamilyMono,
          fontSize: '11.5px',
          color: (theme.vars || theme).palette.text.faint,
        },
      }),
      actions: {
        display: 'flex',
        gap: 8,
        marginRight: 6,
        [`& .${iconButtonClasses.root}`]: {
          minWidth: 0,
          width: 36,
          height: 36,
        },
      },
    },
  },
  MuiIcon: {
    defaultProps: {
      fontSize: 'small',
    },
    styleOverrides: {
      root: {
        variants: [
          {
            props: {
              fontSize: 'small',
            },
            style: {
              fontSize: '1rem',
            },
          },
        ],
      },
    },
  },
};
