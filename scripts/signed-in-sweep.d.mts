export function seoReads(seoDir: string): string[];
export function signIn(o: { supabaseUrl: string; anonKey: string; email: string; password: string; fetch?: typeof fetch }): Promise<string>;
export function sweep(o: { host: string; token: string; bypass?: string | null; stats: string[]; seo: string[]; fetch?: typeof fetch }): Promise<{ checked: number; failures: Array<{ path: string; status: number }> }>;
export function runSignedIn(o: { base: string; env: Record<string, string | undefined>; stats: string[]; seo: string[]; log?: (line: string) => void; fetch?: typeof fetch }): Promise<number>;
export function runFromRepo(o: { base: string; env?: Record<string, string | undefined>; log?: (line: string) => void; fetch?: typeof fetch }): Promise<number>;
