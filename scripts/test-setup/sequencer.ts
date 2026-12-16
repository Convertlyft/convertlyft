/**
 * CVL-452 S6 — SHARDS BALANCED BY RECORDED DURATION, the root vitest `sequence.sequencer`.
 *
 * vitest's own `--shard` sorts files by path hash and cuts equal COUNTS, so a shard that draws the slow pglite files
 * runs long while another idles. This one cuts equal TIME: every file's duration from tests/durations.json (built from
 * master's records, scripts/ci/fs-reads.mjs durations), longest first onto the least-loaded shard. A file with no
 * recorded duration counts as the median. Each shard job computes the split on its own, so the split depends only on
 * the file list and the committed durations, never on the order vitest hands the files over.
 *
 * ponytail: balances files, not runners. Measured 10-23, the spread followed the runner as much as the files (4-16%
 * on one runner class, a contended cvl-master-1 ran its shard at 2x); a runner-aware split is the next step if that
 * stays the gap.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/** The files shard `index` (1-based) of `count` runs: longest-processing-time-first over the recorded durations. */
export function balance(files: string[], durations: Record<string, number>, index: number, count: number): string[] {
  const known = Object.values(durations).sort((a, b) => a - b);
  const median = known.length ? known[known.length >> 1]! : 1;
  const cost = (f: string) => durations[f] ?? median;
  const order = [...new Set(files)].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : a > b ? 1 : 0));
  const loads = new Array<number>(count).fill(0);
  const bins: string[][] = Array.from({ length: count }, () => []);
  for (const f of order) {
    let least = 0;
    for (let i = 1; i < count; i++) if (loads[i]! < loads[least]!) least = i;
    bins[least]!.push(f);
    loads[least]! += cost(f);
  }
  return bins[index - 1] ?? [];
}

export default class DurationSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const root = this.ctx.config.root;
    const path = (spec: TestSpecification) => relative(root, spec.moduleId).split(sep).join('/');
    const file = join(root, 'tests/durations.json');
    const durations = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, number>) : {};
    const mine = new Set(balance(files.map(path), durations, index, count));
    return files.filter((spec) => mine.has(path(spec)));
  }
}
