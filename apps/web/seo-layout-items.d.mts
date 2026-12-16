// Declarations for seo-layout-items.mjs (CVL-461 S12), for the MCP server's TypeScript.
export const LAYOUT_ITEMS_FLAG: string;
export function layoutLabel(pattern: unknown): string;
export interface Layout { id: string; pattern: string; label: string; pages: number; layoutPages: number; example: string | null }
export function layoutsByIssue(templates: unknown): Map<string, Layout>;
export function layoutLine(l: Layout, shown?: number | null): string;
