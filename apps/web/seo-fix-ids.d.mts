// Hand-written declarations for seo-fix-ids.mjs (S3d), for the MCP server's TypeScript.
export declare const FIXABLE: Readonly<Record<string, readonly ('title' | 'meta' | 'h1')[]>>;
export declare const FIX_IDS: ReadonlySet<string>;
export declare function isFixable(issueId: unknown): boolean;
