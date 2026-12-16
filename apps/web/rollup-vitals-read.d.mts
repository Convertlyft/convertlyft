export const VITALS_KEEP_DAYS: number;
export const VITALS_MARKER: string;
export const METRICS: string;
export function vitalsReadings(ws: string, lo: string, hi: string, versions: string): string;
export function vitalsPercentile(src: string, keys: string, f: string | number): string;
