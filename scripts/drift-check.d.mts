export interface DriftCheck {
  id: string;
  slices: string[];
  evidence: string;
  run: (ctx: { root: string; withPrs?: boolean }) => unknown;
  slow?: boolean;
  always?: boolean;
  report?: boolean;
}
export const BASELINE: string;
export const CHECKS: DriftCheck[];
export function skip(reason: string): unknown;
export function codeLines(text: string): string[];
export function serializeBaseline(baseline: Record<string, unknown>): string;
export function runCheck(
  check: DriftCheck,
  ctx: { root: string; withPrs?: boolean },
): Promise<{ status: 'value' | 'skip' | 'error'; value?: unknown; reason?: string; error?: string }>;
export function main(
  argv: string[],
  opts?: {
    checks?: DriftCheck[];
    baselinePath?: string;
    log?: (line: string) => void;
    recorded?: string;
    root?: string;
  },
): Promise<number>;
