// Daily rollups for Home, Analytics, Paths and the heatmap picker — the one module
// everything imports (docs/design/app-audit-2026-09-30/ROLLUPS-DESIGN.md).
//
// PR 1 adds the tables, the writer and these reads, and serves NOTHING from them:
// every route still runs today's SQL. PR 2 reads them behind CVL_ROLLUP_READS.
//
// Split by job so no file outgrows 500 lines; all of them are vendored to
// staging (the staging web bundle, scripts/staging-bundle.mjs):
//   rollup-core-sql.mjs       sketches, exact percentiles, the key skip scan, the
//                             session-context deltas, the channel ladder over stored columns
//   rollup-write-sql.mjs      what scripts/rollup-cron.ts runs, and the rule versions
//   rollup-summary-sql.mjs    /summary and /live's event count
//   rollup-analytics-sql.mjs  /analytics
//   rollup-paths-sql.mjs      /paths and /heatmap-pages
//   rollup-parity-sql.mjs     one statement holding a raw read and its rollup twin
export * from './rollup-core-sql.mjs';
export * from './rollup-write-sql.mjs';
export * from './rollup-summary-sql.mjs';
export * from './rollup-analytics-sql.mjs';
export * from './rollup-paths-sql.mjs';
export * from './rollup-parity-sql.mjs';
