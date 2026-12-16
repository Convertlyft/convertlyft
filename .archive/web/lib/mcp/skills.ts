import { PUBLIC_SKILLS, SKILLS_SOURCE } from './skills.gen';
import type { McpResource, McpResourceContent } from './builder';

/**
 * AGENT SURFACE S14 (D1, D4) — the public skills as MCP resources.
 *
 * The text is the `Convertlyft/skills` repo at ONE pinned commit
 * (`skills-source.json`), vendored into `skills/` and compiled into
 * `skills.gen.ts` by `scripts/build-public-skills.mjs`. The same pinned copy
 * feeds in-app Ask and `/.well-known/skills/`, so one edit upstream reaches
 * every surface on the next re-pin — and nothing here can drift from it,
 * because a test regenerates the module and compares.
 *
 * The skills are ours and the same for everyone: no workspace data, so no
 * token and no scope. A client may list and read them before anyone signs in.
 */

export const SKILL_URI_PREFIX = 'convertlyft://skills/';

const uriOf = (skill: string, file: string) => `${SKILL_URI_PREFIX}${skill}/${file}`;

export function listSkillResources(): McpResource[] {
  const out: McpResource[] = [];
  for (const skill of PUBLIC_SKILLS) {
    for (const file of Object.keys(skill.files)) {
      const main = file === 'SKILL.md';
      out.push({
        uri: uriOf(skill.name, file),
        name: main ? skill.name : `${skill.name}/${file}`,
        title: main ? `Skill: ${skill.name}` : `Skill reference: ${skill.name}/${file}`,
        description: main
          ? skill.description
          : `Reference file for the ${skill.name} skill. Read it when SKILL.md points to it.`,
        mimeType: 'text/markdown',
      });
    }
  }
  return out;
}

/** The file at `uri`, or null when the URI is not one of ours. */
export function readSkillResource(uri: string): McpResourceContent | null {
  if (!uri.startsWith(SKILL_URI_PREFIX)) return null;
  const rest = uri.slice(SKILL_URI_PREFIX.length);
  // CVL-388 S11: convertlyft://skills/<name>#<PB-id> is one playbook section.
  const hash = rest.indexOf('#');
  if (hash > 0 && !rest.slice(0, hash).includes('/')) {
    const read = readSkillFile(rest.slice(0, hash), undefined, rest.slice(hash + 1));
    return read.ok ? { uri, mimeType: 'text/markdown', text: read.text } : null;
  }
  const slash = rest.indexOf('/');
  if (slash < 0) return null;
  const skill = PUBLIC_SKILLS.find((s) => s.name === rest.slice(0, slash));
  const file = rest.slice(slash + 1);
  const text = skill && Object.hasOwn(skill.files, file) ? skill.files[file] : undefined;
  return text === undefined ? null : { uri, mimeType: 'text/markdown', text };
}

export { SKILLS_SOURCE };

// ── Skills by name (backlog 20, 22, 23): the same pinned copy, for clients that cannot read resources ──

/** One skill's index entry: its name, what it is for, and the files it carries besides SKILL.md. */
export function skillIndex() {
  return PUBLIC_SKILLS.map((s) => ({
    name: s.name,
    description: s.description,
    references: Object.keys(s.files).filter((f) => f !== 'SKILL.md'),
  }));
}

export function findSkill(name: string) {
  return PUBLIC_SKILLS.find((s) => s.name === name);
}

export type SkillRead =
  | { ok: true; name: string; file: string; uri: string; text: string; references: string[] }
  | { ok: false; code: 'unknown_skill' | 'unknown_file' | 'unknown_section'; message: string };

const SECTION_RE = /^### (PB-[A-Z0-9-]+)\b[\s\S]*?(?=^#{1,3} |(?![\s\S]))/gm;

/** CVL-388 S11: the `### PB-…` playbook sections of one skill, by id. */
function sectionsOf(files: Record<string, string>): Map<string, { file: string; text: string }> {
  const out = new Map<string, { file: string; text: string }>();
  for (const [file, text] of Object.entries(files)) for (const m of text.matchAll(SECTION_RE)) out.set(m[1]!, { file, text: m[0].trimEnd() + '\n' });
  return out;
}

/** One file of one skill, SKILL.md unless `file` names a reference; or, with `section`, that one playbook section. */
export function readSkillFile(name: string, file = 'SKILL.md', section?: string): SkillRead {
  const skill = findSkill(name);
  if (!skill) {
    return { ok: false, code: 'unknown_skill', message: `There is no skill named ${name || '(none given)'}. These exist: ${PUBLIC_SKILLS.map((s) => s.name).join(', ')}.` };
  }
  const references = Object.keys(skill.files).filter((f) => f !== 'SKILL.md');
  if (section) {
    const all = sectionsOf(skill.files);
    const hit = all.get(section);
    if (!hit) return { ok: false, code: 'unknown_section', message: `${name} has no section ${section}. It has ${[...all.keys()].join(', ') || 'none'}.` };
    return { ok: true, name, file: hit.file, uri: `${SKILL_URI_PREFIX}${name}#${section}`, text: hit.text, references };
  }
  if (!Object.hasOwn(skill.files, file)) {
    return { ok: false, code: 'unknown_file', message: `${name} has no file ${file}. It has SKILL.md${references.length ? `, ${references.join(', ')}` : ''}.` };
  }
  return { ok: true, name, file, uri: uriOf(name, file), text: skill.files[file]!, references };
}
