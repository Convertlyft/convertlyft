import type { PgDriver } from './driver';

/**
 * CVL-141 / S1 (widened by CVL-305) — one-off targeted redaction of stored raw
 * contact hrefs in events_v2.
 *
 * The pre-fix tracker's masking regex was `^`-anchored on the raw href
 * attribute, so a whitespace-prefixed ` tel:+…` link (which browsers honor)
 * leaked the raw number into stored `properties->elements` chains — a
 * violation of TRACKING.md invariant 4 at rest.
 *
 * CVL-305: the same masking rule named five contact methods and covered three.
 * WhatsApp and Messenger are `https:`, so `scrubUrl` stripped their query and
 * kept their path — and `wa.me/<number>` puts the number in the path.
 *
 * Scope is exactly the PRD's: href values inside properties->elements whose
 * scheme is tel/mailto/sms with anything after the colon, plus the two https
 * contact hosts with anything after the host. Mask-in-place to the destination
 * without the identifier; no other field is touched; already-masked values
 * (bare `tel:`, bare `https://wa.me`) never match, so the run is idempotent.
 * This is remediation of leaked PII, not analytical reprocessing.
 */

/** Matches a leaked (unmasked) contact href: optional whitespace, scheme, and
 *  at least one character after the colon. Bare `tel:` (masked) never matches. */
const SCHEME_LEAK = '^\\s*(tel|mailto|sms):.';

/** CVL-305 — the other two of the five contact methods. WhatsApp and Messenger
 *  are `https:`, so they carry the identifier in the PATH and `SCHEME_LEAK`
 *  cannot see them. Anchored on the whole host, never a substring: `wa.me` and
 *  `m.me` are substrings of any number of hostile hosts, and
 *  `notwa.me.evil.test` is not WhatsApp. A trailing `/` or `?` is required, so
 *  an already-masked `https://wa.me` is not a match and the run is idempotent. */
const HOST_LEAK = '^\\s*https?://(wa\\.me|api\\.whatsapp\\.com|m\\.me)[/?]';

const LEAK_PATTERN = `(${SCHEME_LEAK}|${HOST_LEAK})`;

/** The masked form of a leaked value: the bare scheme for tel/mailto/sms, the
 *  bare origin for the two https hosts — in both cases the destination with the
 *  identifier removed. */
const maskOf = (v: string) => `CASE WHEN ${v} ~* '${HOST_LEAK}'
             THEN lower(regexp_replace(btrim(${v}, E' \\t\\r\\n'), '^(https?)://([^/?#]+).*$', '\\1://\\2'))
             ELSE lower(split_part(btrim(${v}, E' \\t\\r\\n'), ':', 1)) || ':'
           END`;

const ELEMENT_CANDIDATES = `
  jsonb_typeof(properties->'elements') = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(properties->'elements') el
    WHERE el->>'href' ~* '${LEAK_PATTERN}'
  )`;

/** Pre-fix form rows: scrubUrl passed contact form actions through intact, so
 *  form_start/form_submit/form_abandon may hold a raw address. */
const FORM_ACTION_CANDIDATES = `properties->>'form_action' ~* '${LEAK_PATTERN}'`;

const CANDIDATES = `((${ELEMENT_CANDIDATES}) OR (${FORM_ACTION_CANDIDATES}))`;

export async function redactContactHrefs(
  db: PgDriver,
  opts: { apply: boolean },
): Promise<{ affected: number }> {
  if (!opts.apply) {
    const rows = await db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM events_v2 WHERE ${CANDIDATES}`,
    );
    return { affected: rows[0]?.n ?? 0 };
  }
  const rows = await db.query<{ n: number }>(
    `WITH redacted AS (
       UPDATE events_v2 e
       SET properties =
         CASE WHEN ${FORM_ACTION_CANDIDATES}
           THEN jsonb_set(e.properties, '{form_action}',
                  to_jsonb(${maskOf(`e.properties->>'form_action'`)}))
           ELSE e.properties
         END
         ||
         CASE WHEN jsonb_typeof(e.properties->'elements') = 'array'
           THEN jsonb_build_object('elements', (
             SELECT jsonb_agg(
                      CASE
                        WHEN el->>'href' ~* '${LEAK_PATTERN}'
                        THEN jsonb_set(el, '{href}',
                               to_jsonb(${maskOf(`el->>'href'`)}))
                        ELSE el
                      END
                      ORDER BY ord)
             FROM jsonb_array_elements(e.properties->'elements') WITH ORDINALITY t(el, ord)
           ))
           ELSE '{}'::jsonb
         END
       WHERE ${CANDIDATES}
       RETURNING 1
     )
     SELECT COUNT(*)::int AS n FROM redacted`,
  );
  return { affected: rows[0]?.n ?? 0 };
}
