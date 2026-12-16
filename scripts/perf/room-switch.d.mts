export interface SwitchRun { from: string; to: string; paintMs: number | null; settledMs: number; skeletonMs: number; reads: string[] }
export interface SwitchSummary { runs: number; paintP50: number | null; paintP75: number | null; settledP50: number | null; skeletonRuns: number; readsP50: number | null }
export function percentile(values: Array<number | null>, p: number): number | null;
export function summarise(runs: SwitchRun[]): Record<string, SwitchSummary>;
/** The exit for a run whose switches `over` the gate: 1, unless the gate is only advisory. */
export function gateExit(over: string[], advisory: boolean): 0 | 1;
export function overGate(summary: Record<string, Partial<SwitchSummary>>, gateMs: number): string[];
export const SWITCHES: Array<[string, string]>;
export const ROOMS: string[];
export function switchesFor(all: boolean, skip?: string[]): Array<[string, string]>;
