// Tailwind v4 scans source files for class names from `base`; by default that is the process's working directory,
// which is not this app when Next is started from the repo root or another folder, and then every utility class
// goes missing and the page renders unstyled. Pin it to this app. `src/app/styles.test.ts` compiles the stylesheet
// the same way and fails when the utilities are absent.
export default {
  plugins: { '@tailwindcss/postcss': { base: import.meta.dirname } },
};
