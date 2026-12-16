import type { ApiChange } from './api-version';

export function compareVersions(a: string, b: string): number;
export function readChangelogDir(dir?: string): ApiChange[];
