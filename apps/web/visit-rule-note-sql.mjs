// CVL-523: did this site have visits the software-graphics rule takes out (src/dashboard/internals/visitRuleNote.js)?
// A page view whose tag mask is SwiftShader alone (16) or with no plugins (48): the two masks that scored under
// LIKELY_BOT_SCORE before the rule and reach it now (packages/db/src/bot-signals.ts). Any other mask was already a likely
// bot, or still is not one. Eight days from the day, on the (workspace_id, event_key, received_at) index: `exists` stops at
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
// gets no note; such visits are then too rare to step its visits down. $1 workspace, $2 the day.
export const NOTE_SCAN = 10_000;
export const VISIT_RULE_NOTE_SQL = `select json_build_object('affected', exists (
  select 1 from (
    select e.properties->>'_bsm' as m from events_v2 e
     where e.workspace_id = $1 and e.event_key = 'pageview' and not e.is_internal
       and e.received_at >= $2::date and e.received_at < $2::date + 8
     order by e.received_at limit ${NOTE_SCAN}) p
   where p.m in ('16', '48'))) as blob`;

/** The masks the rule turned into likely bots, as VISIT_RULE_NOTE_SQL names them. */
export const RULE_MASKS = [16, 48];

/** How long an answer is kept: an hour, but a day once it cannot change: a "yes" never turns back, and nothing changes
 *  after the eight days. */
export const noteTtl = (row, day, now = Date.now()) =>
  row?.blob?.affected === true || now >= Date.parse(`${day}T00:00:00Z`) + 8 * 86_400_000 ? 86_400_000 : 3_600_000;
