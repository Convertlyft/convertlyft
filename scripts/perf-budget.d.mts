export type Summary = {
  score: number | null; lcpMs: number | null; cls: number | null; bytes: number | null;
  /** CVL-808: Lighthouse's simulated LCP (read only), and real Chromium's FCP and form-ready. */
  simLcpMs?: number | null; fcpMs?: number | null; formReadyMs?: number | null;
};
export type RealFigures = { fcpMs: number | null; lcpMs: number | null; formReadyMs: number | null };
export type Budget = { minScore: number; maxCls: number; maxBytes: number; maxLcpMs: number; maxFcpMs: number | null; maxFormReadyMs: number | null };
export const BUDGET: Budget;
export const WARN_ONLY: Record<string, string>;
export function budgetPages(sitemapXml: string): string[];
export function summarise(lhr: unknown): Summary;
export function breaches(s: Summary, budget?: Budget): string[];
export function withReal(lh: Summary, real: RealFigures | null): Summary;
export function withReal(lh: null, real: RealFigures | null): null;
export function medianOf(runs: Summary[]): Summary;
export const NOT_MEASURED: Summary;
export function measurePage(
  measure: (n: number) => Promise<Summary | null>,
  runs?: number,
  opts?: { remeasure?: boolean },
): Promise<{ summary: Summary; runs: Summary[]; remeasured: boolean }>;
export function warnOnly(path: string, now?: Date, table?: Record<string, string>): boolean;
export function verdict(rows: { path: string; summary: Summary }[], now?: Date, table?: Record<string, string>): {
  failed: { path: string; summary: Summary }[];
  warned: { path: string; summary: Summary }[];
};
export function route(pathname: string): { kind: 'file'; file: string } | { kind: 'pricing' } | null;
export function serve(root: string, pricing: (req: unknown, res: unknown) => Promise<void>): import('node:http').Server;
