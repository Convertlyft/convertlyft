/**
 * Two checks every door makes on a tool call, kept here so the doors cannot
 * disagree (MCP/API backlog 2026-10-10, items 105 and 106).
 *
 * Pure functions over names and schemas: no runtime, like the rest of this
 * package.
 */

/** Arguments every tool takes from the door itself rather than its own schema. */
export const DOOR_ARGUMENTS: readonly string[] = ['fields'];

/**
 * Argument names the schema does not declare. A tool that silently ignores a
 * misspelt or invented argument answers a different question from the one
 * asked, and the caller cannot tell.
 */
export function unknownArguments(
  schema: { properties?: Record<string, unknown> } | undefined,
  args: Record<string, unknown>,
  allowed: readonly string[] = DOOR_ARGUMENTS,
): string[] {
  const declared = schema?.properties ?? {};
  return Object.keys(args).filter((key) => !(key in declared) && !allowed.includes(key));
}

/** The sentence a door returns for {@link unknownArguments}. */
export function unknownArgumentsProblem(
  unknown: readonly string[],
  schema: { properties?: Record<string, unknown> } | undefined,
): string {
  const takes = Object.keys(schema?.properties ?? {});
  const named = unknown.map((k) => JSON.stringify(k)).join(', ');
  return `${named} ${unknown.length === 1 ? 'is not an argument' : 'are not arguments'} of this tool. It takes: ${takes.length ? takes.join(', ') : 'no arguments'}, plus fields`;
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/**
 * Up to three names close to `asked`: edit distance within a third of the
 * name's length, or one name containing the other once the `cvl_` prefix is
 * set aside. Closest first. Empty when nothing is close — a guess that is not
 * close is worse than none.
 */
export function didYouMean(asked: string, names: readonly string[]): string[] {
  const bare = (n: string) => n.toLowerCase().replace(/^cvl_/, '');
  const q = bare(asked);
  if (q === '') return [];
  return names
    .map((name) => {
      const n = bare(name);
      const d = distance(q, n);
      const contains = q.length >= 4 && (n.includes(q) || q.includes(n));
      return { name, d, close: d <= Math.max(2, Math.floor(n.length / 3)) || contains };
    })
    .filter((c) => c.close && c.name !== asked)
    .sort((a, b) => a.d - b.d || a.name.localeCompare(b.name))
    .slice(0, 3)
    .map((c) => c.name);
}
