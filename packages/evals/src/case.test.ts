import { access } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import type { EvalCase } from './case.js';
import {
  COVERAGE_TAGS,
  EvalCaseSchema,
  expectedKind,
  inputPath,
  isLabelled,
  loadCase,
  loadSet,
  tagCoverage,
} from './case.js';
import { snapshotSlots } from './snapshot.js';

// The committed dataset (fixtures/eval) and the EvalCase helpers.

const exists = async (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

const smoke = await loadSet('smoke');
const cases = await Promise.all(smoke.cases.map((id) => loadCase(id)));

describe('smoke set', () => {
  it('lists cases that all parse as EvalCase', () => {
    expect(cases.length).toBeGreaterThanOrEqual(6);
    for (const loaded of cases) {
      expect(EvalCaseSchema.safeParse(loaded.case).success).toBe(true);
      expect(loaded.case.datasetVersion).toBe(smoke.datasetVersion);
    }
  });

  it('has every input file on disk', async () => {
    for (const loaded of cases) {
      const { recording, screenshots = [] } = loaded.case.input;
      for (const file of [...(recording === undefined ? [] : [recording]), ...screenshots]) {
        expect(await exists(inputPath(loaded, file)), `${loaded.case.id}: ${file}`).toBe(true);
      }
    }
  });

  it('has a capture snapshot for every URL', async () => {
    for (const loaded of cases) {
      for (const slot of snapshotSlots(loaded)) {
        expect(
          await exists(inputPath(loaded, `capture/${slot.name}/capture.json`)),
          `${loaded.case.id}: ${slot.url}`,
        ).toBe(true);
      }
    }
  });

  it('leaves labels to the founder (all empty)', () => {
    for (const loaded of cases) {
      expect(isLabelled(loaded.case.labels), loaded.case.id).toBe(false);
    }
  });

  it('includes an angles-notes and a varied-transitions case', () => {
    expect(cases.some((loaded) => loaded.case.tags.includes('angles-notes'))).toBe(true);
    expect(
      cases.some(
        (loaded) =>
          loaded.case.tags.includes('varied-transitions') &&
          loaded.case.input.transitions === 'varied',
      ),
    ).toBe(true);
  });
});

const base: EvalCase = {
  id: 'c999-test',
  datasetVersion: 't',
  consent: 'self',
  tags: [],
  input: {
    updateText: 'Notes',
    selection: {
      videoRatios: ['16:9'],
      carousel: false,
      imageCardRatios: [],
      gif: false,
      copyPlatforms: [],
      changelog: false,
      newsletter: false,
      locales: ['en'],
    },
  },
  labels: { keyMoments: [], piiBoxes: [], facts: [], claimsAcceptable: [], claimsUnacceptable: [] },
};

describe('EvalCase helpers', () => {
  it('rejects a case without update text or URLs', () => {
    const input = { ...base.input };
    delete input.updateText;
    expect(EvalCaseSchema.safeParse({ ...base, input }).success).toBe(false);
  });

  it('expects angles for research cases and create otherwise', () => {
    expect(expectedKind(base)).toBe('create');
    expect(expectedKind({ ...base, tags: ['angles-notes'] })).toBe('angles');
    expect(
      expectedKind({ ...base, input: { ...base.input, competitorUrls: ['https://a.example'] } }),
    ).toBe('angles');
  });

  it('reads a pre-v1.9 case: motion bold → transitions varied, bold-motion → varied-transitions', () => {
    const old = {
      ...base,
      tags: ['zh-TW', 'bold-motion'],
      input: { ...base.input, motion: 'bold' },
    };
    const parsed = EvalCaseSchema.parse(old);
    expect(parsed.tags).toEqual(['zh-TW', 'varied-transitions']);
    expect(parsed.input.transitions).toBe('varied');
    expect('motion' in parsed.input).toBe(false);
    const standard = EvalCaseSchema.parse({
      ...base,
      input: { ...base.input, motion: 'standard' },
    });
    expect(standard.input.transitions).toBeUndefined();
    const both = { ...base, input: { ...base.input, motion: 'bold', transitions: 'fewer' } };
    expect(EvalCaseSchema.parse(both).input.transitions).toBe('fewer');
  });

  it('counts a single fact as labelled', () => {
    expect(isLabelled({ ...base.labels, facts: ['x'] })).toBe(true);
  });

  it('reports tags with fewer than 3 cases', () => {
    const coverage = tagCoverage([{ ...base, tags: ['gif', 'gif-extra'] }]);
    expect(coverage).toHaveLength(COVERAGE_TAGS.length);
    expect(coverage.find((row) => row.tag === 'gif')).toEqual({ tag: 'gif', count: 1, missing: 2 });
  });
});
