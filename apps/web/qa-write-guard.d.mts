// Hand-written declarations for qa-write-guard.mjs (CVL-388 R-DONE-c2).
export declare const QA_ACCOUNT_EMAIL: string;
export declare const QA_WORKSPACE_IDS: readonly string[];
export declare const QA_WRITE_REFUSAL: string;
export declare function qaWriteRefusal(email: string | null | undefined, workspaceId: string): string | null;
export declare function qaCreatorWriteRefusal(
  db: { query<T>(sql: string, params?: unknown[]): Promise<T[]> },
  userId: string,
  workspaceId: string,
): Promise<string | null>;
