/**
 * NAMING ONE EXISTING RECORD, WITHOUT PUTTING IDS IN FRONT OF AN OWNER.
 *
 * THE PROBLEM THIS SOLVES. The model's brief is built from CITATIONS and from
 * nothing else — the tool payload never reaches it — so the model can see that
 * a board item exists and what it is called, and it cannot name it. Every verb
 * that CREATES something works without this (`cvl_create_funnel`,
 * `cvl_draft_swap`, `cvl_add_board_item` need no id). Every verb that acts on
 * something that already exists is blocked by it.
 *
 * THE TWO WAYS OUT POINT OPPOSITE WAYS, and this is the second one.
 *
 *   (1) Project ids as citations. Simple, and it collides with a rule this
 *       product already holds: an owner-facing citation must not be a raw
 *       identifier — `funnels.0_name` means nothing to the owner of a shop,
 *       which is exactly why the gate's refusal copy names the LABEL instead.
 *       An id on the sheet is our debugger sitting in the owner's evidence
 *       panel.
 *
 *   (2) THIS. The verb takes the owner's own words — "the checkout funnel" —
 *       and the SERVER resolves them to a row. Ids never enter the model's
 *       context at all, and "the model names things from a fixed menu and never
 *       composes a request" survives intact, because a name is not a request.
 *
 * WHAT IT COSTS, said rather than discovered: a resolver per record type, and a
 * new failure mode when two things are called the same. That failure is the
 * reason this file refuses rather than guesses — see below.
 *
 * AMBIGUITY IS A REFUSAL, NEVER A BEST MATCH. A lookup that returns "the
 * closest one" is how an agent renames the wrong funnel, and the owner finds
 * out later from the row that changed. When several rows match, the refusal
 * NAMES them, so the model's next turn can ask which one — the person is the
 * only party who knows which they meant.
 *
 * See `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md` §4 and the open question
 * recorded under §13.
 */
import { ToolFailure } from '../../mcp-server/lib/registry.ts';

export interface Named {
  readonly id: string;
  readonly name: string;
}

/** Case and surrounding space are noise; an owner types how they speak. */
const fold = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * One row, or a refusal the model can act on.
 *
 * THE ORDER OF THE PASSES IS THE WHOLE BEHAVIOUR. An exact name wins outright,
 * so a funnel literally called "Checkout" is never ambiguous with "Checkout
 * (old)". Only when nothing matches exactly does it fall back to containment,
 * and a containment match that hits several rows refuses with all of them
 * named.
 *
 * `kind` is the owner's word for the thing ("funnel", "swap", "board item"), so
 * the refusal reads as a sentence rather than as a type name.
 */
export function resolveOne<T extends Named>(rows: readonly T[], wanted: string, kind: string): T {
  const target = fold(wanted);
  if (target === '') {
    throw new ToolFailure(`Say which ${kind} you mean — the name it is called.`, { code: 'ambiguous' });
  }
  if (rows.length === 0) {
    throw new ToolFailure(`This site has no ${kind} at all yet, so there is none called “${wanted}”.`, {
      code: 'not_found',
    });
  }

  const exact = rows.filter((r) => fold(r.name) === target);
  if (exact.length === 1) return exact[0]!;
  // TWO ROWS WITH THE SAME NAME IS NOT A MATCH, it is a question. Picking the
  // first would be the "closest one" failure wearing a different hat.
  if (exact.length > 1) {
    throw new ToolFailure(
      `There are ${exact.length} things called “${wanted}” on this site, so I cannot tell which you mean. ` +
        'Rename one of them, or say which by another detail.',
      { code: 'ambiguous' },
    );
  }

  const near = rows.filter((r) => fold(r.name).includes(target) || target.includes(fold(r.name)));
  if (near.length === 1) return near[0]!;
  if (near.length > 1) {
    throw new ToolFailure(
      `Several match “${wanted}”: ${near.map((r) => `“${r.name}”`).join(', ')}. Which one?`,
      { code: 'ambiguous' },
    );
  }

  throw new ToolFailure(
    `There is no ${kind} called “${wanted}” on this site. There is: ${rows.map((r) => `“${r.name}”`).join(', ')}.`,
    { code: 'not_found' },
  );
}
