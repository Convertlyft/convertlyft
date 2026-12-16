import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../lib/connections-store.ts';
import { buildCitations } from '../lib/ask-citations.ts';
import { ownerGuidance } from '../lib/ask-notes.ts';
import { rememberMemory, writeOwnerNote } from '../../../packages/db/src/agent-memory.ts';
import type { AskToolOutcome } from '../lib/ask-tools.ts';

/**
 * D17 — NOTES REACH THE MODEL AS NOTES, NOT AS TRANSCRIPT.
 *
 * The brief is what the model is told about this site. It is built from two
 * things and only two: the readings this turn took, and the owner's standing
 * instructions. What it must NEVER contain is the text of an earlier turn's
 * ANSWER — because an old answer's numbers were true when they were measured
 * and are being quoted now, which is the failure this whole product exists to
 * refuse.
 *
 * This asserts the composition of the brief itself, which is the thing the
 * acceptance criterion names.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;

/** What an earlier turn said. It must appear nowhere in the brief. */
const OLD_ANSWER =
  'Last week you had 1,057 sessions and 12 purchases, and /cart lost the most people.';

const ok = (name: string, payload: Record<string, unknown>): AskToolOutcome =>
  ({ ok: true, name, payload } as unknown as AskToolOutcome);

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('brief', 'https://shop.example')).workspace_id;

  // A thread with a finished answer in it, so there IS a transcript to leak.
  const convo = (
    await driver.query<{ id: string }>(
      `insert into ask_conversations (workspace_id, title) values ($1, 'earlier') returning id`,
      [ws],
    )
  )[0]!.id;
  await driver.query(
    `insert into ask_turns (conversation_id, workspace_id, position, question, answer, status)
     values ($1, $2, 0, 'how did last week go?', $3, 'ready')`,
    [convo, ws, OLD_ANSWER],
  );

  await writeOwnerNote(driver as never, ws, { kind: 'decision', statement: 'We never discount.' });
  await rememberMemory(driver as never, { workspaceId: ws, kind: 'preference', statement: 'Keep it short.' });
});

afterAll(async () => {
  await db.close();
});

describe('what the brief is made of', () => {
  it('carries the readings this turn took, and the owner’s instructions', async () => {
    const sheet = buildCitations([ok('cvl_kpi', { evidence: 'measured', kpis: { sessions: { state: 'ok', value: 42, display: '42' } } })]);
    const brief = sheet.brief + (await ownerGuidance(driver, ws));
    expect(brief).toContain('kpi.sessions');
    expect(brief).toContain('We never discount.');
  });

  it('carries no text from an earlier turn’s answer', async () => {
    const sheet = buildCitations([ok('cvl_kpi', { evidence: 'measured', kpis: { sessions: { state: 'ok', value: 42, display: '42' } } })]);
    const brief = sheet.brief + (await ownerGuidance(driver, ws));
    expect(brief, 'an earlier answer reached the brief').not.toContain(OLD_ANSWER);
    // And not a fragment of it either — an old figure quoted into a new brief
    // is the same failure at a smaller size.
    expect(brief).not.toContain('1,057');
    expect(brief).not.toContain('lost the most people');
  });

  it('carries no figure at all that this turn did not read', async () => {
    const sheet = buildCitations([ok('cvl_kpi', { evidence: 'measured', kpis: { sessions: { state: 'ok', value: 42, display: '42' } } })]);
    const brief = sheet.brief + (await ownerGuidance(driver, ws));
    // Every numeral in the brief belongs to a citation this turn produced. The
    // instructions section is prose the owner typed, and the gate refuses any
    // numeral in it that reaches an answer.
    const numerals = brief.match(/\d[\d,]*/g) ?? [];
    for (const n of numerals) {
      expect(['42'], `the brief carries ${n}, which this turn did not read`).toContain(n);
    }
  });
});

describe('a note reaches the model as a note', () => {
  it('arrives in a section that says what it is, not as something said earlier', async () => {
    const guidance = await ownerGuidance(driver, ws);
    expect(guidance).toMatch(/WHAT THE OWNER HAS TOLD YOU/);
    expect(guidance).toContain('(decision) We never discount.');
    // Labelled by kind, so the model can tell an instruction from a finding —
    // and told, out loud, that none of it is a reading.
    expect(guidance).toMatch(/NOT a reading/);
  });

  it('keeps Ask’s own notes out of the instructions section', async () => {
    // Ask's notes reach a turn through `cvl_recall`, as readings on the sheet.
    // Putting them here would present what Ask worked out as something the
    // owner said.
    expect(await ownerGuidance(driver, ws)).not.toContain('Keep it short.');
  });
});
