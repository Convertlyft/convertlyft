export const GENERATED_WEB: string[];
export const WEB_EXTERNAL: string[];
export function webEntries(stagingDir: string): string[];
export const CJS_SHIM: string;
export function stubs(repo: string): Record<string, string>;
export function bundleOptions(o: { repo: string; changelog: unknown; external?: string[]; splitting?: boolean }): Record<string, unknown>;
