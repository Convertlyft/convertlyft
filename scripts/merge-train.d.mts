/** scripts/merge-train.mjs: one step of the serial merge train. */
/** One status-rollup entry: `at` is completedAt / startedAt ('9999' while it runs), `workflow` the owning workflow's name. */
export type Check = { name: string; state: string; at?: string; workflow?: string };
export type TrainPr = { state: string; head: string; mergeState: string; checks: Check[]; behind: number };
/** The jobs a green PR must have finished. */
export const GATES: readonly string[];
/** The newest entry per check name; a tie in time, or no time, goes to the worse state. */
export function newestPerName<C extends Check>(checks: readonly C[]): C[];
export function verdict(checks: readonly Check[]): 'green' | 'pending' | 'red' | 'cancelled';
/** Re-runs each owning workflow's newest run on `head`; `ran` 0 means nothing could be, and the note says stop. */
export function rerunCancelled(workflows: readonly string[], head: string, io: { find: (workflow: string, head: string) => string; rerun: (id: string) => void }): { note: string; ran: number };
export function sameChange(passed: string, head: string, io?: { git: (...args: string[]) => string; resolve: (sha: string) => string }): boolean;
export function askGate(gate?: () => Promise<{ paused: boolean; message: string }>): Promise<{ paused: boolean; message: string }>;
export function decide(pr: TrainPr, passed: string, carried: boolean, gate?: { paused: boolean; message: string }): { act: 'skip' | 'stop' | 'merge' | 'wait' | 'rerun' | 'update'; why: string; workflows?: string[] };
