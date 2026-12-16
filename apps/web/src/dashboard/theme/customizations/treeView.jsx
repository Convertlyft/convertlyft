// Daylight CI grammar — the tree speaks the demo-dash sidebar idiom
// (site.css .dash .side .item): mono 12.5px rows, radius 6, hairline group
// rails; the active row is ink-weight on a quiet wash. Palette vars carry
// both schemes.

/* eslint-disable import/prefer-default-export */
export const treeViewCustomizations = {
  MuiTreeItem: {
    styleOverrides: {
      root: ({ theme }) => ({
        position: 'relative',
        boxSizing: 'border-box',
        padding: theme.spacing(0, 1),
        '& .groupTransition': {
          marginLeft: theme.spacing(2),
          padding: theme.spacing(0),
          borderLeft: '1px solid',
          borderColor: (theme.vars || theme).palette.divider,
        },
        '&:focus-visible .focused': {
          outline: `2px solid ${(theme.vars || theme).palette.primary.light}`,
          outlineOffset: '2px',
          '&:hover': {
            backgroundColor: (theme.vars || theme).palette.action.hover,
            outline: `2px solid ${(theme.vars || theme).palette.primary.light}`,
            outlineOffset: '2px',
          },
        },
      }),
      content: ({ theme }) => ({
        marginTop: theme.spacing(1),
        padding: theme.spacing(0.5, 1),
        overflow: 'clip',
        borderRadius: (theme.vars || theme).shape.borderRadius,
        fontFamily: theme.typography.fontFamilyMono, // site: .dash .side .item
        fontSize: '12.5px',
        color: (theme.vars || theme).palette.text.secondary,
        '&:hover': {
          backgroundColor: (theme.vars || theme).palette.action.hover,
        },
        '&.selected': {
          backgroundColor: (theme.vars || theme).palette.action.selected,
          color: (theme.vars || theme).palette.text.primary,
          fontWeight: 600,
          '&:hover': {
            backgroundColor: (theme.vars || theme).palette.action.selected,
          },
        },
      }),
      label: {
        fontSize: 'inherit',
        fontFamily: 'inherit',
        fontWeight: 'inherit',
      },
    },
  },
};
