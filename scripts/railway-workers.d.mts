export interface WorkerService {
  readonly name: string;
  readonly start: string;
  readonly vars: readonly string[];
  readonly varSources?: Readonly<Record<string, string>>;
  readonly restartPolicyType: 'ON_FAILURE';
  /** CVL-825: seconds Railway keeps a replaced worker after SIGTERM, so the step in hand finishes. */
  readonly drainingSeconds: number;
  /** Review of #2323: seconds the old worker keeps running after the new one is up (it claims until the web flips). */
  readonly overlapSeconds: number;
}
export declare const ASK_WORKER: WorkerService;
export declare const WORKER_SERVICES: readonly WorkerService[];
export declare const DEPLOY_PROD_ONLY: readonly string[];
type Gql = (query: string, variables?: Record<string, unknown>) => Promise<any>;
export declare function deployWorkers(opts: {
  gql: Gql;
  sha: string;
  /** CVL-770: this run's digest-pinned jobs image (deploy-prod's image job), or none. */
  imageRef?: string | null;
  log?: (line: string) => void;
}): Promise<Array<{ name: string; result: 'deployed' | 'absent'; previous?: { id: string; sha: string } }>>;
/** CVL-770: put ask-worker back on the deployment that was live before (the web did not ship this run's sha). */
export declare function rollbackWorkers(opts: {
  gql: Gql;
  to: string;
  sha: string;
  /** This run's sha: if the web serves it, the worker stays. */
  head: string;
  /** The sha the web serves now (default: deploy-guard's live read of convertlyft.example). */
  served?: () => Promise<string | null>;
  log?: (line: string) => void;
  dryRun?: boolean;
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<{ name: string; result: 'web-shipped' | 'dry-run' | 'kept-live' | 'rolled-back'; deployment?: string }>;
/** CVL-825: how often `wait` reads the worker's deployment (ms). */
export declare const WAIT_POLL_MS: number;
/** CVL-770 (4 iv b): wait until ask-worker's newest deployment at `sha` is live (SUCCESS); throws when it stops or the bound passes. */
export declare function waitWorkers(opts: {
  gql: Gql;
  sha: string;
  /** CVL-770: an image deployment counts only when it ran this reference's digest. */
  imageRef?: string | null;
  log?: (line: string) => void;
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<{ name: string; result: 'ready' | 'absent'; deployment?: string; waitedMs?: number }>;
export declare function main(args?: string[], deps?: {
  gql?: Gql;
  log?: (line: string) => void;
  /** Where `deploy` writes prev_id / prev_sha (GITHUB_OUTPUT by default), and how. */
  githubOutput?: string;
  append?: (file: string, text: string) => void;
  rollback?: { served?: () => Promise<string | null>; waitMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number };
  wait?: { waitMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number };
}): Promise<number>;
