import type { RealFigures } from './perf-budget.mjs';
export const REAL_PROFILE: Readonly<{
  latencyMs: number; downloadKbps: number; uploadKbps: number; cpuSlowdown: number;
  width: number; height: number; deviceScaleFactor: number; mobile: boolean; userAgent: string;
}>;
export const FORM_PAGES: Readonly<Record<string, string>>;
export function formSelectorFor(path: string): string | null;
export function launch(executablePath?: string): Promise<{ close(): Promise<void> }>;
export function measureReal(browser: unknown, url: string, opts?: { formSelector?: string | null; timeoutMs?: number }): Promise<RealFigures>;
