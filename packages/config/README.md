# packages/config — `@shipreel/config`

Shared configuration for every package, and the only code that reads environment variables.

- **Env reader.** `loadConfig(areas, env = process.env)` validates the variables of the requested areas and returns typed config objects. It throws `EnvError` naming every missing or invalid variable. Call it once at process startup and load only the areas that process needs; for example, the capture worker never loads `database`.
- **Areas:** `database`, `queue`, `storage`, `auth`, `billing`, `ai`, `evals`, `capture`, `render`, `email`, `observability`, `links`. `ENV_VARS` lists every variable with its area, requirement, default and description, and a test keeps `.env.example` in sync with it.
- **TypeScript:** extend `@shipreel/config/tsconfig.base.json` (strict, ESM, NodeNext). The `@shipreel/source` condition lets typecheck, lint and editors read workspace packages from `src` without a build.
- **ESLint:** `createEslintConfig({ tsconfigRootDir: import.meta.dirname })` from `@shipreel/config/eslint`. It enables type-aware strict rules, bans `any`, allows default exports only in framework files, and bans `process.env` outside this package.
- **Prettier:** the root `package.json` points to `@shipreel/config/prettier`.
- A Tailwind preset joins this package with `apps/web` in S7 (ARCHITECTURE §4).

```ts
import { loadConfig } from '@shipreel/config';

const { database, queue } = loadConfig(['database', 'queue']);
```
