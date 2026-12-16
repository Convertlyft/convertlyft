// Hand-written declarations for job-registry.mjs (plain JS so cron-health can
// read it with bare node; see that file's header).

export type JobHost = 'railway' | 'ops-vps' | 'vercel' | 'pg_cron';
export type JobMarker = 'job_runs' | 'pg_cron';

export interface RegistryEntry {
  readonly job: string;
  readonly host: JobHost;
  /* [removed when published: a note that named a real site or a private business detail] */
  readonly service: string;
  readonly cadence: string;
  readonly marker: JobMarker;
  /** ISO time the job started writing its marker (or entered the registry); see job-registry.mjs. */
  readonly markerSince?: string;
  /** A missing-run window set for this job alone, over the one its cadence gives (windowOf). */
  readonly windowMinutes?: number;
}

export interface RegistryRow extends RegistryEntry {
  readonly windowMinutes: number | null;
  readonly escalateMinutes: number;
  readonly backstopHours: number | null;
}

export type Cadence = { kind: 'minutes'; every: number } | { kind: 'hourly' } | { kind: 'daily' } | { kind: 'weekly' };

export declare const ESCALATE_MINUTES: number;
export declare const ROLLUP_MAX_LAG_SECONDS: number;
export declare const FAILED_RUNS_IN_A_ROW: number;
export declare const JOB_REGISTRY: readonly RegistryEntry[];
export declare function cadenceOf(cron: string): Cadence | null;
export declare function backstopHours(cron: string): number | null;
export declare function alertWindowMinutes(cron: string): number | null;
export declare function windowOf(entry: RegistryEntry): number | null;
export declare function inMarkerGrace(entry: { markerSince?: string }, windowMinutes: number | null, now: Date): boolean;
export declare function registryRows(): RegistryRow[];
export declare function registryCounts(): { total: number } & Partial<Record<JobHost, number>>;
export declare function livenessQuery(): string;
/** CVL-786: a job_runs row that did its work: ok, or failed and partial. */
export declare const DID_WORK_SQL: string;
