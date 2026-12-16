// C5: the class names only, from their own entries: the package root drags
// the chart library into every signed-in load.
import { axisClasses } from '@mui/x-charts/ChartsAxis';
import { legendClasses } from '@mui/x-charts/ChartsLegend';
import { chartsGridClasses } from '@mui/x-charts/ChartsGrid';

import { gray } from '../../../shared-theme/themePrimitives';

// Daylight CI grammar — chart chrome from the gray scale: hairline axes,
// line-soft dashed grid, mono tick labels (the build-log voice), paper
// tooltip with a hairline border and radius 6. Dark re-tunes via applyStyles.

/* eslint-disable import/prefer-default-export */
export const chartsCustomizations = {
  MuiChartsAxis: {
    styleOverrides: {
      root: ({ theme }) => ({
        [`& .${axisClasses.line}`]: {
          stroke: gray[200], // site: --line
        },
        [`& .${axisClasses.tick}`]: { stroke: gray[200] },
        [`& .${axisClasses.tickLabel}`]: {
          fill: gray[500], // site: --faint
          fontFamily: theme.typography.fontFamilyMono,
          fontSize: 11,
          fontWeight: 500,
        },
        ...theme.applyStyles('dark', {
          [`& .${axisClasses.line}`]: {
            stroke: gray[700],
          },
          [`& .${axisClasses.tick}`]: { stroke: gray[700] },
          [`& .${axisClasses.tickLabel}`]: {
            fill: gray[400],
            fontWeight: 500,
          },
        }),
      }),
    },
  },
  MuiChartsTooltip: {
    styleOverrides: {
      mark: ({ theme }) => ({
        ry: 6,
        boxShadow: 'none',
        border: `1px solid ${(theme.vars || theme).palette.divider}`,
      }),
      table: ({ theme }) => ({
        border: `1px solid ${(theme.vars || theme).palette.divider}`,
        borderRadius: (theme.vars || theme).shape.borderRadius,
        background: (theme.vars || theme).palette.background.paper,
        boxShadow: (theme.vars || theme).palette.baseShadow, // run-lift
        '& .MuiChartsTooltip-valueCell': {
          fontFamily: theme.typography.fontFamilyMono,
          fontVariantNumeric: 'tabular-nums',
        },
      }),
    },
  },
  MuiChartsLegend: {
    styleOverrides: {
      root: ({ theme }) => ({
        fontSize: 12.5,
        color: (theme.vars || theme).palette.text.secondary,
        [`& .${legendClasses.mark}`]: {
          ry: 6,
        },
      }),
    },
  },
  MuiChartsGrid: {
    styleOverrides: {
      root: ({ theme }) => ({
        [`& .${chartsGridClasses.line}`]: {
          stroke: gray[100], // site: --line-soft
          strokeDasharray: '4 2',
          strokeWidth: 0.8,
        },
        ...theme.applyStyles('dark', {
          [`& .${chartsGridClasses.line}`]: {
            stroke: gray[700],
            strokeDasharray: '4 2',
            strokeWidth: 0.8,
          },
        }),
      }),
    },
  },
};
