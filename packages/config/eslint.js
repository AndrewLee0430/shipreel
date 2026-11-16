// Shared ESLint flat config for every ShipReel package.
// Usage in a package's eslint.config.js:
//   import { createEslintConfig } from '@shipreel/config/eslint';
//   export default createEslintConfig({ tsconfigRootDir: import.meta.dirname });
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier/flat';
import tseslint from 'typescript-eslint';

const NAMED_EXPORTS_MESSAGE =
  'Use named exports. Default exports are only for files a framework requires (tool config files, Next.js routes and layouts, the Remotion root).';

/** Files whose framework requires a default export. Packages add their own (e.g. Next.js routes) when they need them. */
const FRAMEWORK_DEFAULT_EXPORT_FILES = ['**/*.config.{js,mjs,cjs,ts,mts}', '**/prettier.js'];

/**
 * @param {{ tsconfigRootDir: string }} options
 */
export function createEslintConfig({ tsconfigRootDir }) {
  return defineConfig(
    globalIgnores(['**/dist/', '**/coverage/', '**/.turbo/']),
    js.configs.recommended,
    tseslint.configs.strictTypeChecked,
    tseslint.configs.stylisticTypeChecked,
    {
      languageOptions: {
        parserOptions: { projectService: true, tsconfigRootDir },
      },
      rules: {
        '@typescript-eslint/no-explicit-any': 'error',
        '@typescript-eslint/consistent-type-imports': 'error',
        '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
        'no-restricted-syntax': [
          'error',
          { selector: 'ExportDefaultDeclaration', message: NAMED_EXPORTS_MESSAGE },
          {
            selector: "ExportNamedDeclaration > ExportSpecifier[exported.name='default']",
            message: NAMED_EXPORTS_MESSAGE,
          },
        ],
        'no-restricted-properties': [
          'error',
          {
            object: 'process',
            property: 'env',
            message: 'Read environment variables only through @shipreel/config (loadConfig).',
          },
        ],
      },
    },
    {
      files: ['**/*.{js,mjs,cjs}'],
      extends: [tseslint.configs.disableTypeChecked],
    },
    {
      files: FRAMEWORK_DEFAULT_EXPORT_FILES,
      rules: { 'no-restricted-syntax': 'off' },
    },
    prettier,
  );
}
