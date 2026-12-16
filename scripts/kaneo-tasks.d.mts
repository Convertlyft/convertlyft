export interface KaneoTask { id: string; number: number; [key: string]: unknown }
export declare function listProjectTasks(get: (path: string) => Promise<unknown>, projectId: string): Promise<KaneoTask[]>;
