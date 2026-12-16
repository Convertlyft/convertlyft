// The classes and the web tools only, never the whole registry: the server door's specs stay out of
// the browser bundle (packages/tools/src/web-tools.ts webSpec).
import { executesImmediately } from '../../../../../../packages/tools/src/classes';
import { webSpec as spec } from '../../../../../../packages/tools/src/web-tools';

/**
 * THE CONSENT GATE — the piece the WebMCP spec does not have (§10d.2).
 *
 * Carried from `apps/web-w7/lib/webmcp/consent.ts` (2026-08-29), with ONE
 * deliberate reduction recorded below.
 *
 * The spec has no permission prompt, no user-gesture requirement and no consent
 * primitive, and it says plainly that an agent "cannot verify the tool's actual
 * effects before execution". This file is the answer: a room does not write an
 * `execute` function. It writes either a READ, or a PROPOSAL — and the two are
 * built by two different functions that will not accept each other's spec.
 *
 *   readTool(name, run)   refuses a spec whose class is write or spend.
 *   proposalTool(...)     NOT BUILT HERE YET — see below.
 *
 * WHAT IS DEDUCTED FROM W7's VERSION, AND WHY IT IS SAFE. W7 also had
 * `proposalTool`, which queued a described-but-unperformed change into a tab
 * tray that a person pressed. `apps/web` has no such tray. Rather than port a
 * queue with no surface to press it on — a proposal nobody can approve is a
 * promise the product does not keep — this build registers only the tools that
 * execute immediately and are read-only.
 *
 * THAT IS NOT A CAPABILITY GAP, because of §10d.6: every web tool is a thin
 * wrapper over something the UI already does, so a tool that is not registered
 * costs a person nothing. And `packages/tools/src/web-tools.ts` says the
 * converse explicitly — "a declared tool with no executor never reaches a
 * browser" — so the write and spend tools stay DECLARED and unreachable rather
 * than reachable and unapprovable.
 *
 * `buildTools` enforces it: hand it a write or a spend and it throws at module
 * scope, where the room defines its tools, rather than shipping something an
 * agent could call and nobody could approve.
 */

/** The result shape WebMCP takes back from `execute`. */
function text(value, isError = false) {
  return { content: [{ type: 'text', text: value }], isError };
}

/** A string is used as-is; anything else is serialised, because a model reads
 *  JSON perfectly well and a room should not write prose about its own numbers
 *  twice. */
function render(value) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/**
 * A tool that runs. Only `read` and `view` may be built this way.
 *
 * THE REFUSAL IS A THROW, not a returned error, and it fires where the room
 * defines its tools. A room that miscategorises a tool takes its own page down
 * in development rather than shipping a write that executes.
 */
export function readTool(name, run) {
  const found = spec(name);
  if (!executesImmediately(found.class)) {
    throw new Error(
      `${name} is a ${found.class} tool and may not be built with readTool: ` +
        'anything that changes something or costs money is queued for a press, ' +
        'and this build has no tray to press it in.',
    );
  }
  return {
    spec: found,
    async execute(args) {
      try {
        return text(render(await run(args ?? {})));
      } catch (cause) {
        // A room that has not loaded, a filter with nothing behind it: a
        // refusal a MODEL can act on, marked as an error result rather than
        // thrown, so it reaches the model instead of the calling library.
        return text(cause instanceof Error ? cause.message : String(cause), true);
      }
    },
  };
}

/**
 * Build a room's tools from a `{ name: run }` table.
 *
 * A name this app has no spec for throws — `spec()` does that — which is what
 * stops a room inventing a tool with a description nobody reviewed.
 */
export function buildTools(table) {
  return Object.entries(table).map(([name, run]) => readTool(name, run));
}
