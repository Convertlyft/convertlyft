// CVL-388 S12b: the versions a Jev floor is proven on, as this checkout runs them (jev-floors.ts Versions).
import { readFileSync } from 'node:fs';
import { DO_FACTS_VERSION, DO_WORD_PROMPT_VERSION } from '../../packages/db/src/insight/do-line';
import type { Versions } from '../../packages/db/src/insight/jev-floors';
import { JEV_MODEL } from '../../apps/connect-server/lib/jev';
import { DO_WORD_MODEL } from './do-line-step';

/** The playbooks are the pinned public skills (skills-source.json): a new pin is a new playbook version. */
export function playbookVersion(): string {
  const pin = JSON.parse(readFileSync(new URL('../../skills-source.json', import.meta.url), 'utf8')) as { sha?: unknown };
  if (typeof pin.sha !== 'string' || pin.sha === '') throw new Error('skills-source.json names no sha');
  return `skills@${pin.sha}`;
}

export function currentVersions(): Versions {
  return { jev: JEV_MODEL, wordModel: DO_WORD_MODEL, prompt: DO_WORD_PROMPT_VERSION, playbook: playbookVersion(), facts: DO_FACTS_VERSION };
}
