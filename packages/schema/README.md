# packages/schema — `@shipreel/schema`

The single source of truth for ShipReel's data shapes (ARCHITECTURE §6), as Zod schemas with inferred types. LLM structured output, API validation and Remotion props all use these schemas; never redefine the types elsewhere.

- **Schemas** are named `<Type>Schema` and each has a matching type: Locale, Ratio, Box, BrandKit, StyleOptions, StyleParams, KitInput, KeyMoment, CopyPlatform, HookPlatform, ProductUnderstanding, Brief, Scene, Storyboard, OutputSelection, OutputSpec and TextOutput, plus PlanId and InputLevel.
- **Rules beyond plain shapes:** KitInput needs `updateText` or `updateUrls`. Brief claims follow PRD F-4 (15 CJK characters or 10 English words; see `measureClaim`). `kinetic-text` storyboards reject scenes with a `source`. OutputSelection needs at least one item, and `outputSelectionSchemaFor('L0')` allows only text formats.
- **Helpers:** `inputLevel`, `defaultOutputSelection`, `isTextOnlySelection` and `expandOutputSelection(selection, plan)`, which turns a selection into the visual `OutputSpec` list to render.
