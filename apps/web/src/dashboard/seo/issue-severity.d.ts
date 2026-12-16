// Hand-written declarations for issue-severity.js (vendored, no imports). Issues are the crawler's loose
// objects, as in seo-audit-noise.d.mts.
/* eslint-disable @typescript-eslint/no-explicit-any */
export const ROBOTS_BLOCKED_RESOURCES: string;
export function isPlatformPath(url: unknown): boolean;
export function isPartialFileList(text: unknown): boolean;
export function blocksOnlyPlatformFiles(issue: any): boolean;
export function effectiveSeverity(issue: any): any;
export function severityCounts(issues?: any[]): { error: number; warning: number; info: number };
export function topIssueOf(issues?: any[]): any;
export function issuesWithTypes(issues: any, byIssue: any): any[];
