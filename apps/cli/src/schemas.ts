import { handoffAnswerSchemas } from '@shipreel/ai';
import {
  BriefStepFileSchema,
  CopyStepSchema,
  IngestStepSchema,
  IntentSchema,
  OutputFlagSchema,
  ProductUnderstandingSchema,
  RenderedFileSchema,
  stepOutputSchema,
  StoryboardSchema,
} from '@shipreel/schema';
import { z } from 'zod';

import { DoctorReportSchema } from './doctor.js';
import { EditResultSchema, KitResultSchema } from './result.js';

// `pnpm cli schema <name>` (T42, PRD §10 代理技能): JSON Schema for what an agent reads or writes.
// - answer.<schemaName>: the `answer` of a handoff request with that `schemaName`, exactly the request file's
//   `responseSchema` (`toResponseSchema`); the Zod schema behind it checks more (lengths, indexes, facts).
// - step.<step>: a file under `<out>/steps/` (the envelope with its `data`), as a resumed run (`--from`) accepts it.
// - result: `pnpm cli kit --json`; edit: `pnpm cli edit --json` (T44); doctor: `pnpm cli doctor --json`.

export interface SchemaEntry {
  readonly name: string;
  readonly describes: string;
  readonly schema: () => Record<string, unknown>;
}

const STEP_FILES: readonly [string, z.ZodType][] = [
  ['intent', IntentSchema],
  ['ingest.upload', IngestStepSchema],
  ['analyze', ProductUnderstandingSchema],
  ['brief', BriefStepFileSchema],
  ['storyboard', z.object({ storyboard: StoryboardSchema, flags: z.array(OutputFlagSchema) })],
  ['render', z.array(RenderedFileSchema)],
  ['media.derive', z.array(RenderedFileSchema)],
  ['copy', CopyStepSchema],
];

const jsonSchema = (schema: z.ZodType, io: 'input' | 'output'): Record<string, unknown> =>
  z.toJSONSchema(schema, { io, unrepresentable: 'any' });

export function schemaEntries(): SchemaEntry[] {
  return [
    ...handoffAnswerSchemas().map((entry): SchemaEntry => ({
      name: `answer.${entry.schemaName}`,
      describes: `answer of the ${entry.task} request (${entry.task}/${entry.promptVersion}, schemaName ${entry.schemaName})`,
      schema: () => entry.schema,
    })),
    ...STEP_FILES.map(([step, data]): SchemaEntry => ({
      name: `step.${step}`,
      describes: `steps/${step}.json`,
      schema: () => jsonSchema(stepOutputSchema(data), 'input'),
    })),
    {
      name: 'result',
      describes: 'pnpm cli kit --json (stdout)',
      schema: () => jsonSchema(KitResultSchema, 'output'),
    },
    {
      name: 'edit',
      describes: 'pnpm cli edit --json (stdout)',
      schema: () => jsonSchema(EditResultSchema, 'output'),
    },
    {
      name: 'doctor',
      describes: 'pnpm cli doctor --json (stdout)',
      schema: () => jsonSchema(DoctorReportSchema, 'output'),
    },
  ];
}
