import { defineConfig } from 'drizzle-kit';

// `pnpm --filter @shipreel/db generate` writes a new SQL migration into ./drizzle from src/schema.ts. Never edit a
// migration once it is committed; add a new one (.claude/rules/backend.md).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './drizzle',
});
