export const DOGFOOD_WORKSPACE_ID: string;
export const DOGFOOD_FUNNEL_ID: string;

export type MappingRule = { type: string; patterns?: string[] } | null;
export interface MappingRow { stage_key: string; event_key: string; rule: string }
export interface RemapPlan {
  deletes: Array<{ stage_key: string; stage_id: string; event_key: string }>;
  upserts: Array<{ stage_key: string; stage_id: string; event_key: string; rule: MappingRule }>;
}
export interface RemapResult { before: MappingRow[]; plan: RemapPlan; applied: boolean; after: MappingRow[] | null }
interface Db { query<T = any>(sql: string, params?: unknown[]): Promise<T[]> }

export const TARGET: Record<'interest' | 'consideration' | 'loyalty', Array<{ event_key: string; rule: MappingRule }>>;
export function readMappings(db: Db, workspaceId: string): Promise<MappingRow[]>;
export function planRemap(db: Db, opts: { workspaceId: string; funnelId: string }): Promise<RemapPlan>;
export function remapDogfoodFunnel(
  db: Db,
  opts?: { apply?: boolean; workspaceId?: string; funnelId?: string },
): Promise<RemapResult>;
