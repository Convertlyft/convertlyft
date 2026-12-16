import { paperClasses } from '@mui/material/Paper';
import { alpha } from '@mui/material/styles';

import { menuItemClasses } from '@mui/material/MenuItem';
import { listItemIconClasses } from '@mui/material/ListItemIcon';
import { iconButtonClasses } from '@mui/material/IconButton';
import { checkboxClasses } from '@mui/material/Checkbox';
import { listClasses } from '@mui/material/List';
import { gridClasses } from '@mui/x-data-grid';
import { tablePaginationClasses } from '@mui/material/TablePagination';
import { gray } from '../../../shared-theme/themePrimitives';

// Daylight CI grammar — the grid is a build-log table: paper card frame,
// recessed header row with mono 11.5px labels, line-soft row hairlines,
// 13.5px cells with tabular figures.

/* eslint-disable import/prefer-default-export */
export const dataGridCustomizations = {
  MuiDataGrid: {
    styleOverrides: {
      root: ({ theme }) => ({
        '--DataGrid-overlayHeight': '300px',
        overflow: 'clip',
        borderRadius: (theme.vars || theme).shape.borderRadius,
        borderColor: (theme.vars || theme).palette.divider,
        backgroundColor: (theme.vars || theme).palette.background.paper,
        [`& .${gridClasses.columnHeader}`]: {
          backgroundColor: (theme.vars || theme).palette.background.inset,
        },
        [`& .${gridClasses.columnHeaderTitle}`]: {
          fontFamily: theme.typography.fontFamilyMono,
          fontSize: '11.5px',
          fontWeight: 500,
          letterSpacing: '0.02em',
          color: (theme.vars || theme).palette.text.secondary,
        },
        [`& .${gridClasses.columnSeparator}`]: {
          color: (theme.vars || theme).palette.divider,
        },
        [`& .${gridClasses.footerContainer}`]: {
          backgroundColor: (theme.vars || theme).palette.background.inset,
          borderTop: `1px solid ${(theme.vars || theme).palette.divider}`,
        },
        [`& .${checkboxClasses.root}`]: {
          padding: theme.spacing(0.5),
          '& > svg': {
            fontSize: '1rem',
          },
        },
        [`& .${tablePaginationClasses.root}`]: {
          marginRight: theme.spacing(1),
          '& .MuiIconButton-root': {
            maxHeight: 32,
            maxWidth: 32,
            '& > svg': {
              fontSize: '1rem',
            },
          },
        },
      }),
      cell: ({ theme }) => ({
        fontSize: '13.5px',
        fontVariantNumeric: 'tabular-nums',
        borderTopColor: gray[100], // site: --line-soft
        ...theme.applyStyles('dark', {
          borderTopColor: alpha(gray[700], 0.4),
        }),
      }),
      menu: ({ theme }) => ({
        borderRadius: (theme.vars || theme).shape.borderRadius,
        backgroundImage: 'none',
        [`& .${paperClasses.root}`]: {
          border: `1px solid ${(theme.vars || theme).palette.divider}`,
          boxShadow: (theme.vars || theme).palette.baseShadow, // run-lift
        },
        [`& .${menuItemClasses.root}`]: {
          margin: '0 4px',
        },
        [`& .${listItemIconClasses.root}`]: {
          marginRight: 0,
        },
        [`& .${listClasses.root}`]: {
          paddingLeft: 0,
          paddingRight: 0,
        },
      }),
      row: ({ theme }) => ({
        '&:last-of-type': {
          borderBottom: `1px solid ${(theme.vars || theme).palette.divider}`,
        },
        '&:hover': {
          backgroundColor: (theme.vars || theme).palette.action.hover,
        },
        '&.Mui-selected': {
          background: (theme.vars || theme).palette.action.selected,
          '&:hover': {
            backgroundColor: (theme.vars || theme).palette.action.hover,
          },
        },
      }),
      iconButtonContainer: ({ theme }) => ({
        [`& .${iconButtonClasses.root}`]: {
          border: 'none',
          backgroundColor: 'transparent',
          color: (theme.vars || theme).palette.text.secondary,
          '&:hover': {
            backgroundColor: (theme.vars || theme).palette.action.hover,
            color: (theme.vars || theme).palette.text.primary,
          },
          '&:active': {
            backgroundColor: (theme.vars || theme).palette.action.selected,
          },
        },
      }),
      menuIconButton: ({ theme }) => ({
        border: 'none',
        backgroundColor: 'transparent',
        color: (theme.vars || theme).palette.text.secondary,
        '&:hover': {
          backgroundColor: (theme.vars || theme).palette.action.hover,
          color: (theme.vars || theme).palette.text.primary,
        },
        '&:active': {
          backgroundColor: (theme.vars || theme).palette.action.selected,
        },
      }),
      filterForm: ({ theme }) => ({
        gap: theme.spacing(1),
        alignItems: 'flex-end',
      }),
      columnsManagementHeader: ({ theme }) => ({
        paddingRight: theme.spacing(3),
        paddingLeft: theme.spacing(3),
      }),
      columnHeaderTitleContainer: {
        flexGrow: 1,
        justifyContent: 'space-between',
      },
      columnHeaderDraggableContainer: { paddingRight: 2 },
    },
  },
};
