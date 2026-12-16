type Gql = (query: string, variables?: Record<string, unknown>) => Promise<any>;
export declare const LEAD_MIN: number;
export declare const LAG_MIN: number;
export declare function cronMatches(expr: string, d: Date): boolean;
export declare function firesWithin(expr: string, now: Date, minutes: number, back?: number): boolean;
export declare function holdOf(state: { status?: string | null; cron?: string | null }, now: Date, lead?: number): 'running' | 'due' | null;
export declare function readStates(gql: Gql, project: string, environment: string): Promise<Map<string, { status: string | null; cron: string | null }>>;
export declare function deployWhenFree<T extends { name: string; id: string }>(services: T[], opts: {
  gql: Gql;
  deploy: (service: T) => Promise<string | undefined>;
  environment: string;
  project: string;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  waitMin?: number;
  lead?: number;
  log?: (line: string) => void;
}): Promise<{ deployed: Array<{ name: string; dep: string }>; skipped: Array<T & { hold: string }> }>;
