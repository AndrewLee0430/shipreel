import { createEslintConfig } from './eslint.js';

export default [
  ...createEslintConfig({ tsconfigRootDir: import.meta.dirname }),
  {
    // The env reader is the single place allowed to read process.env.
    files: ['src/env.ts'],
    rules: { 'no-restricted-properties': 'off' },
  },
];
