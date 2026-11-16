// Canonical JSON (object keys sorted at every level) so equal values always serialize the same. Used for
// MOCK_LLM fingerprints and output-file hashes (ARCHITECTURE §5: outputs named by a hash of their inputs).
// Pure, so it also runs inside the Remotion bundle.

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (inner !== null && typeof inner === 'object' && !Array.isArray(inner)) {
      return Object.fromEntries(
        Object.entries(inner as Record<string, unknown>).sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0,
        ),
      );
    }
    return inner;
  });
}
