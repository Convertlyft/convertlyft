import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../lib/connections-store.ts';
import { ASK_DEFAULT_TOOLS, MAX_TOOLS_PER_TURN, TOOL_WORDS, type AskStep } from '../lib/ask-tools.ts';
import { mergeReadings, READING_FLOOR, runReadings, shouldPrefetch, startPrefetch, NOT_THE_SITE } from '../lib/ask-prefetch.ts';

/**
 * THE READING THAT STARTS BEFORE THE ROUTER HAS SPOKEN.
 *
 * Measured on the deploy: the routing call takes seven to nine seconds, and
 * until it answers there is exactly ONE thing on the page — the route step.
 * Read blind against a rival, that is the stretch the streaming state lost on:
 * second two and second five look the same.
 *
 * The fix is not another sentence, and one reading was not enough of one: a
 * local query finishes in milliseconds, so a single prefetched line left
 * seconds one to eight looking exactly as static as before. The whole
 * DETERMINISTIC FLOOR runs instead — `ASK_DEFAULT_TOOLS` plus `cvl_recall`,
 * every one of them a query against our own database with no vendor call and
 * no credit behind it — so three or four completed lines with real durations
 * land while the router is still thinking, and its own picks then run against
 * a warm sheet.
 *
 * Two properties carry the whole design, and both are tested here:
 *   1. THE GATE IS THE SAFETY. A greeting must not grow a checklist, and the
 *      only way to be sure no step frame goes out for one is never to start a
 *      reading for one. `shouldPrefetch` is that gate, and it is conservative.
 *   2. ONE READING, ONE RUN. A reading the router also asks for must not run
 *      twice, and the turn's ceiling must still bound the total.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('ask prefetch', 'https://shop.example')).workspace_id;
});

afterAll(async () => {
  await db.close();
});

describe('which messages are worth reading for before the router speaks', () => {
  it('says yes to a question about the site', () => {
    for (const question of [
      'how is the site doing?',
      'is the tag sending?',
      'how many sessions last week?',
      'why are people dropping off?',
      'what changes are waiting?',
      'show me my funnels',
      'which errors are worst',
      'Can you push the snippet to GitHub?',
      // The turn production got wrong on 2026-09-01: no reading started, the
      // router picked nothing, and a site with a month of data was told it had
      // no readings yet. `SITUATION_WORDS` in ask-prefetch.ts.
      'what is the update here, what needs to be done?',
      "what's the status?",
      'give me a summary',
    ]) {
      expect(shouldPrefetch(question), question).toBe(true);
    }
  });

  /**
   * THE VOCABULARY BOTH SPINES NAME, and it is theirs rather than a list
   * invented here: `routeSpine()` says "a greeting, thanks, small talk, or a
   * question about what this assistant is or can do needs none", and
   * `ASK_SPINE` says the same in the second person. None of those messages uses
   * a word the product uses for something it reads, which is exactly why an
   * allowlist of the product's own words excludes them without a second list.
   */
  it('says no to a greeting, to thanks, and to a question about the assistant itself', () => {
    for (const question of [
      'hi',
      'hi there',
      'hello!',
      'hey',
      'good morning',
      'thanks',
      'thank you',
      'thanks, that helps',
      'what are you?',
      'who are you?',
      'what can you do?',
      'what can you help me with?',
      'how do you work?',
      '',
      '   ',
    ]) {
      expect(shouldPrefetch(question), question).toBe(false);
    }
  });

  /**
   * THE WORDS THEMSELVES CARRY NO GLUE, and this pin exists because the same
   * mistake was made twice in one afternoon. `SITE_WORDS` is DERIVED from
   * `TOOL_WORDS`, so an ordinary English word in one of those phrases becomes a
   * word that makes any sentence look like a question about the site:
   *
   *   "clicks that got no answer"      -> `that` -> "thanks, that helps" prefetched
   *   "how far down pages people get"  -> `how`  -> "how do you work?" prefetched
   *
   * Both were caught downstream, by the greeting test, which names the symptom
   * rather than the cause. This names the cause, at the source, so the next
   * person writing a tool word learns it from a failure that points at their
   * own line.
   */
  it('names things — no tool word smuggles glue into the site vocabulary', () => {
    const GLUE = new Set([
      'that', 'this', 'how', 'what', 'why', 'when', 'who', 'with', 'from', 'your', 'you',
      'and', 'the', 'for', 'are', 'can', 'got', 'get', 'not', 'its', 'about', 'them', 'they',
    ]);
    for (const [name, word] of Object.entries(TOOL_WORDS)) {
      // Glue that NOT_THE_SITE already excludes is harmless — "your headline
      // numbers" has always contained `your`, and `your` is on that list. What
      // must never happen is glue the exclusion list has NOT heard of, which is
      // exactly what `that` and `how` were.
      const glue = word
        .toLowerCase()
        .split(/[^a-z]+/)
        .filter((w) => GLUE.has(w) && !NOT_THE_SITE.has(w));
      expect(
        glue,
        `${name}'s word "${word}" puts ${glue.join(', ')} into the site vocabulary, and NOT_THE_SITE does not exclude it`,
      ).toEqual([]);
    }
  });

  it('accepts the product’s own word for every reading it can run', () => {
    for (const word of Object.values(TOOL_WORDS)) {
      expect(shouldPrefetch(`what about ${word}?`), word).toBe(true);
    }
  });

  /**
   * WHEN UNSURE, NO. A question that uses none of the product's words gets
   * today's behaviour — the readings start after the router answers — which is
   * slower than it could be and is not a regression. The alternative, guessing
   * yes, puts a step frame on a turn that may turn out to be a greeting.
   */
  it('says no rather than guessing when the question names nothing it reads', () => {
    expect(shouldPrefetch('what should I fix first?')).toBe(false);
    expect(shouldPrefetch('anything new?')).toBe(false);
  });

  /**
   * THE TWO WORDS PRODUCTION MISSED, and they were not exotic ones.
   *
   * Measured 2026-08-31 across five live turns: a question asking for an
   * end-to-end plan of what to change on the WEBSITE, and a second question
   * about a FUNNEL, both fell outside this gate — "website" is not the string
   * "site" and "funnel" is not the string "funnels" — so two questions plainly
   * about the site were read as small talk. That is not a vocabulary problem:
   * the product's own words were in the sentence, in the forms a person types
   * them. The allowlist is unchanged and still derived from the same two
   * places; only the MATCH widened, to the word's stem and to the tail of a
   * compound.
   */
  it('reads the product’s own words in the forms people actually type them', () => {
    for (const question of [
      'give me an end-to-end plan of what to change on the website',
      'how is my funnel doing?',
      'which session dropped off?',
      'what error is worst?',
    ]) {
      expect(shouldPrefetch(question), question).toBe(true);
    }
  });
});

describe('the deterministic floor', () => {
  it('is what the engine would have read anyway: the default readings, plus the mind', () => {
    expect(READING_FLOOR.map((r) => r.name)).toEqual([...ASK_DEFAULT_TOOLS, 'cvl_recall']);
  });

  it('carries the arguments the turn would have used, so a prefetched outcome is the one it wanted', () => {
    expect(READING_FLOOR.find((r) => r.name === 'cvl_recall')?.args).toEqual({ limit: 8 });
    for (const request of READING_FLOOR) {
      if (request.name !== 'cvl_recall') expect(request.args).toEqual({});
    }
  });
});

describe('the readings that run beside the router', () => {
  const collect = () => {
    const steps: AskStep[] = [];
    return { steps, onStep: (s: AskStep) => void steps.push(s) };
  };

  it('starts nothing at all for a greeting, so nothing can be shown for one', () => {
    const seen = collect();
    const refuse = {
      query: () => {
        throw new Error('a greeting must not reach the database');
      },
    } as unknown as PgDriver;
    expect(startPrefetch({ store: refuse, ws, question: 'hi there', onStep: seen.onStep })).toBeNull();
    expect(seen.steps).toEqual([]);
  });

  it('opens the first line synchronously, before anything is awaited', () => {
    const seen = collect();
    const handle = startPrefetch({ store: driver, ws, question: 'how is the site doing?', onStep: seen.onStep });
    expect(handle).not.toBeNull();
    // The frame is already out — this is the property the whole change rests
    // on, and it is checked before a single `await`.
    const first = READING_FLOOR[0]!.name;
    expect(seen.steps).toEqual([{ id: first, label: TOOL_WORDS[first], state: 'running' }]);
    return handle?.outcomes;
  });

  /**
   * THE LINES LAND ONE AFTER ANOTHER, which is the point of reading the floor
   * rather than one reading: the wait fills with finished work while the router
   * is still out, instead of one line arriving in the first millisecond and
   * nothing following it for eight seconds.
   */
  it('closes each line with the milliseconds it took, in the order they ran', async () => {
    const seen = collect();
    const handle = startPrefetch({ store: driver, ws, question: 'how is the site doing?', onStep: seen.onStep });
    const outcomes = await handle!.outcomes;
    expect(handle!.names).toEqual(READING_FLOOR.map((r) => r.name));
    expect(outcomes.map((o) => o.name)).toEqual(READING_FLOOR.map((r) => r.name));
    expect(outcomes.every((o) => o.ok)).toBe(true);
    expect(seen.steps.map((s) => `${s.id}:${s.state}`)).toEqual(
      READING_FLOOR.flatMap((r) => [`${r.name}:running`, `${r.name}:done`]),
    );
    expect(seen.steps.filter((s) => s.state === 'done').every((s) => typeof (s as { ms?: number }).ms === 'number')).toBe(true);
  });

  it('leaves no line spinning when a reading fails', async () => {
    const seen = collect();
    const broken = {
      query: async () => {
        throw new Error('database is away');
      },
    } as unknown as PgDriver;
    const handle = startPrefetch({ store: broken, ws, question: 'how is the site doing?', onStep: seen.onStep });
    const outcomes = await handle!.outcomes;
    expect(outcomes.every((o) => !o.ok)).toBe(true);
    expect(seen.steps.map((s) => s.state)).toEqual(READING_FLOOR.flatMap(() => ['running', 'failed']));
  });
});

describe('one reading, one run', () => {
  const names = (rs: readonly { name: string }[]): string[] => rs.map((r) => r.name);
  const floor = READING_FLOOR.map((r) => r.name);

  it('adds what already ran to what the router asked for, each of them once', () => {
    const merged = mergeReadings([{ name: 'cvl_seo_rank', args: {} }], floor);
    expect(names(merged)).toEqual(['cvl_seo_rank', ...floor]);
  });

  it('does not run a reading the router also asked for a second time', () => {
    const merged = mergeReadings(
      [
        { name: 'cvl_recall', args: { limit: 3 } },
        { name: 'cvl_kpi', args: {} },
      ],
      floor,
    );
    expect(names(merged).filter((n) => n === 'cvl_recall')).toHaveLength(1);
    expect(names(merged).filter((n) => n === 'cvl_kpi')).toHaveLength(1);
    expect(names(merged)).toEqual(['cvl_recall', 'cvl_kpi', 'cvl_issues_list', 'cvl_install_verify', 'cvl_watch']);
  });

  /**
   * A ROUTER THAT PICKED EXACTLY THE FLOOR IS THE TURN THAT ALWAYS EXISTED.
   * Same readings, same order, nothing added — which is what makes "the answer
   * did not get worse" checkable rather than asserted.
   */
  it('leaves a turn whose router picked exactly the floor exactly as it was', () => {
    const merged = mergeReadings(ASK_DEFAULT_TOOLS.map((name) => ({ name, args: {} })), floor);
    expect(names(merged)).toEqual([...ASK_DEFAULT_TOOLS, 'cvl_recall']);
    // The floor's own length, not the router's cap: the two were the same
    // number until the floor grew, and pinning the cap here would have made a
    // floor that lost its last reading look correct.
    expect(merged).toHaveLength(READING_FLOOR.length);
  });

  /**
   * THE CEILING IS THE ROUTER'S, PLUS THE FLOOR. `MAX_TOOLS_PER_TURN` exists so
   * a question is not an audit — it bounds what a model may CHOOSE to run. The
   * floor is not chosen: it is a fixed set that ran before the router spoke,
   * bounded by construction, with no vendor call behind any of it. So it is
   * added to the cap rather than counted against it, and the router still may
   * not pick more than four.
   */
  it('bounds the total at the router ceiling plus the floor', () => {
    const merged = mergeReadings(
      [
        { name: 'cvl_seo_rank', args: {} },
        { name: 'cvl_seo_keywords', args: {} },
        { name: 'cvl_seo_backlinks', args: {} },
        { name: 'cvl_seo_audit', args: {} },
        { name: 'cvl_seo_ai', args: {} },
      ],
      floor,
    );
    expect(merged).toHaveLength(MAX_TOOLS_PER_TURN + READING_FLOOR.length);
    // The fifth pick is the one that falls, not a floor reading that already ran.
    expect(names(merged)).not.toContain('cvl_seo_ai');
    for (const name of floor) expect(names(merged)).toContain(name);
  });

  /**
   * THE MIND IS PRESENT EITHER WAY, and as of T2.3 that is true without an
   * asterisk.
   */
  it('appends the mind on a substantive turn that had no prefetch', () => {
    expect(names(mergeReadings([{ name: 'cvl_kpi', args: {} }], []))).toEqual(['cvl_kpi', 'cvl_recall']);
  });

  /**
   * CHANGED 2026-09-13 (T2.3), AND THIS TEST USED TO ASSERT THE OPPOSITE.
   *
   * It was called "leaves the mind out when the router filled the turn" and it
   * pinned `merged.length < MAX_TOOLS_PER_TURN` — so a router naming four picks
   * silently dropped the workspace ledger from its own turn. The old comment
   * defended it only as "exactly what it has always been", which is a
   * description rather than a reason.
   *
   * THE REASON RUNS THE OTHER WAY, and the test directly above this one already
   * states it: `MAX_TOOLS_PER_TURN` "bounds what a model may CHOOSE to run. The
   * floor is not chosen… So it is added to the cap rather than counted against
   * it." `READING_FLOOR` contains `MIND`. The mind IS floor, and it was the one
   * floor reading counted against a ceiling that does not apply to it —
   * mandatory or optional depending only on whether a prefetch happened to
   * fire, which is not a rule anybody chose.
   */
  it('keeps the mind even when the router filled the turn and nothing was prefetched', () => {
    const merged = mergeReadings(
      [
        { name: 'cvl_kpi', args: {} },
        { name: 'cvl_issues_list', args: {} },
        { name: 'cvl_sessions_summary', args: {} },
        { name: 'cvl_funnels_list', args: {} },
      ],
      [],
    );
    expect(merged).toHaveLength(MAX_TOOLS_PER_TURN + 1);
    expect(names(merged)).toContain('cvl_recall');
    // The router still may not pick more than four. Nothing it asked for fell.
    expect(names(merged).filter((n) => n !== 'cvl_recall')).toHaveLength(MAX_TOOLS_PER_TURN);
  });
});

/**
 * THE ARGUMENTS DECIDE WHETHER A PREFETCHED READING IS THE ONE THE ROUTER
 * ASKED FOR.
 *
 * The floor runs `cvl_kpi` over its default window because that is what a turn
 * with no window in the question gets. A router that asks for a NAMED window is
 * asking a different question of the same reading, and serving it the default
 * would answer about a period nobody asked about — the exact failure this
 * product exists to refuse. So the request runs, and the prefetched outcome is
 * dropped rather than shown beside it.
 */
describe('a prefetched reading is reused only when it is the same reading', () => {
  const onStep = () => {};

  it('reuses it when the router asks with no arguments of its own', async () => {
    const prefetched = await startPrefetch({ store: driver, ws, question: 'how is the site doing?', onStep })!.outcomes;
    const marked = prefetched.map((o) => (o.name === 'cvl_kpi' ? { ...o, payload: { ...(o.payload as object), marked: true } } : o));
    const outcomes = await runReadings({
      store: driver,
      ws,
      requests: [{ name: 'cvl_kpi', args: {} }],
      prefetched: marked,
      local: [],
      onStep,
    });
    expect(outcomes).toHaveLength(1);
    expect((outcomes[0]?.payload as { marked?: boolean }).marked).toBe(true);
  });

  it("runs the router's own when it asks for a different window, and drops the prefetched one", async () => {
    const prefetched = await startPrefetch({ store: driver, ws, question: 'how is the site doing?', onStep })!.outcomes;
    const marked = prefetched.map((o) => (o.name === 'cvl_kpi' ? { ...o, payload: { ...(o.payload as object), marked: true } } : o));
    const outcomes = await runReadings({
      store: driver,
      ws,
      requests: [{ name: 'cvl_kpi', args: { from: '2026-08-01', to: '2026-08-25' } }],
      prefetched: marked,
      local: [],
      onStep,
    });
    expect(outcomes).toHaveLength(1);
    expect((outcomes[0]?.payload as { marked?: boolean }).marked).toBeUndefined();
    expect((outcomes[0]?.payload as { window: { from: string; to: string } }).window).toEqual({
      from: '2026-08-01',
      to: '2026-08-25',
      // MCP/API backlog 49: every dated window says its zone — the site's report zone (K2): this
      // workspace was created after 0323, so UTC.
      time_zone: 'UTC',
    });
  });
});

/**
 * T2.3 — THE MIND IS NOT AN OPTIONAL EXTRA WHEN THE ROUTER IS BUSY.
 *
 * `cvl_recall` reaches a turn by two different doors, and only one of them was
 * unconditional. On a prefetched turn it has already RUN, so it arrives through
 * the `already` branch, which is appended with no reference to the tool cap. On
 * a turn with no prefetch it arrived through the tail branch — guarded by
 * `merged.length < MAX_TOOLS_PER_TURN` — so a router that named a full slate of
 * picks pushed the ledger out of its own turn, in silence, with no step, no
 * frame and no refusal.
 *
 * That is the same shape as the bug above it: the floor is allowed to exceed
 * the cap because the cap governs what the ROUTER may ask for, not what this
 * product always reads. The mind is floor.
 */
describe('a full slate of router picks cannot push the ledger out of the turn', () => {
  it('keeps cvl_recall when the router named the maximum and nothing was prefetched', () => {
    const full = Array.from({ length: MAX_TOOLS_PER_TURN }, (_, i) => ({
      name: `cvl_not_recall_${i}`,
      args: {},
    }));
    const merged = mergeReadings(full, []);
    expect(merged.map((r) => r.name)).toContain('cvl_recall');
    // Every pick the router asked for still survives; the mind rides on top.
    for (const pick of full) expect(merged.map((r) => r.name)).toContain(pick.name);
  });

  it('still adds it only once when the router asked for it itself', () => {
    const withRecall = [
      { name: 'cvl_recall', args: { limit: 3 } },
      ...Array.from({ length: MAX_TOOLS_PER_TURN - 1 }, (_, i) => ({ name: `cvl_other_${i}`, args: {} })),
    ];
    const merged = mergeReadings(withRecall, []);
    expect(merged.filter((r) => r.name === 'cvl_recall')).toHaveLength(1);
    // And the router's own arguments win — the turn asked for three, not eight.
    expect(merged.find((r) => r.name === 'cvl_recall')?.args).toEqual({ limit: 3 });
  });
});
