// CVL-403 (owner 2026-10-21, platform-wide): which form events Traffic's "Forms" counts.
//
// The registry (form_purposes, 0327 + 0351) names each form a site has; an event finds its form by the
// tag's fingerprint (properties.form_sig): the form's first (tag_sig) or the same form under other button
// words, another language (also_sigs; packages/db/src/page-types/tag-forms.ts formShapeSig). Only a form named Contact, Lead or Sign-up (Confirmed or
// Estimated) is a form; its form_start / form_submit / form_abandon count as Started / Sent / Left unsent.
// Everything else never does: a search box, filters, a picker, a newsletter, a log-in, a form nobody has
// named yet, an event with no fingerprint. Read at report time: an owner's correction or a better name
// changes every past count of that form, with no backfill. $1 is the workspace.

export const FORM_EVENT_KEYS_SQL = `('form_start', 'form_submit', 'form_abandon')`;

/** The fingerprints of this site's forms that count as forms. */
export const COUNTED_FORM_SIGS = `(select unnest(array_append(fp.also_sigs, fp.tag_sig)) from form_purposes fp where fp.workspace_id = $1 and fp.tag_sig is not null
    and fp.status in ('confirmed', 'estimated') and fp.purpose in ('contact', 'lead', 'signup'))`;

/**
 * True for an events_v2 row (alias `e`) that is a form event NOT counted as a form. Never NULL (QA-095): `x in (…)`
 * is NULL for a missing sig, so the coalesce makes "no fingerprint" a plain true — not counted.
 */
export const notAFormEvent = (e) => `(${e}.event_key in ${FORM_EVENT_KEYS_SQL} and not coalesce(${e}.properties->>'form_sig' in ${COUNTED_FORM_SIGS}, false))`;

/** True when the form row `fp` holds the fingerprint `sig`: its first, or the same form under other button words. */
export const formHoldsSig = (fp, sig) => `(${fp}.tag_sig = ${sig} or ${sig} = any(${fp}.also_sigs))`;
