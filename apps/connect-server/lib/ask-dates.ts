/**
 * R1 — THE ONE PLACE A STORED DATE BECOMES SOMETHING A PERSON WOULD SAY.
 *
 * `2026-08-27T16:46:09Z` is a fact about a row. "27 Aug, 20:46" is the same
 * fact in the owner's own words, in the owner's own day. This runs on the
 * SERVER, where the row becomes a citation, so readings, prose and anything
 * Ask notes all receive the same wording — and so no second formatter has to
 * exist in the browser and drift from this one.
 *
 * IT RE-WORDS, IT NEVER DERIVES. There is no arithmetic on dates here: no
 * "3 days ago", no comparison of two instants, no rounding of a duration. The
 * instant is the payload's own and only its spelling changes, which is what
 * keeps a citation a citation.
 *
 * THE ZONE COMES FROM THE BROWSER AND IS CHECKED HERE. An invalid or absent
 * zone renders in UTC and SAYS "UTC", because a time shown in the wrong zone
 * with no label is worse than a time in a zone the reader can see.
 */

/** Months as an owner writes them, so no locale can turn "Aug" into "août" or
 *  "08" on a server whose ICU data differs from another's. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A zone we can actually render in, or null.
 *
 * Asked of `Intl` rather than matched against a list: the list would be this
 * process's guess and `Intl` is what will do the rendering, so anything it
 * refuses is a zone we cannot honour whatever a table says. A rejected zone is
 * null, and null means UTC with the label on.
 */
export function ownerTimeZone(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 64) return null;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value.trim() });
    return value.trim();
  } catch {
    return null;
  }
}

interface Wall {
  year: number;
  month: number;
  day: number;
  hour: string;
  minute: string;
}

/** The clock and calendar as they read in `zone` at `instant`. */
function wallClock(instant: Date, zone: string): Wall {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(instant);
  const find = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    year: Number(find('year')),
    month: Number(find('month')),
    day: Number(find('day')),
    // `hour12: false` renders midnight as "24" in some ICU builds. An owner
    // reads midnight as 00:00, and "24:00" on the previous day is a different
    // sentence about the same instant.
    hour: find('hour') === '24' ? '00' : find('hour'),
    minute: find('minute'),
  };
}

/**
 * One stored date or timestamp, in the owner's words.
 *
 * `value` is what the row held. `zone` is the validated owner zone, or null for
 * UTC-with-the-label. `now` is what "the current year" means, injected so the
 * rule can be asserted rather than depending on the day the suite runs.
 *
 * A DATE WITH NO TIME IS NOT SHIFTED BY THE ZONE. A calendar day is not an
 * instant: rendering `2026-08-27` through Los Angeles would make it the 26th,
 * which is the reading being wrong rather than translated.
 *
 * ANYTHING IT CANNOT READ COMES BACK UNTOUCHED. A value this does not
 * understand is still the row's own value, and passing it through is honest
 * where inventing a date would not be.
 */
export function ownerDate(value: string, zone: string | null, now: Date = new Date()): string {
  if (typeof value !== 'string' || value.trim() === '') return value;
  const trimmed = value.trim();
  const rendering = zone ?? 'UTC';

  if (DATE_ONLY.test(trimmed)) {
    const [year, month, day] = trimmed.split('-').map(Number) as [number, number, number];
    const label = `${day} ${MONTHS[month - 1] ?? trimmed}`;
    return year === wallClock(now, rendering).year ? label : `${label} ${year}`;
  }

  const instant = new Date(trimmed);
  if (Number.isNaN(instant.getTime())) return value;

  const at = wallClock(instant, rendering);
  const today = wallClock(now, rendering);
  const date = `${at.day} ${MONTHS[at.month - 1] ?? ''}${at.year === today.year ? '' : ` ${at.year}`}`;
  // The label follows the TIME, because it is the time that is in a zone. A
  // date with no time carries no label at all — see above.
  return `${date}, ${at.hour}:${at.minute}${zone ? '' : ' UTC'}`;
}
