/**
 * ASK'S AGENT SKILLS — domain expertise, loaded the way the Agent Skills
 * format loads it: metadata always, body on selection.
 *
 * The packs live in `skills/<name>/SKILL.md` at the repo root, in the
 * [removed when published: a note that named a real site or a private business detail]
 * `scripts/build-skills.mjs`. At run time this module gives the ROUTER the
 * one-line menu (name + when-to-use) and gives the NARRATION the full body of
 * whichever skills the router chose — progressive disclosure, so a greeting
 * pays for no expertise it does not use.
 *
 * A SKILL TEACHES METHOD, NEVER FIGURES. The packs are written under the
 * repo's voice law — no invented statistics, no benchmarks — and the citation
 * gate still holds regardless: skill or no skill, the model cannot type a
 * numeral. Expertise changes what it looks at and how it reasons, not what it
 * is allowed to claim.
 */
import { ASK_SKILLS } from './ask-skills.gen.ts';

export const SKILL_NAMES: readonly string[] = ASK_SKILLS.map((s) => s.name);

/** How many skills one turn may load. Depth over breadth: a question is about
 *  something, and four spines of expertise at once is noise, not knowledge. */
export const MAX_SKILLS_PER_TURN = 2;

/**
 * ONE PACK THE ROUTER CHOSE, and which of its appendices it wants with it.
 *
 * `'*'` means every reference the pack carries. It is NOT something the router
 * may ask for — it exists for the two lanes that load a fixed pack
 * deliberately (`ask-guide.ts`, `content-draft.ts`), whose behaviour T5.3 does
 * not change.
 */
export interface SkillPick {
  name: string;
  references: readonly string[] | '*';
}

/** The router's menu: one line per skill, name + when it applies, plus the
 *  names of the appendices it may ask for. Filenames only, never their text —
 *  which is the entire point of the format. */
export function skillMenu(): string {
  if (ASK_SKILLS.length === 0) return '';
  return ASK_SKILLS.map((s) => {
    const files = Object.keys(s.references);
    const refs = files.length > 0 ? ` [references: ${files.join(', ')}]` : '';
    return `${s.name}: ${s.description}${refs}`;
  }).join('\n');
}

/**
 * THE CHOSEN PACKS, validated against the compiled set and capped.
 *
 * MEASURED 2026-09-13 against `ask-skills.gen.ts` (`measured`: character counts;
 * the token figures are `modelled` at four characters per token and are
 * estimated), under that date's pack names — since renamed to the public
 * skill names (optimizing-conversions, reviewing-ux-ui,
 * improving-search-rankings, running-paid-ads). Four of the fifteen packs
 * carried an appendix:
 *
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 *
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * was appendix text inlined whether or not the question needed it.
 *
 * A name the packs do not carry is dropped here, not apologised for later, and
 * so is a filename the named pack does not hold: the model may ask for
 * `invented.md` and simply not get it.
 *
 * A BARE STRING IS STILL ACCEPTED AND ASKS FOR NO APPENDIX. That is the T5.3
 * default rather than a compatibility shim — the quiet path is the cheap one,
 * and an appendix now has to be asked for by name.
 */
export function resolveSkills(value: unknown): SkillPick[] {
  if (!Array.isArray(value)) return [];
  const out: SkillPick[] = [];
  for (const entry of value) {
    const name = typeof entry === 'string' ? entry : (entry as { name?: unknown })?.name;
    if (typeof name !== 'string' || !SKILL_NAMES.includes(name)) continue;
    if (out.some((p) => p.name === name)) continue;
    const pack = ASK_SKILLS.find((s) => s.name === name);
    const asked = typeof entry === 'string' ? [] : (entry as { references?: unknown })?.references;
    const references = Array.isArray(asked)
      ? asked.filter((f): f is string => typeof f === 'string' && Object.hasOwn(pack?.references ?? {}, f))
      : [];
    out.push({ name, references });
    if (out.length >= MAX_SKILLS_PER_TURN) break;
  }
  return out;
}

/** A routing phrase as a regex literal: its own characters only ("a/b test" keeps its slash). */
const escapePhrase = (phrase: string): string => phrase.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * Routing phrases as whole-phrase patterns, built once (review of #2372): a phrase matches only between word edges
 * (a non-alphanumeric character or either end), never inside a longer word, so "roas" is not in "roastery" and
 * "is the tag" is not in "is the tagline". A slash or hyphen INSIDE a phrase ("a/b test", "sign-ups") still matches.
 * A phrase may end in an optional "s" or "es" (review of #2372 delta): "heatmap" still finds "heatmaps", nothing wider.
 */
const ROUTED: ReadonlyMap<string, readonly RegExp[]> = new Map(ASK_SKILLS.map((skill) => [
  skill.name,
  skill.routing.filter((phrase) => phrase !== '').map((phrase) => new RegExp(`(?:^|[^a-z0-9])${escapePhrase(phrase)}(?:e?s)?(?![a-z0-9])`)),
]));

/**
 * PACKS THE OWNER ASKED FOR, IN THEIR OWN WORDS (T5.4).
 *
 * Two ways in, both resolved here rather than by the model:
 *   - `/improving-search-rankings` (the public skill name), whitespace-bounded,
 *     typed by the owner.
 *   - a phrase from that pack's `routing:` frontmatter, matched server-side.
 *
 * THE INPUT IS THE OWNER'S MESSAGE AND NOTHING ELSE, and that is a security
 * boundary rather than a convenience. Page titles, error messages, funnel names
 * and crawled copy all arrive from sites nobody here controls, which is exactly
 * why they ride inside `asUntrustedData`'s envelope. A pack reaches production
 * AS THE ASSISTANT'S OWN INSTRUCTIONS — `scripts/sync-skills.mjs` puts it
 * plainly: "it is code with authority" — so a crawled page able to write `/writing-copy`
 * into a turn would be choosing the instructions the model then runs under.
 * This function takes one argument for that reason. Do not hand it a brief, a
 * reading, or anything a crawl touched.
 *
 * WHITESPACE-BOUNDED, so a URL path (`example.com/writing-copy/page`), a
 * hyphenated word (`/writing-copy-agent`) and a suffix (`in/writing-copyx`) are
 * all ordinary text. The slash has
 * to start a token and the name has to end one.
 *
 * NO APPENDIX. Naming a pack loads the pack; an appendix is still asked for by
 * name, through the router, exactly as T5.3 left it.
 *
 * ROUTING GUIDANCE NEVER ENTERS THE MENU. `skillMenu()` carries name,
 * description and appendix filenames only. The menu is a prompt, and a prompt
 * is a request rather than a rule — guidance that must hold is matched in code.
 */
export function skillsFromMessage(message: string): SkillPick[] {
  if (typeof message !== 'string' || message.trim() === '') return [];
  // Phone keyboards type a curly apostrophe; the phrases carry the straight one ("why don't i rank").
  const lower = message.toLowerCase().replace(/[\u2018\u2019]/g, "'");
  // Bounded the same way on both sides: a slash that begins a token, and a name
  // that ends one. `\b` would not do it — it treats `-` as a boundary, so
  // `/writing-copy-agent` would select `writing-copy`.
  const named = new Set(
    Array.from(lower.matchAll(/(?:^|\s)\/([a-z0-9-]+)(?=\s|$)/g), (m) => m[1] ?? ''),
  );
  const out: SkillPick[] = [];
  for (const skill of ASK_SKILLS) {
    const asked =
      named.has(skill.name) || (ROUTED.get(skill.name) ?? []).some((re) => re.test(lower));
    if (!asked) continue;
    out.push({ name: skill.name, references: [] });
    if (out.length >= MAX_SKILLS_PER_TURN) break;
  }
  return out;
}

/**
 * THE PACKS ONE TURN LOADS — the owner's choice, then the router's (T5.4).
 *
 * `/improving-search-rankings` in the owner's own message is not a hint, it is a decision: they know
 * their domain better than a one-line menu does, and the router's pick is a
 * lottery they have just told us the answer to. So owner picks go first and the
 * cap is applied afterwards, which makes a ROUTER pick the one that falls when
 * both want the two slots.
 *
 * It lives here rather than in `ask-turn.ts` because it is a rule about
 * expertise, and every other rule about expertise — the cap, the validation,
 * what an appendix costs — is in this file.
 */
export function chooseSkills(message: string, routed: readonly SkillPick[]): SkillPick[] {
  const owner = skillsFromMessage(message);
  const rest = routed.filter((r) => !owner.some((o) => o.name === r.name));
  return [...owner, ...rest].slice(0, MAX_SKILLS_PER_TURN);
}

/** Just the names, for the row and the frames: a column records what expertise
 *  was loaded, not which appendix rode along with it. */
export function skillNames(picks: readonly SkillPick[]): string[] {
  return picks.map((p) => p.name);
}

/** The narration's system-prompt sections for the chosen packs, carrying only
 *  the appendices that were actually asked for. */
export function skillSections(picks: readonly SkillPick[]): string {
  const chosen = picks
    .map((pick) => ({ pick, skill: ASK_SKILLS.find((s) => s.name === pick.name) }))
    .filter((c): c is { pick: SkillPick; skill: (typeof ASK_SKILLS)[number] } => Boolean(c.skill));
  if (chosen.length === 0) return '';
  return chosen
    .map(({ pick, skill }) => {
      const wanted =
        pick.references === '*'
          ? Object.entries(skill.references)
          : Object.entries(skill.references).filter(([file]) => pick.references.includes(file));
      const refs = wanted
        .map(([file, text]) => `\n--- ${skill.name}/references/${file} ---\n${text}`)
        .join('\n');
      return `=== SKILL: ${skill.name} ===\n${skill.body}${refs}`;
    })
    .join('\n\n');
}
