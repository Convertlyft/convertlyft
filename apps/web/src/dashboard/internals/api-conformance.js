// WHERE THIS SERVER STANDS AGAINST THE MCP SPECIFICATION — the derivation.
//
// Pure, no fetch, no JSX, vitest-seamed the same way `api-reference.js` is
// (apps/web/tests/api-conformance.test.ts). The panel that renders this stays
// mechanical, and it has to: `ApiReferencePanel.jsx` is already near this
// repo's 500-line cap, and a derivation living inside a component is a
// derivation nothing can test.
//
// WHY THIS SECTION EXISTS AT ALL. A developer who hits an undocumented
// deviation is the failure mode. Not "the docs were thin" — a loop written
// against a cursor this server does not accept, or a client built for a
// revision it does not speak, both of which look like our bug and cost a day
// before anybody finds out otherwise. The server already knows every deviation
// it has: `apps/mcp-server/lib/conformance.ts` is a table with a citation on
// every row, paired one-to-one with a test that proves the row. Nothing here
// decides anything — it reads that table out of the manifest and orders it.
//
// DEVIATIONS FIRST, ALWAYS. A conformance list that opens with the boxes we
// tick is marketing. The rows that change what somebody writes are the ones we
// fail, so those lead and the rest follow.

/** The published rows, or an empty list when the server published none. */
function rowsOf(manifest) {
  const rows = manifest?.conformance;
  return Array.isArray(rows) ? rows : [];
}

/**
 * The rows, split by status, deviations first, order preserved inside each.
 *
 * THE SERVER'S ORDER IS KEPT. `conformance.ts` puts the era row first because
 * it is the one that decides whether a client connects at all — re-sorting here
 * would be a second opinion about importance that nothing on the server holds.
 *
 * A group with nothing in it is dropped rather than shown as an empty heading:
 * "0 deviations" from a deployment that published no list is a claim, not an
 * absence.
 */
export function conformanceGroups(manifest) {
  const rows = rowsOf(manifest);
  if (rows.length === 0) return [];
  return ['deviates', 'meets']
    .map((status) => ({
      status,
      rows: rows.filter((row) => row.status === status),
    }))
    .filter((group) => group.rows.length > 0)
    .map((group) => ({
      ...group,
      // Stated before the section is opened, the same courtesy the capability
      // index already pays: a closed heading should say whether opening it is
      // worth the click.
      count: group.rows.length,
      title: group.status === 'deviates' ? 'Where we deviate' : 'Where we conform',
    }));
}

/**
 * One line, before anything is opened: how many rows deviate, out of how many.
 *
 * NOT "FAILED". Most of these are deliberate — no authorization server because
 * there is no token issuer, a scope refusal shaped for a model rather than a
 * status-code reader. Calling them failures would be a different and untrue
 * claim about a server whose owner chose each one.
 */
export function conformanceSummary(manifest) {
  const rows = rowsOf(manifest);
  if (rows.length === 0) return null;
  const deviating = rows.filter((row) => row.status === 'deviates').length;
  if (deviating === 0) {
    return `${rows.length} requirements checked against the specification, and this server meets all of them.`;
  }
  return `${rows.length} requirements checked against the specification. ${deviating} of them we do not meet, deliberately or otherwise, and each one says which and why.`;
}

/**
 * How this API versions, which is: it does not.
 *
 * SAID RATHER THAN OMITTED. MCP itself runs a twelve-month deprecation policy.
 * A page that simply left the subject out would let a reader assume we run one
 * too, and that assumption is the expensive kind — it is made once, at
 * integration time, and discovered when something disappears.
 */
export function versioningLine(manifest) {
  const versioning = manifest?.versioning;
  if (!versioning || typeof versioning.note !== 'string') return null;
  return versioning.note;
}
