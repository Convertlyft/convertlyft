// CVL-562 — WHAT A CLICK HIT, NAMED EVEN WHEN IT HAS NO TEXT (owner, 2026-10-28).
//
// `el` is the clicked element as the tracker stored it (events_v2.properties->'elements'->0: tag, text, id, name,
// classes, input_type, href, …). Rooms used to name it from `text` alone, so a box or a picture read "something".
// The name, in order: the element's own words (`text`; the tracker already folds aria-label, a static value and
// title into it) → a form field's kind with its name attribute ("the url box") → its id ("the section #hero") → its
// kind ("a section"). Only what the tracker sends (packages/tracker/src/tracker.ts serialize: tag, id, classes,
// name, nth, href, input_type, text); a box's VALUE is never read: what a person typed is theirs.
// CVL-730: the ONE source for both doors. The rooms import it through apps/web/element-name-sql.mjs; the MCP's click
// tools through packages/db/src/behavior.ts targetLabel (elementMarkupNameSql), so a no-text box reads "the url box" on both.
// Row expressions only: they change a label, never which rows a read counts. Plain .mjs (raw node), so the words are
// mirrored from owner-words.ts CLICK_NAMES; apps/web/tests/click-names-cvl562.test.ts holds the two together.

export const CLICK_NAME_WORDS = {
  named: 'the {name} {kind}',
  unnamed: 'a {kind} with no name',
  withId: 'the {thing} #{id}',
  kinds: { box: 'box', list: 'list', tick: 'tick box', button: 'button' },
  things: { link: 'link', button: 'button', picture: 'picture', icon: 'icon', video: 'video', text: 'text', section: 'section' },
  bare: { link: 'a link', button: 'a button', picture: 'a picture', icon: 'an icon', video: 'a video', text: 'some text', section: 'a section' },
};

const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
/** A template's {slots} filled with SQL expressions: 'the {name} box' → ('the ' || (x) || ' box'). */
const fill = (tpl, slots) => `(${tpl.split(/(\{\w+\})/).filter(Boolean)
  .map((p) => (/^\{\w+\}$/.test(p) ? `(${slots[p.slice(1, -1)]})` : lit(p))).join(' || ')})`;
/** A string field with its whitespace folded, or null when empty. */
const words = (el, key) => `nullif(btrim(regexp_replace(${el}->>'${key}', '\\s+', ' ', 'g')), '')`;
const FIELD_TAGS = "('input', 'select', 'textarea')";
/** One kind per tag, as frictionPage.js elementWord groups them. */
const kindOf = (el, map) => `case ${el}->>'tag' when 'a' then ${lit(map.link)} when 'button' then ${lit(map.button)}
    when 'img' then ${lit(map.picture)} when 'picture' then ${lit(map.picture)} when 'svg' then ${lit(map.icon)}
    when 'video' then ${lit(map.video)} else case when ${el}->>'tag' ~ '^(p|h[1-6]|span)$' then ${lit(map.text)} else ${lit(map.section)} end end`;

/** The element's own words: its text, whitespace folded. Null when it has none: the caller quotes these and only these. */
export function elementTextSql(el) {
  return `(case when jsonb_typeof(${el}) = 'object' then ${words(el, 'text')} end)`;
}

/** A form field ("the url box", "a box with no name") or an element with an id ("the section #hero"), named from its
 *  markup; null for anything else and with no element. The middle of elementNameSql, shared with the MCP (CVL-730). */
export function elementMarkupNameSql(el) {
  const w = CLICK_NAME_WORDS;
  const label = `left(nullif(btrim(regexp_replace(${el}->>'name', '[^[:alnum:]]+', ' ', 'g')), ''), 40)`;
  const kind = `case when ${el}->>'tag' = 'select' then ${lit(w.kinds.list)}
    when ${el}->>'input_type' in ('checkbox', 'radio') then ${lit(w.kinds.tick)}
    when ${el}->>'input_type' in ('submit', 'button', 'reset', 'image') then ${lit(w.kinds.button)} else ${lit(w.kinds.box)} end`;
  return `(case when jsonb_typeof(${el}) = 'object' then coalesce(
    case when ${el}->>'tag' in ${FIELD_TAGS} then coalesce(${fill(w.named, { name: label, kind })}, ${fill(w.unnamed, { kind })}) end,
    case when nullif(${el}->>'id', '') is not null then ${fill(w.withId, { thing: kindOf(el, w.things), id: `${el}->>'id'` })} end) end)`;
}

/** What the person clicked, in words: its own words, else a description built from its markup. Null with no element. */
export function elementNameSql(el) {
  return `(case when jsonb_typeof(${el}) = 'object' then coalesce(${elementTextSql(el)}, ${elementMarkupNameSql(el)}, ${kindOf(el, CLICK_NAME_WORDS.bare)}) end)`;
}
