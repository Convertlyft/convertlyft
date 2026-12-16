export const VITALS_KEEP_DAYS: number;
export const VITALS_MARKER: string;
export const VITALS_SLICE_SQL: string;
export const VITALS_MARKER_SQL: string;
export const VITALS_PRUNE_SQL: string;
export const VITALS_RESET_SQL: string;
export const VITALS_RESET_BATCH_SQL: string;
export function dayRows(tx: unknown, step: 'slice' | 'reset' | 'resetBatch' | 'prune', params: unknown[]): Promise<number>;
