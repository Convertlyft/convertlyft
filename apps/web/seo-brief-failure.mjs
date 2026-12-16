// CVL-790 (2026-11-03, brief 2b08e681): a brief's suggestions failed three times and said only "The writer did not
// answer; it tries again by itself": the reason reached the server log and nothing else, and the retries were used.
// Every failed write now keeps its failure on the brief (suggestions.failure): a kind, when, which attempt, and the
// raw error clipped for the next diagnosis. The raw error stays server side: it can carry addresses, keys or a
// provider's own words, so a reader gets the kind and a fixed sentence for it, and how many automatic retries are left.
import { PlanShapeError } from './seo-plan-json.mjs';

/** Owner 2026-10-19: a failed suggestions pass is retried by the sweep this many times, then waits for a press. */
export const SUGGESTION_RETRIES = 2;

/** The one sentence a reader is shown for each kind. Never the error itself. */
export const FAILURE_REASON = Object.freeze({
  off_target: 'Not written: the top results for this search are not pages like this site’s, so no page was suggested.',
  off_page: 'Not written: this search is about something the page it points to is not, so no change to that page was suggested.', // CVL-992
  no_model_key: 'Not written: the writing step is not set up where this brief was moved.',
  model_timeout: 'Not written: the writing model did not answer in time.',
  model_error: 'Not written: the writing model answered with an error.',
  no_plan: 'Not written: the writing model’s reply held no plan (a title and an outline).',
  writer_error: 'Not written: the writing step failed.',
});

/** The kind of a thrown write: the model call tags its own (modelKind); a reply with no plan; anything else. */
export const kindOf = (error) => error?.modelKind
  ?? (error instanceof PlanShapeError || error instanceof SyntaxError ? 'no_plan' : 'writer_error');

/**
 * The error as kept: no secret at rest (Orch 2026-11-05). A provider key (sk-…) and a bearer token become [redacted]
 * and an address loses its query string and fragment, BEFORE the clip, so a key the clip would cut in half is never kept either.
 */
export const redact = (text) => String(text)
  .replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]').replace(/Bearer\s+\S+/gi, '[redacted]')
  .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi, '$1')
  .slice(0, 160);

/** The failure kept on the brief. `detail` is the error, redacted and clipped: server side only (publicFailure drops it). */
export function failureOf(kind, b, now, error = null) {
  const attempt = (Number(b?.suggestions?.retries) || 0) + 1;
  return { kind, at: now.toISOString(), attempt, ...(error ? { detail: redact(error?.message ?? error) } : {}) };
}

/** Stored suggestions as a reader gets them: everything but the failure. */
export function withoutFailure(suggestions) {
  if (!suggestions || typeof suggestions !== 'object') return suggestions ?? null;
  const { failure: _failure, ...rest } = suggestions;
  return rest;
}

/**
 * What a reader may know about failed suggestions: the kind, its fixed sentence, when, and the automatic retries
 * left (none for an off-target brief or a free rebuild: the sweep retries neither). A brief failed before failures
 * were kept gets the same shape from what the row still says. Null unless the suggestions failed.
 */
export function publicFailure(suggestions, suggestionsStatus, relevance = null, freeBuild = false) {
  if (suggestionsStatus !== 'failed') return null;
  const f = suggestions?.failure ?? null;
  const kind = FAILURE_REASON[f?.kind] ? f.kind : relevance?.offTarget === true ? 'off_target' : 'writer_error';
  const retriesLeft = kind === 'off_target' || kind === 'off_page' || freeBuild ? 0 : Math.max(0, SUGGESTION_RETRIES - (Number(suggestions?.retries) || 0));
  return { kind, reason: FAILURE_REASON[kind], at: f?.at ?? null, retriesLeft };
}
