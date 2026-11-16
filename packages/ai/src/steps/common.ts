import type { Box, LlmCall } from '@shipreel/schema';
import { z } from 'zod';

import type { LlmClient } from '../client.js';

/** Pipeline steps are pure functions `(input, config) => output` (ARCHITECTURE §15.2 #1). */
export interface StepConfig {
  readonly client: LlmClient;
}

export interface StepResult<T> {
  readonly data: T;
  readonly calls: readonly LlmCall[];
}

/** Box as the model writes it: named fields instead of a tuple (strict structured output has no tuples). */
export const WireBoxSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});
export type WireBox = z.infer<typeof WireBoxSchema>;

const clamp = (value: number): number => Math.min(1, Math.max(0, value));
const round = (value: number): number => Math.round(value * 10_000) / 10_000;
const floor = (value: number): number => Math.floor(value * 10_000) / 10_000;

/** Converts a wire box to the canonical tuple, clamped inside the frame. BoxSchema still rejects empty boxes. */
export function toBox(box: WireBox): Box {
  const x = round(clamp(box.x));
  const y = round(clamp(box.y));
  const w = Math.min(round(clamp(box.w)), floor(1 - x));
  const h = Math.min(round(clamp(box.h)), floor(1 - y));
  return [x, y, w, h];
}
