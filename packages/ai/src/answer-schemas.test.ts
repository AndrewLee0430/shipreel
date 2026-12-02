import { describe, expect, it } from 'vitest';

import { handoffAnswerSchemas } from './answer-schemas.js';
import { toResponseSchema } from './json-schema.js';
import { copyResponseSchema } from './steps/copy.js';
import type { CopyInput } from './steps/copy.js';

describe('handoffAnswerSchemas (T42)', () => {
  it('lists every kit question once, and the edit translation (T44), each a closed JSON Schema object', () => {
    const entries = handoffAnswerSchemas();
    expect(entries.map((entry) => entry.schemaName)).toEqual([
      'thread_intent',
      'product_understanding',
      'messaging_brief',
      'storyboard_text',
      'changelog_text',
      'shortened_text',
      'release_copy',
      'translated_texts',
    ]);
    expect(entries.at(-1)).toMatchObject({ task: 'translate', promptVersion: 'v1' });
    for (const entry of entries) {
      expect(entry.schema).toMatchObject({ type: 'object', additionalProperties: false });
    }
  });

  it('the wire shape does not depend on the kit: copy for zh-TW with posts is the same schema', () => {
    const copy = handoffAnswerSchemas().find((entry) => entry.schemaName === 'release_copy');
    const other = {
      brief: { claim: 'x', userProvidedFacts: [], flags: [], hooks: {} },
      platforms: ['x', 'linkedin'],
      changelog: true,
      newsletter: true,
      locales: ['en', 'zh-TW'],
    } as unknown as CopyInput;
    expect(toResponseSchema(copyResponseSchema(other, 'zh-TW'))).toEqual(copy?.schema);
  });
});
