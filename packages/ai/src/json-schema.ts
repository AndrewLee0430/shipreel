import { createHash } from 'node:crypto';

import { canonicalJson } from '@shipreel/schema';
import { z } from 'zod';

// Zod → JSON Schema for OpenRouter `response_format: { type: 'json_schema', strict: true }`.
// Wire schemas avoid optional properties and tuples, so strict mode accepts them; this function also closes
// every object (additionalProperties: false, all properties required) as strict mode demands.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Keywords some strict structured-output providers reject. Zod still enforces every one of these on the
 * response, and a violation goes back to the model as a retry message.
 */
const DROPPED_KEYWORDS = new Set([
  '$schema',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minItems',
  'maxItems',
  'minLength',
  'maxLength',
  'pattern',
  'format',
]);

function tighten(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(tighten);
  }
  if (!isRecord(node)) {
    return node;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (DROPPED_KEYWORDS.has(key)) {
      continue;
    }
    out[key] = tighten(value);
  }
  const properties = out.properties;
  if (out.type === 'object' && properties !== undefined && isRecord(properties)) {
    out.additionalProperties = false;
    out.required = Object.keys(properties);
  }
  return out;
}

/**
 * JSON Schema of what the model must write: the input side of the request schema (the wire shape before
 * transforms and pipes into the canonical @shipreel/schema types).
 */
export function toResponseSchema(schema: z.ZodType): Record<string, unknown> {
  const tightened = tighten(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }));
  if (!isRecord(tightened)) {
    throw new Error('response schema must be an object');
  }
  return tightened;
}

/** Canonical JSON now lives in @shipreel/schema; re-exported here for existing callers. */
export { canonicalJson };

export function fingerprintHash(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 16);
}

/** Formats Zod issues as short lines for a retry message. */
export function describeIssues(error: z.ZodError): string {
  return error.issues
    .map(
      (issue) => `- ${issue.path.length > 0 ? issue.path.join('.') : '(root)'}: ${issue.message}`,
    )
    .join('\n');
}
