import { describe, expect, it } from 'vitest';

import { canonicalJson, fingerprintHash, toResponseSchema } from './json-schema.js';
import { analyzeResponseSchema } from './steps/analyze.js';

describe('toResponseSchema', () => {
  it('describes the wire shape: closed objects, every property required, no numeric bounds', () => {
    const schema = toResponseSchema(analyzeResponseSchema([]));
    const text = JSON.stringify(schema);
    expect(schema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['summary', 'audienceGuess', 'keyMoments'],
    });
    expect(text).toContain('"frameIndex"');
    expect(text).not.toMatch(/"(minimum|maximum|minItems|maxItems|\$schema|prefixItems)"/);
    const moment = (
      schema as {
        properties: { keyMoments: { items: { required: string[]; properties: { box: unknown } } } };
      }
    ).properties.keyMoments.items;
    expect(moment.required).toEqual(['frameIndex', 'box', 'reason']);
    expect(moment.properties.box).toMatchObject({ type: 'object', required: ['x', 'y', 'w', 'h'] });
  });
});

describe('fingerprints', () => {
  it('do not depend on key order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(fingerprintHash({ a: 1, b: [1, 2] })).toBe(fingerprintHash({ b: [1, 2], a: 1 }));
    expect(fingerprintHash({ a: 1 })).not.toBe(fingerprintHash({ a: 2 }));
  });
});
