export declare const ROLL_HOURS: [number, number];
export declare function windowedServices(registry?: ReadonlyArray<{ host: string; cadence: string; service: string }>): string[];
export declare const PARKED_SERVICES: string[];
export declare const HELD_SERVICES: string[];
export declare function inRollHours(now?: Date): boolean;
export type Relation = 'ahead' | 'behind' | 'unknown';
export declare function gitRelation(sha: string, commit: string | null, cwd?: string): Relation;
export declare function rollPlan<T extends { name: string; commit: string | null }>(
  services: T[], windowed: string[], sha: string, relation?: (sha: string, commit: string | null) => Relation,
): Array<T & { stale: boolean; where: Relation | 'same' }>;
export declare function main(
  args?: string[],
  deps?: {
    gql?: (query: string, variables?: Record<string, unknown>) => Promise<any>; now?: Date; held?: string[]; relation?: (sha: string, commit: string | null) => Relation;
    registry?: ReadonlyArray<{ host: string; cadence: string; service: string }>;
    /** CVL-770 --fleet: its log, its poll sleep, the hold's clock, the registry check and login. */
    log?: (line: string) => void;
    sleep?: (ms: number) => Promise<void>;
    hold?: { now?: () => Date; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void; waitMin?: number };
    imageVerified?: (ref: string) => Promise<boolean>;
    credentials?: { username: string; password: string };
  },
): Promise<number>;
/** CVL-770: the services the fleet run never deploys (app services, parked ones, deploy-prod's own). */
export declare function fleetSkipped(name: string): boolean;
