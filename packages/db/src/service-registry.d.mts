// Hand-written declarations for service-registry.mjs (plain JS so bare node can read it; see that file's header).

export type ServiceKind = 'app' | 'jobs' | 'data' | 'platform' | 'vendor';
export type SignalKind =
  | 'http' | 'jobs' | 'job' | 'ingest' | 'rollup' | 'vendor_calls' | 'email_log' | 'platform_errors' | 'db' | 'none';

export interface ServiceEntry {
  readonly id: string;
  readonly name: string;
  readonly kind: ServiceKind;
  /** Where it runs, in words. */
  readonly where: string;
  /** The apps/* folder it is built from, when it is one. */
  readonly repo?: string;
  /** Outside API hosts the runtime code calls for it. */
  readonly hosts?: readonly string[];
  /** False while it is built but not deployed. */
  readonly live: boolean;
  readonly dependsOn: readonly string[];
  /** `check` in words; `signal` = `<SignalKind>` or `<SignalKind>:<arg>`. */
  readonly health: { readonly check: string; readonly signal: string };
  /** The first thing to do when it breaks. */
  readonly runbook: string;
}

export declare const SIGNALS: readonly SignalKind[];
export declare const SERVICE_REGISTRY: readonly ServiceEntry[];
export declare function serviceById(id: string): ServiceEntry | undefined;
