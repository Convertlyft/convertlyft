/**
 * CVL-156 S9a + S9c — the legacy cvl session replay, PLAYER SIDE ONLY (CVL-582 S11).
 *
 * The cvl recorder that lived here (`startReplay`, the `/replay.js` artifact) is retired with the cvl lane; rec1
 * (`/rec.js`) records every site. What stays is what the recordings it left need until retention expires them:
 * `applyPatches`, the inverse of the patches it emitted, read by the dashboard's cvl player
 * (apps/web/src/dashboard/internals/replay-frames.ts) and the archived playback route, and the serializers,
 * re-exported from their own module (the heatmap capture uses them; see replay-serialize.ts for the masking guarantee).
 */

// `MAX_CHILDREN` is imported rather than re-declared: applyPatches has to clamp to the SAME number the walk used.
import { MAX_CHILDREN, idOf, resetIds, serializeNode, serializeNodeVisual, snapshot, visualSnapshot } from './replay-serialize';

// Re-exported so the tests and the player keep one import site.
export { idOf, resetIds, serializeNode, serializeNodeVisual, snapshot, visualSnapshot };

/**
 * Apply patches to a serialized tree — the inverse of what the recorder emits.
 *
 * It lives here, beside the emitter, on purpose: a recorder whose output nobody
 * can reconstruct is a recorder nobody can trust, and keeping the two in one
 * file means a change to the patch shape cannot silently diverge from the thing
 * that reads it.
 */
export function applyPatches(
  tree: Record<string, unknown> | null,
  patches: Array<Record<string, unknown>>,
): Record<string, unknown> | null {
  if (!tree) return tree;
  const root = JSON.parse(JSON.stringify(tree)) as Record<string, unknown>;

  const find = (
    node: Record<string, unknown>,
    id: number,
  ): { node: Record<string, unknown>; parent: Record<string, unknown> | null } | null => {
    if (node.i === id) return { node, parent: null };
    const kids = (node.c as Array<Record<string, unknown>>) || [];
    for (const k of kids) {
      if (k.i === id) return { node: k, parent: node };
      const hit = find(k, id);
      if (hit) return hit.parent ? hit : { node: hit.node, parent: k };
    }
    return null;
  };

  for (const p of patches) {
    const ops = (p.ops as Array<Record<string, unknown>>) || [];
    for (const op of ops) {
      const target = find(root, op.i as number);
      if (op.op === 'attr' && target) {
        if (op.v === null) delete target.node[op.n as string];
        else target.node[op.n as string] = op.v;
      } else if (op.op === 'text' && target) {
        target.node.v = op.v;
      } else if (op.op === 'add') {
        const parent = find(root, op.p as number);
        if (parent) {
          const kids = (parent.node.c as Array<Record<string, unknown>>) || [];
          // COPY the added subtree. Splicing `op.n` itself puts the caller's
          // patch object inside the tree we hand back, so the next `text`,
          // `attr` or `del` op that resolves to a node under it writes THROUGH
          // into the patch — and the patch is the stored recording. Playback
          // then rewrites the session it is playing: seek forward past a
          // mutation and the earlier frame is gone for good. Line 180 clones the
          // baseline for the same reason; an added node is no less an input.
          const node = JSON.parse(JSON.stringify(op.n)) as Record<string, unknown>;
          if (!kids.some((k) => k.i === node.i) && kids.length < MAX_CHILDREN) {
            // Insert BEFORE the sibling the DOM inserted before. Appending
            // blindly reorders every prepend — list heads, toast stacks and
            // React index inserts all land at the wrong end.
            const at = op.b == null ? -1 : kids.findIndex((k) => k.i === op.b);
            if (at >= 0) kids.splice(at, 0, node);
            else kids.push(node);
          }
          parent.node.c = kids;
        }
      } else if (op.op === 'del') {
        const parent = find(root, op.p as number);
        if (parent && Array.isArray(parent.node.c)) {
          parent.node.c = (parent.node.c as Array<Record<string, unknown>>).filter((k) => k.i !== op.i);
          if ((parent.node.c as unknown[]).length === 0) delete parent.node.c;
        }
      }
    }
  }
  return root;
}
