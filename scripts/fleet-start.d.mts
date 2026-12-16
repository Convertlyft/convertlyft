/** scripts/fleet-start.mjs: the start command every Railway service runs. */
export function startCommandOf(job: { name: string; start: string }): string;
/** How a job's own `--` rides through vite-node (see fleet-start.mjs). */
export const JOB_DASHDASH: string;
/** CVL-825: how long Railway keeps a replaced job container after SIGTERM (railway-fleet's drainingSeconds). */
export const JOB_DRAINING_SECONDS: number;
/** CVL-633: the jobs one railway-fleet run walks: a legacy job only with --cutover or when --only names it. */
export function wantedJobs<J extends { name: string; legacy: boolean }>(fleet: readonly J[], opts: { cutover: boolean; only?: readonly string[] }): J[];
/** run-job's argv after the job name, with each JOB_DASHDASH turned back into `--`. */
export function jobArgvOf(after: readonly string[]): string[];
type FleetService = { name: string; vars: readonly string[]; varSources?: Readonly<Record<string, string>> };
/** CVL-862: where railway-fleet reads a variable on the machine that runs it (OPENROUTER_API_KEY ← OPENROUTER_API_KEY_PROD). */
export const FLEET_VAR_SOURCES: Readonly<Record<string, string>>;
/** What --apply upserts for one service, and what is not set here. */
export function serviceVariables(service: Omit<FleetService, 'name'>, env: Record<string, string | undefined>): { variables: Record<string, string>; missing: string[] };
/** The services --apply refuses: a mapped variable whose source is not set here. */
export function unsourcedServices(services: readonly FleetService[], env: Record<string, string | undefined>): string[];
