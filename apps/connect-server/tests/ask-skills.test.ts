import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  MAX_SKILLS_PER_TURN,
  resolveSkills,
  skillMenu,
  skillSections,
  skillsFromMessage,
  SKILL_NAMES,
} from '../lib/ask-skills.ts';
import { ASK_SKILLS } from '../lib/ask-skills.gen.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * THE GENERATED MODULE IS THE MARKDOWN, PROVABLY. `skills/<name>/SKILL.md` is
 * what a person edits; `ask-skills.gen.ts` is what the bundle ships. The two
 * drifting apart means the agent answers with expertise nobody can read in the
 * repo — so the build script's own --check runs here, on every test run.
 */
describe('the compiled skills match the markdown they were built from', () => {
  it('build-skills --check passes', () => {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-skills.mjs'), '--check'], {
      stdio: 'pipe',
    });
  });
});

/**
 * EOL-INVARIANT. core.autocrlf=true makes skills/** CRLF on a Windows checkout
 * while CI reads LF; the build script normalises on read so the module it
 * writes is the same bytes on both — and the --check above is green on both.
 * A '\r' inside a compiled body means the normalisation was skipped somewhere.
 */
describe('the compiled skills carry no carriage returns', () => {
  it('no body, description, or reference contains \\r', () => {
    for (const skill of ASK_SKILLS) {
      expect(skill.description, skill.name).not.toContain('\r');
      expect(skill.body, skill.name).not.toContain('\r');
      for (const [file, text] of Object.entries(skill.references)) {
        expect(text, `${skill.name}/references/${file}`).not.toContain('\r');
      }
    }
  });
});

describe('progressive disclosure', () => {
  it('the menu is one line per skill: name and when to load it', () => {
    const menu = skillMenu();
    for (const skill of ASK_SKILLS) {
      expect(menu).toContain(`${skill.name}: ${skill.description}`);
      // The body is NOT in the menu — that is the entire point of the format.
      if (skill.body.length > 0) expect(menu).not.toContain(skill.body.slice(0, 80));
    }
  });

  it('sections carry only the chosen skills', () => {
    if (ASK_SKILLS.length === 0) return; // nothing compiled yet — the guard above still ran
    const first = ASK_SKILLS[0]?.name ?? '';
    const sections = skillSections([{ name: first, references: '*' }]);
    expect(sections).toContain(`=== SKILL: ${first} ===`);
    for (const other of ASK_SKILLS.slice(1)) {
      expect(sections).not.toContain(`=== SKILL: ${other.name} ===`);
    }
  });
});

describe('the router cannot load what does not exist', () => {
  it('drops unknown names, non-strings, and duplicates, and caps the count', () => {
    expect(resolveSkills(['not-a-skill', 42, null])).toEqual([]);
    expect(resolveSkills('seo')).toEqual([]);
    expect(resolveSkills(undefined)).toEqual([]);
    if (SKILL_NAMES.length > 0) {
      const name = SKILL_NAMES[0] ?? '';
      expect(resolveSkills([name, name]).map((p) => p.name)).toEqual([name]);
      expect(resolveSkills([...SKILL_NAMES]).length).toBeLessThanOrEqual(MAX_SKILLS_PER_TURN);
    }
  });
});

/**
 * T5.3 — REFERENCES ARE CHOSEN, NOT INLINED BY DEFAULT.
 *
 * MEASURED against the compiled packs on 2026-09-13 (`measured`: character
 * counts of `ask-skills.gen.ts`; the token figures beside them are `modelled`
 * at four characters per token and carry "estimated"):
 *
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 *
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * REFERENCE text that was inlined whether or not the question needed it. The
 * router now picks references alongside the pack, so a turn that wants the SEO
 * method without its on-page appendix stops paying for the appendix.
 *
 * NARRATION IS NOT GIVEN A FETCH TOOL, and that refusal is the reason this is
 * done at routing time at all. The narration call carries NO tools, and that
 * property is what keeps the citation gate simple: a model that cannot call
 * anything cannot acquire a figure nobody declared. A reference-on-demand tool
 * would be the more flexible design and is rejected for exactly that.
 */
describe('references load only when the router asks for them', () => {
  const refPack = ASK_SKILLS.find((s) => Object.keys(s.references).length > 0);

  it('the menu names the reference files, so the router can ask for one', () => {
    if (!refPack) return;
    const menu = skillMenu();
    for (const file of Object.keys(refPack.references)) expect(menu).toContain(file);
    // Still no BODY and no reference TEXT in the menu — only the filenames.
    for (const text of Object.values(refPack.references)) {
      expect(menu).not.toContain(text.slice(0, 80));
    }
  });

  it('a pack chosen with no references carries its body and none of their text', () => {
    if (!refPack) return;
    const sections = skillSections([{ name: refPack.name, references: [] }]);
    expect(sections).toContain(`=== SKILL: ${refPack.name} ===`);
    expect(sections).toContain(refPack.body.slice(0, 80));
    for (const [file, text] of Object.entries(refPack.references)) {
      expect(sections).not.toContain(text.slice(0, 80));
      expect(sections).not.toContain(`${refPack.name}/references/${file}`);
    }
  });

  it('a named reference is inlined, and only that one', () => {
    if (!refPack) return;
    const [file, text] = Object.entries(refPack.references)[0] ?? [];
    if (!file || !text) return;
    const sections = skillSections([{ name: refPack.name, references: [file] }]);
    expect(sections).toContain(`${refPack.name}/references/${file}`);
    expect(sections).toContain(text.slice(0, 80));
  });

  it('accepts the object form from the router, and drops a reference the pack does not carry', () => {
    if (!refPack) return;
    const file = Object.keys(refPack.references)[0] ?? '';
    expect(resolveSkills([{ name: refPack.name, references: [file, 'invented.md'] }])).toEqual([
      { name: refPack.name, references: [file] },
    ]);
  });

  it('a bare name still works, and asks for no references', () => {
    if (!refPack) return;
    expect(resolveSkills([refPack.name])).toEqual([{ name: refPack.name, references: [] }]);
  });
});

/**
 * T5.4 — THE OWNER MAY NAME A PACK, AND ONLY THE OWNER.
 *
 * The router picks expertise from a one-line menu and is sometimes wrong about
 * a domain the owner knows better than it does. `/seo` in their own message
 * settles it.
 *
 * THE SCAN READS THE OWNER'S MESSAGE AND NOTHING ELSE, and that is a security
 * boundary rather than a convenience. Page titles, error messages, funnel names
 * and crawled copy all reach a turn from sites nobody here controls, which is
 * why they ride inside `asUntrustedData`'s envelope in the first place. A pack
 * reaches production AS THE ASSISTANT'S OWN INSTRUCTIONS — `sync-skills.mjs`
 * says it in as many words: "it is code with authority" — so a crawled page
 * that could write `/seo` into a prompt would be choosing the instructions the
 * model runs under. This function is never given anything but `question`.
 */
describe('the owner can name a pack in their own message', () => {
  const known = SKILL_NAMES[0] ?? '';

  it('loads a pack the owner named', () => {
    if (!known) return;
    // A neutral question: "why is my traffic down" is now a real routing phrase for `improving-search-rankings`.
    expect(skillsFromMessage(`/${known} tell me about the tag`).map((p) => p.name)).toEqual([known]);
    expect(skillsFromMessage(`tell me about the tag /${known}`).map((p) => p.name)).toEqual([known]);
  });

  it('is whitespace-bounded, so it cannot fire from inside a word or a path', () => {
    if (!known) return;
    expect(skillsFromMessage(`look at https://example.com/${known}/page`)).toEqual([]);
    expect(skillsFromMessage(`a word ending in/${known}x`)).toEqual([]);
    expect(skillsFromMessage(`the /${known}-agent thing`)).toEqual([]);
  });

  it('ignores a name no pack carries, rather than apologising for it', () => {
    expect(skillsFromMessage('/not-a-pack please')).toEqual([]);
  });

  it('asks for no appendix, and caps like every other selection', () => {
    if (SKILL_NAMES.length < 3) return;
    const picks = skillsFromMessage(SKILL_NAMES.map((n) => `/${n}`).join(' '));
    expect(picks.length).toBeLessThanOrEqual(MAX_SKILLS_PER_TURN);
    for (const p of picks) expect(p.references).toEqual([]);
  });

  it('never scans anything but what it was handed', () => {
    // The guard is the call site, so what is asserted here is the contract it
    // relies on: the function has one input and no access to a brief, a
    // reading, or a crawl.
    expect(skillsFromMessage.length).toBe(1);
  });
});

/**
 * SLASH COMMANDS USE THE PUBLIC SKILL NAMES (owner, 2026-10-10).
 *
 * Ask's packs are the pinned Convertlyft/skills set, so the command an owner
 * types is the same name an agent installs: `/seo` is now
 * `/improving-search-rankings`. The three duplicate pairs (seo/seo-agent,
 * paid-ads/paid-agent, conversion-optimization/conversion-agent) merged into
 * one public skill each. `product-guide` has no public twin and keeps its name.
 *
 * NO ALIASES. Old names survive only in historical `ask_turns.skills` rows,
 * which nothing re-resolves into a pack, so an old command selects nothing.
 */
describe('slash commands are the public skill names', () => {
  const RENAMED: ReadonlyArray<[string, string]> = [
    ['seo', 'improving-search-rankings'],
    ['seo-agent', 'improving-search-rankings'],
    ['paid-ads', 'running-paid-ads'],
    ['paid-agent', 'running-paid-ads'],
    ['conversion-optimization', 'optimizing-conversions'],
    ['conversion-agent', 'optimizing-conversions'],
    ['ux-ui', 'reviewing-ux-ui'],
    ['copywriting', 'writing-copy'],
    ['schema', 'adding-schema-markup'],
    ['marketing-psychology', 'applying-marketing-psychology'],
    ['analytics', 'measuring-with-analytics'],
    ['content-agent', 'planning-content'],
    ['competitor-profiling', 'profiling-competitors'],
    ['improvement-planning', 'planning-improvements'],
  ];

  it.each(RENAMED)('/%s is gone and /%s selects its pack', (old, now) => {
    expect(SKILL_NAMES).not.toContain(old);
    expect(skillsFromMessage(`/${old} tell me about the tag`)).toEqual([]);
    expect(skillsFromMessage(`/${now} tell me about the tag`).map((p) => p.name)).toEqual([now]);
  });

  it('keeps product-guide, the one pack with no public twin', () => {
    expect(SKILL_NAMES).toContain('product-guide');
  });
});

/**
 * ROUTING GUIDANCE IS FOR THE SERVER, NOT FOR THE MODEL.
 *
 * A pack may carry a `routing:` line in its frontmatter — phrases that should
 * select it. It is matched here, server-side and deterministically, and it is
 * never put in the menu: the menu is a prompt, and a prompt is a request rather
 * than a rule.
 */
describe('routing guidance selects, and is never sent', () => {
  it('is absent from the menu even when a pack declares it', () => {
    // The GUARANTEE is that the routing list is never rendered — not that no
    // single word coincides: a pack's own description says "heatmap" too. So
    // the joined list and the field's marker are what must be absent.
    const menu = skillMenu();
    expect(menu).not.toMatch(/routing/i);
    for (const skill of ASK_SKILLS) {
      if (skill.routing.length > 1) expect(menu).not.toContain(skill.routing.join(', '));
    }
  });

  it('selects a pack whose guidance phrase appears in the owner message', () => {
    const guided = ASK_SKILLS.find((s) => s.routing.length > 0);
    if (!guided) return; // no pack declares guidance yet — the mechanism is still asserted above
    const phrase = guided.routing[0] ?? '';
    expect(skillsFromMessage(`I wondered ${phrase} today`).map((p) => p.name)).toContain(guided.name);
  });
});
