// G3 (SPEED-SCALE-BUILD): the test builder's decisions as pure functions, so
// they are pinned without a DOM (apps/web/tests/swap-test-logic.test.ts). The
// screen in components/swaps/TestBuilder.jsx only draws.

export const MAX_VERSIONS = 3;
/** G5: the smallest improvement worth acting on, offered as plain choices. */
export const MIN_EFFECTS = [0.05, 0.1, 0.2];
export const STEPS = ['Choose the original', 'Make changes', 'Split and goal', 'Check and launch'];

/** Whole percentages, control first, summing to 100: 50/50, 34/33/33, 25×4. */
export function evenSplit(arms) {
  const n = Math.max(2, Math.trunc(arms));
  const base = Math.floor(100 / n);
  return Array.from({ length: n }, (_, i) => base + (i < 100 - base * n ? 1 : 0));
}

/** The slider sets the original's share; the new versions share the rest evenly. */
export function splitFromControl(controlPct, arms) {
  const n = Math.max(2, Math.trunc(arms));
  const c = Math.min(90, Math.max(10, Math.round(controlPct)));
  const left = 100 - c;
  const base = Math.floor(left / (n - 1));
  return [c, ...Array.from({ length: n - 1 }, (_, i) => base + (i < left - base * (n - 1) ? 1 : 0))];
}

/** "Version B", "Version C" — the original is the control. */
export const versionName = (i) => (i === 0 ? 'Original' : `Version ${String.fromCharCode(65 + i)}`);

/** A name from the answers, shown in the list. */
export function testName(element) {
  const words = (element?.text ?? '').trim();
  const short = words.length > 48 ? `${words.slice(0, 47)}…` : words;
  return short ? `Test: “${short}”` : 'New test';
}

/** What is still missing before the step can move on, or null. */
export function stepProblem(step, draft) {
  if (step === 0 && !draft.element) return 'Pick the part of the page to test.';
  if (step === 1) {
    const versions = draft.versions.map((v) => v.trim());
    if (versions.some((v) => v === '')) return 'Every version needs some words.';
    if (versions.some((v) => v === (draft.element?.text ?? '').trim())) return 'Each version needs to read differently from the original.';
  }
  if (step === 2 && !draft.goal) return 'Pick what counts as a result.';
  return null;
}

/** The POST body for a draft test. */
export function testBody(draft) {
  return {
    action: 'test_create',
    name: testName(draft.element),
    page_kind: 'exact',
    page_value: draft.path,
    element_selector: draft.element.selector,
    original: draft.element.text,
    goal_event_key: draft.goal,
    split: draft.split,
    variants: draft.versions.map((v) => v.trim()),
    min_effect: draft.minEffect,
  };
}

const n = (x) => Number(x).toLocaleString('en-GB');

/** G5: the verdict's label, with the colour its meaning carries (voice.md). */
export const VERDICTS = {
  ship: { label: 'Ship', tone: 'ok' },
  roll_back: { label: 'Roll back', tone: 'broken' },
  keep_running: { label: 'Keep running', tone: 'neutral' },
  look: { label: 'Needs a look', tone: 'warn' },
};

/**
 * The pre-flight, in words, from the server's own numbers. Every figure is one
 * the server counted or computed (testSetup in swap-routes.ts); the 20% is the
 * improvement it was sized for, and is said with the number.
 */
export function preflightCopy(p, goal) {
  if (!p) return null;
  const measured = `Measured over the last ${n(p.days_read)} days: ${n(p.visitors)} people on this page, ${n(p.converted)} of them then did “${goal}”.`;
  if (p.per_arm == null) return { text: `${measured} ${p.line}`, warn: true };
  const wait = p.days == null ? 'At current traffic it would not finish.' : `At current traffic that takes about ${n(p.days)} days.`;
  return {
    text: `To tell a ${Math.round(p.lift * 100)}% better result from chance, this test needs about ${n(p.per_arm)} people in each version. ${wait} ${measured}`,
    warn: p.days == null || p.days > 90,
  };
}
