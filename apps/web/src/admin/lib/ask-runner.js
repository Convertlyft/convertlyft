// CVL-652 (Ask S8): the page logic of the Ask tab's turn runner block. The server sends per (UTC day, lane) rows
// read by 0551's admin readers (cost and tokens only from vendor_calls); these helpers add them up for the page and
// never invent a figure: a rate with nothing to divide by is null, shown as "none yet", never 0%.

const sum = (rows, pick) => rows.reduce((n, r) => n + (pick(r) ?? 0), 0);
const rate = (part, whole) => (whole > 0 ? part / whole : null);
const money = (n) => Math.round(n * 1e6) / 1e6;

/** One row per lane across the window: turns, outcomes and their rates, calls, tokens, cost and cost per answer. */
export function laneSummary(byDay = []) {
  const lanes = [...new Set(byDay.map((r) => r.lane))].sort();
  return lanes.map((lane) => {
    const rows = byDay.filter((r) => r.lane === lane);
    const turns = sum(rows, (r) => r.turns);
    const done = sum(rows, (r) => r.done);
    const costUsd = money(sum(rows, (r) => r.cost.vendorUsd + r.cost.estimatedUsd));
    return {
      lane,
      turns,
      done,
      failed: sum(rows, (r) => r.failed),
      emptyRate: rate(sum(rows, (r) => r.endedEmpty), turns),
      failedRate: rate(sum(rows, (r) => r.failed), turns),
      steppedUpRate: rate(sum(rows, (r) => r.steppedUp), turns),
      calls: sum(rows, (r) => r.calls),
      tokens: { input: sum(rows, (r) => r.tokens.input), output: sum(rows, (r) => r.tokens.output), cachedInput: sum(rows, (r) => r.tokens.cachedInput) },
      costUsd,
      unpriced: sum(rows, (r) => r.cost.unpriced),
      // Per answer = per turn that ended done; a call with no cost reported is counted apart (unpriced), never as $0.
      costPerAnswerUsd: done > 0 ? money(costUsd / done) : null,
    };
  });
}

/** One row per UTC day across lanes: turns and cost, the figures the daily reconciliation checks. */
export function dayTotals(byDay = []) {
  const days = [...new Set(byDay.map((r) => r.day))].sort();
  return days.map((day) => {
    const rows = byDay.filter((r) => r.day === day);
    return { day, turns: sum(rows, (r) => r.turns), costUsd: money(sum(rows, (r) => r.cost.vendorUsd + r.cost.estimatedUsd)) };
  });
}

/** CVL-664 AC4: a turn's presses beside its cost, "2 / 1" (Helpful / Not helpful), or "none yet" when nobody pressed. */
export function feedbackLine(r) {
  return r.helpful || r.notHelpful ? `${r.helpful} / ${r.notHelpful}` : 'none yet';
}

/** A rate for the page: "12.5%", or "none yet" when there was nothing to divide by. */
export function pct(r) {
  return r === null || r === undefined ? 'none yet' : `${Math.round(r * 1000) / 10}%`;
}

/** A time for the page: "3.4 s", "820 ms", or "not finished yet". */
export function ms(n) {
  if (n === null || n === undefined) return 'not finished yet';
  return n >= 1000 ? `${Math.round(n / 100) / 10} s` : `${n} ms`;
}

/** The reconciliation line (R3-31): every day matched, or the days that did not. */
export function reconcileNote(reconcile) {
  if (!reconcile || reconcile.byDay.length === 0) return { tone: 'default', text: 'No runner turn in this window.' };
  if (reconcile.mismatched.length === 0) return { tone: 'success', text: 'OpenRouter cost in vendor_calls matches the cost each step recorded, every day.' };
  return { tone: 'error', text: `OpenRouter cost and the steps' own cost differ on ${reconcile.mismatched.join(', ')}: a call metered without its trail, or a trail without its meter.` };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A turn id typed into One answer: the uuid, trimmed and lower-cased, or null (nothing is fetched). */
export function turnId(raw) {
  const s = String(raw ?? '').trim();
  return UUID.test(s) ? s.toLowerCase() : null;
}

/** One step of a trail, as the One answer list shows it (the full output stays one click away, as stored). */
export function stepLine(step) {
  const out = step.output ?? {};
  const tokens = out.tokens ?? {};
  const started = step.started_at ? Date.parse(step.started_at) : NaN;
  const finished = step.finished_at ? Date.parse(step.finished_at) : NaN;
  return {
    stepNo: step.step_no,
    kind: step.kind,
    outcome: step.outcome ?? step.status,
    lane: out.lane ?? null,
    model: out.served_model ?? out.model ?? null,
    backup: out.backup === true,
    label: step.visible?.label ?? null,
    tokens: typeof tokens.input === 'number' || typeof tokens.output === 'number' ? `${tokens.input ?? 0} in / ${tokens.output ?? 0} out` : null,
    costUsd: typeof out.cost_usd === 'number' ? out.cost_usd : null,
    ms: Number.isFinite(started) && Number.isFinite(finished) ? finished - started : null,
  };
}
