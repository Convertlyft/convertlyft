/**
 * G3 (SPEED-SCALE-BUILD): an owner's A/B test, stored as one `swap_experiments`
 * row and one `swaps` row per arm (migration 0143 — the shape the tag already
 * reads, `exp: { id, arm, split, control }`).
 *
 * DRAFT FIRST. A test is created with every arm switched off and status
 * `draft`, so nothing reaches a visitor; each variant can be previewed by its
 * owner alone through the ordinary swap preview. `launchTest` starts it and
 * switches every arm on in one statement, then recompiles — the compile bakes
 * an arm only while its experiment is `running` (swaps.ts).
 *
 * The same refusals as any swap run on every arm before anything is written:
 * a test is not a way around "never swap a price, stock or legal text".
 */
import { refuseSwap, type Refusal } from './swap-refusals';
import { compileAndBake, type SwapPageKind, type SwapStore, type SwapTerm } from './swaps';

/** Arm names in the order the tag assigns them (swap.ts ARM_NAMES). */
export const TEST_ARMS = ['control', 'v1', 'v2', 'v3'] as const;
export const MAX_VARIANTS = TEST_ARMS.length - 1;

export interface CreateTestInput {
  readonly name: string;
  readonly pageKind: SwapPageKind;
  readonly pageValue: string;
  readonly elementSelector: string;
  /** The words on the element today — what the control arm keeps. */
  readonly original: string;
  readonly goalEventKey: string | null;
  readonly goalPath?: string | null;
  /** Percent per arm, control first, summing to 100. */
  readonly split: readonly number[];
  /** The new words, one per variant. */
  readonly variants: readonly string[];
  /** G5: the smallest relative improvement worth acting on (0.1 = 10%). */
  readonly minEffect?: number;
  /** Who is in the test at all; an empty list is everybody. */
  readonly audience?: readonly SwapTerm[];
  readonly createdBy?: string | null;
}

export type CreateTestResult =
  | { ok: true; id: string; arms: Array<{ arm: string; swapId: string }> }
  | { ok: false; refusal: Refusal };

const refused = (because: string, field: Refusal['field'] = 'audience'): CreateTestResult => ({
  ok: false,
  refusal: { field, because },
});

export async function createTest(db: SwapStore, workspaceId: string, input: CreateTestInput): Promise<CreateTestResult> {
  const variants = input.variants.map((v) => v.trim());
  if (variants.length < 1 || variants.length > MAX_VARIANTS || variants.some((v) => v === '')) {
    return refused(`A test needs between 1 and ${MAX_VARIANTS} new versions, each with words in it.`, 'change');
  }
  const split = input.split.map((n) => Math.trunc(n));
  if (
    split.length !== variants.length + 1 ||
    split.some((n) => !(n > 0)) ||
    split.reduce((a, b) => a + b, 0) !== 100
  ) {
    return refused('Every version needs a share of people, and the shares need to add up to 100%.');
  }
  for (const value of [input.original, ...variants]) {
    const refusal = refuseSwap({
      name: input.name,
      elementSelector: input.elementSelector,
      changeKind: 'text',
      changeValue: value,
    });
    if (refusal) return { ok: false, refusal };
  }

  const minEffect = input.minEffect ?? 0.1;
  if (!(minEffect > 0 && minEffect <= 1)) return refused('The smallest change worth acting on has to be between 1% and 100%.');
  const [exp] = await db.query<{ id: string }>(
    `INSERT INTO swap_experiments (workspace_id, name, status, goal_event_key, goal_path, arms_split, min_effect)
     VALUES ($1, $2, 'draft', $3, $4, $5::int[], $6) RETURNING id`,
    [workspaceId, input.name, input.goalEventKey, input.goalPath ?? null, split, minEffect],
  );
  if (!exp) return refused('We could not save that test. Nothing was changed on your site.');

  const pageValue = input.pageKind === 'any' ? '' : input.pageValue;
  const audience = JSON.stringify(input.audience ?? []);
  const arms: Array<{ arm: string; swapId: string }> = [];
  const values = [input.original, ...variants];
  for (let i = 0; i < values.length; i += 1) {
    const arm = TEST_ARMS[i]!;
    const [row] = await db.query<{ id: string }>(
      `INSERT INTO swaps
         (workspace_id, name, page_kind, page_value, element_selector, change_kind, change_value,
          audience_kind, audience, created_by, enabled, experiment_id, arm, is_control)
       VALUES ($1, $2, $3, $4, $5, 'text', $6, 'rule', $7::jsonb, $8, false, $9, $10, $11)
       RETURNING id`,
      [
        workspaceId,
        `${input.name} — ${i === 0 ? 'original' : `version ${String.fromCharCode(65 + i)}`}`,
        input.pageKind,
        pageValue,
        input.elementSelector,
        values[i],
        audience,
        input.createdBy ?? null,
        exp.id,
        arm,
        i === 0,
      ],
    );
    arms.push({ arm, swapId: row!.id });
  }
  return { ok: true, id: exp.id, arms };
}

/** Start a draft test: running, every arm on, recompiled. False when there was no draft to start. */
export async function launchTest(db: SwapStore, workspaceId: string, testId: string): Promise<boolean> {
  const started = await db.query<{ id: string }>(
    `UPDATE swap_experiments SET status = 'running', started_at = now(), updated_at = now()
      WHERE id = $2 AND workspace_id = $1 AND status = 'draft' RETURNING id`,
    [workspaceId, testId],
  );
  if (started.length === 0) return false;
  await db.query(
    `UPDATE swaps SET enabled = true, updated_at = now() WHERE workspace_id = $1 AND experiment_id = $2`,
    [workspaceId, testId],
  );
  await compileAndBake(db, workspaceId);
  return true;
}

export interface TestRow {
  id: string;
  name: string;
  status: 'draft' | 'running' | 'stopped';
  goal_event_key: string | null;
  arms_split: number[];
  min_effect: number;
  stop_reason: string | null;
}

export async function listTests(db: SwapStore, workspaceId: string): Promise<TestRow[]> {
  return db.query<TestRow>(
    `SELECT id, name, status, goal_event_key, arms_split, min_effect::float8 AS min_effect, stop_reason FROM swap_experiments
      WHERE workspace_id = $1 AND plan_doc IS NULL ORDER BY created_at DESC, id ASC`,
    [workspaceId],
  );
}
