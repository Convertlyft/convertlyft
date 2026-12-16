// Hand-written declarations for preflight.mjs (see room-switch.d.mts).
export const INHERIT: string[];
export const LOCAL_JWT_PREFIX: string;
/** The env every child of the perf stack runs with: the allowlist from `from`, then `local`. */
export function childEnv(from: Record<string, string | undefined>, local: Record<string, string>): Record<string, string>;
/** The reasons `env` is not safe to start the stack with; empty when it is. */
export function preflightProblems(env: Record<string, string | undefined>): string[];
/** Throw, naming every problem (never a value), unless `env` is local-only. */
export function assertLocalOnly(env: Record<string, string | undefined>): void;
/** A loopback port the OS just handed out and released. */
export function freePort(): Promise<number>;
/** The proxy table with each target's fixed dev port swapped for this run's (`ports`: dev port → run port). */
export function retarget(table: Array<[string, string]>, ports: Record<string | number, number>): Array<[string, string]>;
