import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Versioned prompts live in packages/ai/prompts/<task>/<version>.md (ARCHITECTURE §9). Any wording change
// bumps the version. The path resolves the same from src/ and dist/.

export const PROMPTS_DIR = fileURLToPath(new URL('../prompts/', import.meta.url));

export async function loadPrompt(task: string, version: string): Promise<string> {
  return readFile(join(PROMPTS_DIR, task, `${version}.md`), 'utf8');
}

/** Replaces {{name}} placeholders; throws when one is left without a value. */
export function renderPrompt(template: string, values: Readonly<Record<string, string>>): string {
  const rendered = template.replace(
    /\{\{(\w+)\}\}/g,
    (match, name: string) => values[name] ?? match,
  );
  const missing = /\{\{(\w+)\}\}/.exec(rendered);
  if (missing !== null) {
    throw new Error(`Prompt placeholder {{${missing[1] ?? ''}}} has no value`);
  }
  return rendered;
}

export const LANGUAGE_NAMES = {
  en: 'English',
  'zh-TW': 'Traditional Chinese (Taiwan, zh-TW; never Simplified Chinese)',
} as const;
