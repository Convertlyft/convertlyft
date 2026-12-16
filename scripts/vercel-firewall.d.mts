export declare const RULE_NAME: string;
export declare const INGEST_PATH_RE: string;
export declare const LIMIT_PER_MINUTE: number;
export declare function ingestRule(limit?: number): {
  name: string;
  description: string;
  active: boolean;
  conditionGroup: Array<{ conditions: Array<{ type: string; op: string; value: string }> }>;
  action: { mitigate: Record<string, unknown> };
};
export declare const AUTH_RULE_NAME: string;
export declare const AUTH_PATH_RE: string;
export declare const AUTH_LIMIT_PER_MINUTE: number;
export declare function authRule(limit?: number): ReturnType<typeof ingestRule>;
