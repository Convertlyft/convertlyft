import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SERVER_TOOL_SPECS } from '../../../packages/tools/src/server-tools';
import { CATALOGUE_OUTPUT_SCHEMAS } from '../../../packages/tools/src/output-schemas';

/**
 * CVL-388 S-C (R-S0b-07, R-S0b-08): the published MCP contract only grows.
 * - tools/list order is append-only: the baseline's names keep their order, at the front.
 * - a tool's output keys are only added, never removed.
 * - an input default is never flipped in place: a changed `default` (or "Default X." in a description)
 *   is a new argument or a dated change.
 * A break the owner wants is listed in `allowed` with the changelog entry that announces it; that
 * entry must exist and name the tool. CVL_CONTRACT_WRITE=1 takes in GROWTH ONLY (`grow`): new tools
 * appended, new output keys and new arguments' defaults added; it never drops or rewrites what the
 * baseline holds, so a break stays red after a write.
 * Limits: top-level output keys only (nested keys are not tracked); a removed input argument is not
 * caught; rewording a description's "Default X" reads as a flip (announce it, or keep the words).
 */
const BASELINE = fileURLToPath(new URL('./contract-baseline.json', import.meta.url));
const CHANGELOG = fileURLToPath(new URL('../../../.archive/web/lib/changelog/', import.meta.url));

type Snapshot = { order: string[]; outputs: Record<string, string[]>; defaults: Record<string, Record<string, string>> };
type Allowed = { tool: string; change: string; changelog: string };
type Baseline = Snapshot & { allowed: Allowed[] };

const DEFAULT_WORDS = /\b(?:Defaults?(?: to| is)?[: ]+|the default is )([^.;:,)]+)/;
const defaultOf = (prop: Record<string, unknown>): string | null => {
  if ('default' in prop) return JSON.stringify(prop.default);
  const said = typeof prop.description === 'string' ? DEFAULT_WORDS.exec(prop.description) : null;
  return said?.[1] ? said[1].trim() : null;
};

export function snapshot(): Snapshot {
  const order = SERVER_TOOL_SPECS.map((s) => s.name);
  const outputs = Object.fromEntries(Object.entries(CATALOGUE_OUTPUT_SCHEMAS).map(([n, s]) => [n, Object.keys(s.properties).sort()]));
  const defaults: Snapshot['defaults'] = {};
  for (const s of SERVER_TOOL_SPECS) {
    const props = (s.inputSchema as { properties?: Record<string, Record<string, unknown>> }).properties ?? {};
    for (const [arg, prop] of Object.entries(props)) {
      const d = defaultOf(prop);
      if (d !== null) (defaults[s.name] ??= {})[arg] = d;
    }
  }
  return { order, outputs, defaults };
}

/** Every way `now` breaks `was`, one line each, as "tool: change". */
export function breaks(was: Snapshot, now: Snapshot): string[] {
  const out: string[] = [];
  const kept = now.order.filter((n) => was.order.includes(n));
  for (const n of was.order) if (!now.order.includes(n)) out.push(`${n}: removed from tools/list`);
  if (kept.join() !== was.order.filter((n) => now.order.includes(n)).join()) out.push('tools/list: reordered');
  const firstNew = now.order.findIndex((n) => !was.order.includes(n));
  if (firstNew >= 0 && now.order.slice(firstNew).some((n) => was.order.includes(n))) out.push(`${now.order[firstNew]}: inserted before an existing tool, not appended`);
  for (const [tool, keys] of Object.entries(was.outputs)) {
    const nowKeys = now.outputs[tool];
    if (!nowKeys) continue; // a removed tool is reported above; a schema-less tool is not a contract
    for (const k of keys) if (!nowKeys.includes(k)) out.push(`${tool}: output key ${k} removed`);
  }
  for (const [tool, args] of Object.entries(was.defaults)) {
    for (const [arg, d] of Object.entries(args)) {
      const nd = now.defaults[tool]?.[arg];
      if (nd !== undefined && nd !== d) out.push(`${tool}: default of ${arg} changed from ${d} to ${nd}`);
    }
  }
  return out;
}

/**
 * CVL-463 (G1): everything `now` holds that `was` does not, one line each: a new tool, a new output key, a new
 * argument default. Growth is allowed, but only once someone has looked: a write (CVL_CONTRACT_WRITE=1) takes it into
 * the baseline in the same diff a reviewer reads. Before this only a new tool failed; a new key went in unseen.
 */
export function unreviewed(was: Snapshot, now: Snapshot): string[] {
  const out: string[] = [];
  for (const n of now.order) if (!was.order.includes(n)) out.push(`${n}: new tool`);
  for (const [tool, keys] of Object.entries(now.outputs)) {
    if (!was.order.includes(tool) && now.order.includes(tool)) continue; // said once, as the new tool
    for (const k of keys) if (!(was.outputs[tool] ?? []).includes(k)) out.push(`${tool}: new output key ${k}`);
  }
  for (const [tool, args] of Object.entries(now.defaults)) {
    if (!was.order.includes(tool)) continue;
    for (const arg of Object.keys(args)) if (was.defaults[tool]?.[arg] === undefined) out.push(`${tool}: new default for ${arg}`);
  }
  return out;
}

/** The baseline after taking in `now`'s growth: nothing in `was` is dropped, moved or rewritten. */
export function grow(was: Snapshot, now: Snapshot): Snapshot {
  const order = [...was.order, ...now.order.filter((n) => !was.order.includes(n))];
  const outputs = { ...was.outputs };
  for (const [tool, keys] of Object.entries(now.outputs)) outputs[tool] = [...new Set([...(was.outputs[tool] ?? []), ...keys])].sort();
  const defaults: Snapshot['defaults'] = {};
  for (const tool of new Set([...Object.keys(was.defaults), ...Object.keys(now.defaults)])) {
    defaults[tool] = { ...now.defaults[tool], ...was.defaults[tool] };
  }
  return { order, outputs, defaults };
}

const read = (): Baseline => JSON.parse(readFileSync(BASELINE, 'utf8'));

describe('the MCP contract only grows (S-C)', () => {
  it('nothing published is removed, reordered or flipped unless announced', () => {
    const now = snapshot();
    if (process.env.CVL_CONTRACT_WRITE === '1') {
      const was = existsSync(BASELINE) ? read() : { ...now, allowed: [] };
      writeFileSync(BASELINE, JSON.stringify({ ...grow(was, now), allowed: was.allowed }, null, 1) + '\n');
    }
    const base = read();
    const unannounced = breaks(base, now).filter((b) => !base.allowed.some((a) => b === `${a.tool}: ${a.change}`));
    expect(unannounced, 'announce each in contract-baseline.json `allowed` with its changelog entry, or undo it').toEqual([]);
  });

  it('every allowed break names a changelog entry that exists and names the tool', () => {
    for (const a of read().allowed) {
      const file = `${CHANGELOG}${a.changelog}.json`;
      expect(existsSync(file), `${a.changelog} is not in the changelog`).toBe(true);
      expect(readFileSync(file, 'utf8'), `${a.changelog} does not name ${a.tool}`).toContain(a.tool);
    }
  });

  it('the baseline is current: new tools, output keys and defaults are taken in, so a reviewer sees them', () => {
    expect(unreviewed(read(), snapshot()), 'run CVL_CONTRACT_WRITE=1 on this test and commit contract-baseline.json').toEqual([]);
  });

  it('and the currency check FIRES on each kind of growth (CVL-463 G1)', () => {
    const was: Snapshot = { order: ['a'], outputs: { a: ['x'] }, defaults: { a: { limit: '50' } } };
    expect(unreviewed(was, was)).toEqual([]);
    expect(unreviewed(was, { ...was, outputs: { a: ['x', 'y'] } })).toEqual(['a: new output key y']);
    expect(unreviewed(was, { ...was, defaults: { a: { limit: '50', since: '7' } } })).toEqual(['a: new default for since']);
    expect(unreviewed(was, { order: ['a', 'b'], outputs: { ...was.outputs, b: ['p', 'q'] }, defaults: { ...was.defaults, b: { n: '1' } } })).toEqual(['b: new tool']);
    // A written baseline is current again.
    const grown = { order: ['a', 'b'], outputs: { a: ['x', 'y'], b: ['p'] }, defaults: { a: { limit: '50' } } };
    expect(unreviewed(grow(was, grown), grown)).toEqual([]);
  });

  it('and the check FIRES on each kind of break', () => {
    const was: Snapshot = { order: ['a', 'b'], outputs: { a: ['x', 'y'] }, defaults: { a: { limit: '50' } } };
    expect(breaks(was, { order: ['a', 'b', 'c'], outputs: { a: ['x', 'y', 'z'] }, defaults: { a: { limit: '50' } } })).toEqual([]);
    expect(breaks(was, { ...was, order: ['b', 'a'] })).toContain('tools/list: reordered');
    expect(breaks(was, { ...was, order: ['a', 'c', 'b'] })).toContain('c: inserted before an existing tool, not appended');
    expect(breaks(was, { ...was, order: ['a'] })).toContain('b: removed from tools/list');
    expect(breaks(was, { ...was, outputs: { a: ['x'] } })).toContain('a: output key y removed');
    expect(breaks(was, { ...was, defaults: { a: { limit: '200' } } })).toContain('a: default of limit changed from 50 to 200');
  });

  it('a write takes in growth and never forgives a break', () => {
    const was: Snapshot = { order: ['a', 'b'], outputs: { a: ['x', 'y'] }, defaults: { a: { limit: '50' } } };
    const broke: Snapshot = { order: ['b', 'c'], outputs: { a: ['x', 'z'] }, defaults: { a: { limit: '200', new_arg: 'true' } } };
    const written = grow(was, broke);
    expect(written).toEqual({ order: ['a', 'b', 'c'], outputs: { a: ['x', 'y', 'z'] }, defaults: { a: { limit: '50', new_arg: 'true' } } });
    expect(breaks(written, broke)).toEqual(expect.arrayContaining([
      'a: removed from tools/list', 'a: output key y removed', 'a: default of limit changed from 50 to 200',
    ]));
  });
});
