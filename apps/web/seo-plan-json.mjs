// CVL-496: reading the model's plan reply, and saying why a plan write failed (seo-flow-briefs.mjs).

/** A reply that held no plan the reader can show. Its message never quotes the reply. */
export class PlanShapeError extends Error {}

/** A plan the reader can show: a title, and at least one outline heading. Anything less is not written. */
export const isPlan = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && typeof v.title === 'string' && v.title.trim() !== ''
  && Array.isArray(v.outline) && v.outline.some((h) => typeof h === 'string' && h.trim() !== '');

/**
 * Each top-level `{…}` in `text`, in order, in one pass: braces inside JSON strings are not counted, and a quote
 * outside an object (prose) opens no string. A `}` with no `{` before it is ignored; an object never closed is not one.
 */
function* objectsIn(text) {
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') {
      if (depth > 0) inString = true;
    } else if (c === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (c === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0) yield text.slice(start, i + 1);
    }
  }
}

/**
 * CVL-496 (alerts CVA-74/75): the plan in the model's reply. The reply as it is, else the first top-level object in
 * it that is a plan (isPlan) — a reply that wraps it in prose, or says something first. Linear: the reply is parsed
 * once, then each top-level object once. Throws PlanShapeError when no plan is there (prose only, a reply cut short,
 * an object without a title or an outline).
 */
export function planJson(text) {
  for (const candidate of [text, ...objectsIn(text)]) {
    let v;
    try {
      v = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (isPlan(v)) return v;
  }
  throw new PlanShapeError('no plan in the reply');
}

/** Why a plan write failed, for the job log: our own errors as they are; a reply that held no plan, never its text. */
export const planFailure = (error) => (error instanceof PlanShapeError || error instanceof SyntaxError
  ? "the model's reply held no plan (a title and an outline)" : String(error?.message ?? error).slice(0, 160));

/**
 * CVL-506 (owner 2026-10-26): a plan that is not written is not charged. 0485 marks the build failed and gives back,
 * exactly, each spend its plan calls posted (linked by the call, once per spend). The vendor_calls rows stay: they are
 * what the vendor billed us. A refund that fails is logged, never thrown; the 5-minute sweep retries it.
 */
export async function refundPlan(q, b) {
  if (!b?.build_id) return;
  try {
    await q('select public.cvl_refund_failed_plan($1)', [b.build_id]);
  } catch (error) {
    console.error(`[briefs] plan refund failed for build ${b.build_id}: ${String(error?.message ?? error).slice(0, 160)}`);
  }
}
