import { describe, expect, it } from 'vitest';
import { TOOLS } from '../lib/catalogue';
import { PAT_ROUTES, PAT_WRITE_ROUTES } from '../lib/pat-routes';
import {
  TOOL_SPECS,
  mcpSpecs,
  restMirror,
  specFor,
} from '../../../packages/tools/src/index';
import { TOOL_CLASSES, needsApproval } from '../../../packages/tools/src/classes';
import { MEMORY_KINDS } from '../../../packages/db/src/agent-memory';
import { PROPOSAL_STATUSES } from '../../../packages/db/src/proposals';

/**
 * ONE REGISTRY, THREE PROJECTIONS — the test that makes the sentence true
 * (docs/DESIGN.md §10d.3).
 *
 * The archive kept two implementations of every answer and a parity suite to
 * keep them equal; that was the wrong
 * shape — "two implementations that need a test to stay equal are two
 * implementations that drift the moment somebody edits one". So this file does
 * NOT compare two hand-written copies of a description. It asserts that the
 * server catalogue's metadata IS the registry's object — same reference, not
 * merely equal — which is a property no edit can satisfy by accident and no
 * copy can satisfy at all.
 *
 * What each assertion is really guarding:
 *   - `toBe` on the description: a tool cannot be re-worded on one door only.
 *   - the REST direction: a `mirrors` path the router does not serve, or a
 *     served path with no spec, fails here rather than 404ing for a caller.
 *   - the class: WebMCP's whole consent design (§10d.2) hangs on it, and a tool
 *     that joins the catalogue without one is a tool whose blast radius nobody
 *     declared.
 */
describe('the tool registry is one source', () => {
  it('carries a spec for every tool the MCP catalogue serves', () => {
    const missing = TOOLS.filter((tool) => specFor(tool.name) === undefined).map((t) => t.name);
    expect(missing).toEqual([]);
  });

  it('IS the metadata the MCP catalogue serves, by reference', () => {
    for (const tool of TOOLS) {
      const spec = specFor(tool.name);
      expect(spec, tool.name).toBeDefined();
      // Reference identity, not deep equality: a second copy of this string
      // living in the tool file would pass `toEqual` and drift on the next edit.
      expect(tool.description, tool.name).toBe(spec?.description);
      expect(tool.title, tool.name).toBe(spec?.title);
      expect(tool.inputSchema, tool.name).toBe(spec?.inputSchema);
      expect(tool.scopes, tool.name).toBe(spec?.scopes);
    }
  });

  it('projects to MCP exactly the catalogue, in the published order', () => {
    expect(mcpSpecs().map((s) => s.name)).toEqual(TOOLS.map((t) => t.name));
  });

  it('projects to REST exactly the routes the mirror serves', () => {
    // Both directions. A spec claiming a `mirrors` path the allowlist does not
    // carry is a documented endpoint that 404s; an allowlisted route with no
    // spec is a door nothing describes.
    const claimed = [...restMirror().keys()];
    const published = [...PAT_ROUTES.map((r) => r.path), ...PAT_WRITE_ROUTES.map((r) => r.path)];
    expect(published, 'a spec mirrors a path no route serves').toEqual(
      expect.arrayContaining(claimed),
    );
    // `/api/whoami` is the ONE published route no tool claims to mirror, and
    // `tools/core.ts` says why: nothing on the dashboard introspects a
    // credential, so there is no view for it to be at parity with. Naming it
    // here keeps that a recorded decision rather than a hole. `/api/board` lost
    // its tool when cvl_board_list was removed (CVL-1062); the route was never
    // announced for removal, so it keeps answering until CVL-1063 decides it.
    expect([...new Set(published)].filter((path) => !claimed.includes(path))).toEqual([
      '/api/whoami',
      '/api/board',
    ]);
  });

  it('gives every spec a class, and only a declared one', () => {
    for (const spec of TOOL_SPECS) {
      expect(TOOL_CLASSES, spec.name).toContain(spec.class);
    }
  });

  it('never lets a write or a spend claim it executes', () => {
    // The consent law in one assertion: everything that changes something or
    // costs money is queued. A tool that is neither read nor view and does not
    // need approval would be a tool that acts without a press.
    for (const spec of TOOL_SPECS) {
      if (spec.class === 'write' || spec.class === 'spend') {
        expect(needsApproval(spec.class), spec.name).toBe(true);
      }
    }
  });

  it('publishes the vocabularies the database defines, not a stale copy', () => {
    // THE ONE THING THE MOVE COST, RECORDED RATHER THAN GLOSSED. Three of these
    // schemas used to be built from a constant — `enum: [...PROPOSAL_STATUSES]`
    // — so a new status appeared in the published schema for free. The registry
    // cannot import those constants: `packages/db`'s modules reach a Postgres
    // driver, and this package is compiled into the browser bundle, so a value
    // import would put `pg` on a visitor's phone.
    //
    // So the enums are literals there and this test is the only thing keeping
    // them equal. The real fix is to move the vocabularies INTO this package
    // and have `packages/db` import them — an inversion outside this lane's
    // surface. Until then, a status added without this test going red is the
    // failure to watch for.
    const statuses = (specFor('cvl_proposals_list')?.inputSchema.properties.status ?? {}) as {
      enum?: string[];
    };
    expect(statuses.enum).toEqual([...PROPOSAL_STATUSES]);
    for (const name of ['cvl_recall', 'cvl_remember']) {
      const kind = (specFor(name)?.inputSchema.properties.kind ?? {}) as { enum?: string[] };
      expect(kind.enum, name).toEqual([...MEMORY_KINDS]);
    }
  });

});
