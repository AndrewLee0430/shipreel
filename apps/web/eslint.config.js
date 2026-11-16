import { createEslintConfig } from '@shipreel/config/eslint';

// Next.js routes, layouts and pages must default-export; everything else keeps named exports.
export default [
  ...createEslintConfig({ tsconfigRootDir: import.meta.dirname }),
  {
    files: ['src/app/**/{page,layout,route,error,not-found}.{ts,tsx}', 'next.config.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    files: ['scripts/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
  },
  { ignores: ['.next/', 'out/', 'next-env.d.ts'] },
];
