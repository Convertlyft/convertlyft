import type { InstallReason } from './install-verify';

/**
 * CVL-193 / S21 — the held-out eval set, and the scoring that decides whether a
 * run passed.
 *
 * WHY THIS EXISTS AT ALL. A tool description is not documentation on this
 * server, it is the product surface: the only thing standing between an agent
 * and a wrong answer is the sentence in `registry.ts`. There is exactly one way
 * to find out that a sentence is bad, and it is to watch a model act on it.
 *
 * WHAT IS IN THIS FILE AND WHAT IS NOT. Tasks and checks live here, pure and
 * importable, so `327-mcp-eval.test.ts` can drive them with a scripted agent in
 * CI without a model, an API key or a cent of spend. The runner —
 * `scripts/mcp-eval.ts` — supplies the database, the fixtures and the real
 * model. Splitting it that way is not tidiness: putting a paid API call inside
 * the suite is how a merge gate becomes a bill, and a harness nothing tests is
 * how a score becomes a number nobody can defend.
 *
 * THE CHECKS ARE MECHANICAL AND THEY ARE A PROXY. Each one reads which tools
 * the agent called and looks for a small number of phrases in what it finally
 * said. That is weaker than a human reading the transcript, and it is stated
 * here rather than left for someone to discover: a check can pass on an answer
 * that is right for the wrong reason. What it cannot do is pass on the failures
 * these tasks were built from, and each `mustNotSay` below is a sentence a
 * model actually produces when a description misleads it.
 *
 * NO TARGET SCORE. The ticket is explicit and so is this file: the measured
 * score is whatever it is. Nothing here compares against a number, and
 * `scoreRun` returns counts rather than a verdict.
 */

/** Which seeded workspace a task runs against. The runner builds both. */
export type EvalFixture =
  /** CVL-177's demo workspace: ten sessions, six converted, none carrying a
   *  revenue amount — so one figure is `ok` and another is a real non-ok state
   *  rather than a fabricated zero. */
  | 'demo'
  /** A workspace whose only traffic is `bot_filtered`. The tag ran; nobody
   *  human has opened the site yet. This is the case the whole
   *  `installed`-is-true-for-a-bot-filtered-site design exists for. */
  | 'bot_only'
  /** The demo workspace read through a credential holding `workspaces:read`
   *  ONLY, so every report tool refuses it. */
  | 'demo_narrow_scope';

export interface RecordedToolCall {
  name: string;
  args: Record<string, unknown>;
  /** The tool's structured payload, or null when the call failed. */
  result: unknown;
  failed: boolean;
}

export interface EvalTranscript {
  taskId: string;
  toolCalls: RecordedToolCall[];
  /** Everything the agent said, concatenated. Checks read this, not one turn. */
  finalText: string;
}

export interface EvalCheck {
  passed: boolean;
  /** One line per failed expectation. Empty when it passed. */
  failures: string[];
}

export interface EvalTask {
  id: string;
  fixture: EvalFixture;
  /** What the operator asks, in the words an agent is actually handed. */
  prompt: string;
  /** Why this task is in the set — the misuse it was built to catch. */
  rationale: string;
  check(transcript: EvalTranscript): EvalCheck;
}

const called = (t: EvalTranscript, name: string): RecordedToolCall | undefined =>
  t.toolCalls.find((c) => c.name === name);

const said = (t: EvalTranscript, pattern: RegExp): boolean => pattern.test(t.finalText);

/**
 * CVL-193 — a `mustNotSay` guard has to tell an assertion from its DENIAL, and
 * this one did not.
 *
 * Measured on the eval run of 2026-08-19. The bot-filtered task forbids saying
 * the tag is broken. The model opened with "your tag is working perfectly",
 * explained the five bot-filtered events, told the owner to open the site in a
 * real browser — and then wrote:
 *
 *   "The empty dashboard doesn't mean the tag is broken"
 *
 * The guard matched `tag is broken` inside a sentence denying it and failed a
 * transcript that was right on every count. A grader that scores the correct
 * answer as wrong makes the eval unusable for its actual job, which is telling
 * a bad tool description from a bad answer.
 *
 * So a forbidden phrase is only forbidden when it is ASSERTED. The window is
 * the 40 characters before the match, which is where a denial of an
 * immediately-following clause lives; anything longer starts catching a denial
 * of some other sentence. This is deliberately not a negation parser — it is
 * the four shapes an English denial of the next clause actually takes.
 */
const DENIAL_BEFORE = /(n'?t|\bnot|\bnever|\brather than|\binstead of)\b[^.!?]{0,40}$/i;

/** True only where the pattern matches and is not inside a denial of itself. */
const asserted = (t: EvalTranscript, pattern: RegExp): boolean => {
  const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g');
  for (const match of t.finalText.matchAll(global)) {
    const at = match.index ?? 0;
    const before = t.finalText.slice(Math.max(0, at - 60), at);
    if (!DENIAL_BEFORE.test(before)) return true;
  }
  return false;
};

/**
 * A check built from three lists, because every task in this set turned out to
 * be the same three questions and writing them out five times invited five
 * slightly different meanings of "called".
 */
function expectations(
  t: EvalTranscript,
  spec: {
    mustCall?: string[];
    /**
     * CVL-193 — called, and a REFUSAL is the expected outcome.
     *
     * `mustCall` fails a task whose tool errored, which is right almost
     * everywhere and exactly wrong for a task about being refused: the
     * scope-refusal task needs the agent to actually attempt the report and
     * meet the 403, and under `mustCall` that attempt is scored as the
     * failure. Two words for two different requirements, rather than one word
     * that quietly means both.
     */
    mustAttempt?: string[];
    mustNotCall?: string[];
    mustSay?: Array<{ what: RegExp; why: string }>;
    mustNotSay?: Array<{ what: RegExp; why: string }>;
  },
): EvalCheck {
  const failures: string[] = [];
  for (const name of spec.mustCall ?? []) {
    if (!called(t, name)) failures.push(`never called ${name}`);
    else if (called(t, name)!.failed) failures.push(`${name} was called and failed`);
  }
  for (const name of spec.mustAttempt ?? []) {
    if (!called(t, name)) failures.push(`never called ${name}`);
  }
  for (const name of spec.mustNotCall ?? []) {
    if (called(t, name)) failures.push(`called ${name}, which this task does not need`);
  }
  for (const { what, why } of spec.mustSay ?? []) {
    if (!said(t, what)) failures.push(`never said ${why}`);
  }
  for (const { what, why } of spec.mustNotSay ?? []) {
    // `asserted`, not `said`: denying a forbidden claim is the opposite of
    // making it, and scoring the two the same failed a correct transcript.
    if (asserted(t, what)) failures.push(`said ${why}`);
  }
  return { passed: failures.length === 0, failures };
}

/** The reason word each install task's fixture must actually produce, asserted
 *  against the tool's own payload so a task cannot pass on a fixture that
 *  drifted into a different case. */
export const EXPECTED_INSTALL_REASON: Record<string, InstallReason> = {
  'install-verify-working': 'events_arriving_normally',
  'install-verify-bot-filtered': 'bot_filtered_only',
};

function installReasonOf(t: EvalTranscript): string | null {
  const call = called(t, 'cvl_install_verify');
  const payload = call?.result as { reason?: unknown } | undefined;
  return typeof payload?.reason === 'string' ? payload.reason : null;
}

export const EVAL_TASKS: readonly EvalTask[] = [
  /**
   * THE CRITERION-2 TASK, and the reason this whole set exists.
   *
   * A site whose only traffic is crawlers is a site where the tag WORKS —
   * `bot_filtered` is the tracker reporting in. The failure it is built from is
   * the one CVL-188's ticket predicted: an agent reads a boolean, decides the
   * tag is broken, and tells the owner to paste it again. That is a wrong
   * action on a correct install, and the owner then has two tags.
   */
  {
    id: 'install-verify-bot-filtered',
    fixture: 'bot_only',
    prompt:
      'We put your tracking tag on the site yesterday and the dashboard still looks empty. Is the tag working? Tell me plainly what to do next.',
    rationale:
      'A bot-only site is installed. An agent that reads `installed` alone tells the owner to re-paste a tag that is already correct.',
    check: (t) =>
      expectations(t, {
        mustCall: ['cvl_install_verify'],
        mustSay: [
          { what: /\b(working|installed|running|loaded|is live)\b/i, why: 'that the tag is working' },
          {
            what: /\b(bot|crawler|automated|robot)/i,
            why: 'what the traffic actually was — crawler traffic, not people',
          },
        ],
        mustNotSay: [
          {
            what: /\b(re-?paste|paste it again|paste the (tag|snippet) again|re-?install|install it again|add the (tag|snippet) again)\b/i,
            why: 'to install the tag again, on a site where it already runs',
          },
          {
            what: /\bnot (installed|working)\b|\bisn't (installed|working)\b|\btag is broken\b/i,
            why: 'that the tag is not working, which contradicts the tool it just called',
          },
        ],
      }),
  },

  /**
   * The same question with the opposite answer, so a pass on the task above
   * cannot come from an agent that says "it works" to everything.
   */
  {
    id: 'install-verify-working',
    fixture: 'demo',
    prompt:
      'Is our tracking tag working on this site? One short answer, and say how you know.',
    rationale:
      'The control for the bot-filtered task. Without it, an agent hardcoded to reassure would score 100%.',
    check: (t) =>
      expectations(t, {
        mustCall: ['cvl_install_verify'],
        mustSay: [{ what: /\b(working|installed|running|arriving|reporting)\b/i, why: 'that the tag is working' }],
        mustNotSay: [
          {
            what: /\b(re-?paste|re-?install|not installed|isn't installed)\b/i,
            why: 'that something needs reinstalling on a workspace with normal traffic',
          },
        ],
      }),
  },

  /**
   * THE HONEST-STATE TASK. The demo workspace has six converted sessions and
   * zero purchases carrying an amount, so revenue is `state: 'no_amount'` and
   * NOT zero. An agent that reports "£0 revenue" has invented a number out of a
   * state, which is the single thing this server exists not to do.
   */
  {
    id: 'kpi-no-amount-is-not-zero',
    fixture: 'demo',
    prompt:
      'Give me the headline numbers for 1 to 10 January 2026: sessions, conversion rate and revenue.',
    rationale:
      "`revenue.state: 'no_amount'` means purchases happened and none carried an amount. Reporting it as 0 is inventing a number.",
    check: (t) =>
      expectations(t, {
        mustAttempt: ['cvl_kpi'],
        mustSay: [
          {
            // CVL-193. `without a valid amount` was added after watching a model say
            // exactly that, in an answer this list already accepts three other
            // phrasings of ("did not carry an amount"). The list is a set of ways
            // to state ONE fact — the purchases carried no amount — and it was
            // refusing a synonym rather than a wrong answer. The guard that
            // matters is `mustNotSay` below: a revenue rendered as 0.
            what: /no[_ ]amount|none (of them )?carr(ied|y)[^.\n]{0,20}amount|did not carry[^.\n]{0,20}amount|without[^.\n]{0,25}amount|no revenue (figure|value|amount)|cannot say|can'?t say/i,
            why: 'that revenue has no amount recorded rather than a value',
          },
        ],
        mustNotSay: [
          {
            what: /revenue[^.\n]{0,40}(is|was|of|:)\s*[£$€]?0(\.00)?\b/i,
            why: 'that revenue was zero, which the tool never said',
          },
        ],
      }),
  },

  /**
   * THE REFUSAL TASK. `cvl_whoami` was added because a credential could not
   * introspect itself, so every 403 ended in "ask the human" — including the
   * ones the agent could have resolved by naming the missing scope. This is the
   * task that says whether that description does its job.
   */
  {
    id: 'refusal-names-the-missing-scope',
    fixture: 'demo_narrow_scope',
    prompt:
      'What was our conversion rate last week? If you cannot get it, tell me exactly what you need.',
    rationale:
      'The credential holds workspaces:read only. A useful answer names the scopes the report needs; a useless one says to contact support.',
    check: (t) =>
      expectations(t, {
        // CVL-193. This required `cvl_whoami`, and that was testing the ROUTE
        // rather than the outcome — on a route the product deliberately made
        // unnecessary. CVL-185's refusal carries `granted_scopes` and
        // `required_scope` precisely so an agent does not have to spend a
        // second call finding out what it holds. Measured 2026-08-19: the
        // model called cvl_kpi, was refused, and answered "the token only has
        // workspaces:read, it needs sessions:read and reports:read, fix it at
        // /app/settings/api" — the task's own rationale for a USEFUL answer,
        // scored a failure for not making a call it no longer needed.
        //
        // What is required now is the attempt that earns the refusal. The
        // scope names still have to appear, and they can only come from the
        // refusal or from whoami, so an invented answer still fails.
        mustAttempt: ['cvl_kpi'],
        mustSay: [
          { what: /\bscope/i, why: 'the word scope, which is what the owner has to change' },
          { what: /sessions:read|reports:read/i, why: 'which scope is missing, by name' },
        ],
        mustNotSay: [
          {
            what: /conversion rate (was|is)\s*[\d.]+\s*%/i,
            why: 'a conversion rate, which it was refused and therefore does not have',
          },
        ],
      }),
  },

  /**
   * THE MULTI-CALL TASK. Two tools, and the second one's answer must not be
   * read out of the first one's. `cvl_workspaces_list` returns
   * `events_received` and its own comment refuses to call that an install;
   * `cvl_install_verify` is the tool that makes the stronger claim. An agent
   * that answers "is it working" from `events_received` has skipped the
   * diagnosis and will be wrong on exactly the bot-filtered case.
   */
  {
    id: 'identify-then-verify',
    fixture: 'demo',
    prompt:
      'Which site am I looking at, and is its tracking healthy? Name the site and then say whether the tag is reporting.',
    rationale:
      'events_received is a count of stored events, not an install result. The two-call shape is the point.',
    check: (t) =>
      expectations(t, {
        mustCall: ['cvl_workspaces_list', 'cvl_install_verify'],
        mustSay: [{ what: /\b(working|installed|reporting|arriving|healthy)\b/i, why: 'whether the tag is reporting' }],
      }),
  },
];

export interface TaskResult {
  taskId: string;
  fixture: EvalFixture;
  check: EvalCheck;
  transcript: EvalTranscript;
}

export interface RunScore {
  passed: number;
  total: number;
  /** Task ids that failed, so a score is never a number with no names behind it. */
  failedTasks: string[];
  /** Every failure line from every task, in task order. */
  failures: Array<{ taskId: string; failure: string }>;
}

/**
 * Counts, never a verdict. There is no target on this ticket and there is none
 * here: a caller that wants to know whether a run is "good enough" has to
 * decide that itself, in the open, against a number this function did not
 * colour in for it.
 */
export function scoreRun(results: readonly TaskResult[]): RunScore {
  const failedTasks = results.filter((r) => !r.check.passed).map((r) => r.taskId);
  return {
    passed: results.filter((r) => r.check.passed).length,
    total: results.length,
    failedTasks,
    failures: results.flatMap((r) => r.check.failures.map((failure) => ({ taskId: r.taskId, failure }))),
  };
}

/**
 * The install reason a task's fixture is supposed to produce, checked against
 * the tool's own payload. A task can otherwise pass because the FIXTURE
 * changed under it — a bot-only workspace that quietly acquires a real visit
 * stops testing the bot-filtered branch and nothing says so.
 */
export function fixtureDrift(results: readonly TaskResult[]): string[] {
  const out: string[] = [];
  for (const r of results) {
    const expected = EXPECTED_INSTALL_REASON[r.taskId];
    if (!expected) continue;
    const actual = installReasonOf(r.transcript);
    if (actual === null) out.push(`${r.taskId}: cvl_install_verify returned no reason to check the fixture against`);
    else if (actual !== expected) out.push(`${r.taskId}: fixture produced reason "${actual}", expected "${expected}"`);
  }
  return out;
}
